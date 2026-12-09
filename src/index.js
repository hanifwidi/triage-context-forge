/**
 * Backend entry point for Triage Context.
 *
 * Exports:
 *   handler            - the UI Kit resolver for the issue panel. The panel
 *                        calls invoke('getTriageContext', { issueId }) or
 *                        invoke('getTriageContext', { issue }).
 *   getTriageContext   - the `get-triage-context` action (Rovo agent + MCP).
 *   getAssigneeWorkload - the `get-assignee-workload` action.
 *   getGoalProgress    - the `get-goal-progress` action.
 *
 * Panel-first rule: the triage recommendation comes from the deterministic
 * rules in triage.js and works without Rovo. The Rovo agent only phrases
 * the result; it never decides it. No Forge LLM API is used anywhere.
 *
 * Phase 1 status: the live Jira read and the live Teamwork Graph read are
 * NOT wired yet. JIRA_LIVE and TWG_LIVE (in twg.js) are both false.
 * runTriage therefore works only when the caller supplies the issue
 * inline, or returns a clear LIVE_JIRA_READ_NOT_WIRED error. The panel
 * shows a labelled sample preview in that case. Phase 2 flips the flags
 * after the echo test and one curated query return real data.
 */

import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { triageIssue } from './triage';
import { fetchTriageContext } from './twg';
import { SAMPLE_ISSUE, SAMPLE_CONTEXT } from './sample-issue';

// TODO(PHASE 2): set to true after the live Jira read is verified on the
// dev site (one issue read through requestJira returns real data).
const JIRA_LIVE = false;

/**
 * Extract plain text from a Jira description in Atlassian Document
 * Format (ADF). The urgency-keyword scan in triage.js needs text, and
 * Jira Cloud stores descriptions as ADF, not as a plain string.
 */
function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map((child) => adfToText(child)).join(' ');
  }
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.content)) {
    return node.content.map((child) => adfToText(child)).join(' ');
  }
  return '';
}

/**
 * Map a Jira REST issue to the shape triage.js expects.
 */
function toIssueShape(jiraIssue) {
  const fields = (jiraIssue && jiraIssue.fields) || {};
  return {
    key: jiraIssue.key || null,
    id: jiraIssue.id || null,
    summary: fields.summary || '',
    description: adfToText(fields.description),
    issueType: (fields.issuetype && fields.issuetype.name) || '',
    status: (fields.status && fields.status.name) || '',
    priority: (fields.priority && fields.priority.name) || '',
    assignee: fields.assignee
      ? {
          accountId: fields.assignee.accountId,
          displayName: fields.assignee.displayName,
        }
      : null,
    updated: fields.updated || null,
    created: fields.created || null,
  };
}

/**
 * Read one issue through the Jira REST API as the current user.
 * Phase 2 only; unreachable while JIRA_LIVE is false.
 */
async function fetchIssueLive(apiClient, issueId) {
  const response = await apiClient.requestJira(
    route`/rest/api/3/issue/${issueId}`,
    { headers: { Accept: 'application/json' } }
  );
  return response.json();
}

/**
 * Run the triage for one issue.
 *
 * @param {object} input - { issueId, issue }. `issue` is an inline issue
 *   in the triage.js shape. When it is present, triage runs on it
 *   directly (this is how the sample preview and the local tests work).
 *   When only `issueId` is present, the live Jira read is attempted.
 * @returns {Promise<object>} { ok, live, issue, context, triage } on
 *   success, or { ok: false, error, message } when the live read is
 *   not wired yet.
 */
async function runTriage(input) {
  const inlineIssue = (input && input.issue) || null;
  const issueId = (input && input.issueId) || (inlineIssue && inlineIssue.key) || null;

  if (inlineIssue) {
    const context = await fetchTriageContext(null, inlineIssue);
    const triage = triageIssue(inlineIssue, context);
    return { ok: true, live: false, issue: inlineIssue, context, triage };
  }

  if (!JIRA_LIVE) {
    return {
      ok: false,
      live: false,
      error: 'LIVE_JIRA_READ_NOT_WIRED',
      message:
        'Live Jira read is not wired yet (phase 2). Pass the issue inline or use the sample preview.',
    };
  }

  // ---- Live path (phase 2 only, unreachable while JIRA_LIVE is false) ----
  const jiraIssue = await fetchIssueLive(api.asUser(), issueId);
  const issue = toIssueShape(jiraIssue);
  const context = await fetchTriageContext(api.asUser(), issue);
  const triage = triageIssue(issue, context);
  return { ok: true, live: true, issue, context, triage };
}

const resolver = new Resolver();

resolver.define('getTriageContext', async (req) => {
  const payload = (req && req.payload) || req || {};
  return runTriage(payload);
});

export const handler = resolver.getDefinitions();

/**
 * Action: get-triage-context. Shared by the Rovo agent and the MCP tools.
 * Same result as the panel resolver, so the agent and the panel agree.
 */
export async function getTriageContext(payload) {
  const input = (payload && payload.payload) || payload || {};
  return runTriage(input);
}

/**
 * Action: get-assignee-workload.
 * Phase 1 stub: the live workload read from Teamwork Graph is not wired
 * yet, so this returns a clear not-wired error instead of invented
 * numbers. Phase 2 returns the real active work-item count.
 */
export async function getAssigneeWorkload(payload) {
  const input = (payload && payload.payload) || payload || {};
  return {
    ok: false,
    live: false,
    error: 'LIVE_READ_NOT_WIRED',
    userId: input.userId || null,
    activeCount: null,
    message:
      'Live workload read from Teamwork Graph is not wired yet (phase 2). Do not guess a workload.',
  };
}

/**
 * Action: get-goal-progress.
 * Phase 1 stub: same status as getAssigneeWorkload. Phase 2 returns the
 * latest updates for the goal from the atlassianGoalUpdates query.
 */
export async function getGoalProgress(payload) {
  const input = (payload && payload.payload) || payload || {};
  return {
    ok: false,
    live: false,
    error: 'LIVE_READ_NOT_WIRED',
    goalId: input.goalId || null,
    updates: [],
    message:
      'Live goal updates from Teamwork Graph are not wired yet (phase 2). Do not invent goal updates.',
  };
}

export { SAMPLE_ISSUE, SAMPLE_CONTEXT };
