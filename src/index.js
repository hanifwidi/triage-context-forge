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
 * Phase 2, step 1 (9 Dec 2026): the live Jira read IS wired.
 * JIRA_LIVE is true, so runTriage reads the real issue through
 * requestJira and triages it.
 * Phase 2, step 2 (9 Dec 2026): the live Teamwork Graph read IS
 * wired. TWG_LIVE (in twg.js) is true, so fetchTriageContext reads
 * goals, comments, pull requests, deployments and workloads from the
 * graph. The issue ARI it needs is built from the request context's
 * cloudId (req.context.cloudId for the panel,
 * payload.context.cloudId for Rovo/MCP actions) plus the numeric
 * issue id from the Jira read — never hardcoded, so the app works on
 * any site it is installed on.
 */

import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { triageIssue } from './triage';
import { fetchTriageContext } from './twg';
import { SAMPLE_ISSUE, SAMPLE_CONTEXT } from './sample-issue';

// Live Jira read is ON (phase 2, step 1, 9 Dec 2026). Verified live on
// the dev site after deploy: the panel on KAN-1 must show the real
// issue data. Rollback: flip back to false AND restore the panel's
// sample preview (removed from the frontend in the same change) — a
// flag flip alone only changes the panel's error, it does not restore
// a working panel. A full rollback is redeploying v2.3.0 (commit
// 0ea1e73).
const JIRA_LIVE = true;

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
    key: (jiraIssue && jiraIssue.key) || null,
    id: (jiraIssue && jiraIssue.id) || null,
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
 *
 * A non-OK response throws instead of returning an error body: without
 * this check, toIssueShape would silently map a 404/403 error body to
 * an all-empty issue and runTriage would return a plausible-looking
 * but wrong triage for it. The throw surfaces in the panel as
 * INVOKE_FAILED ("Could not load the triage context. Please try
 * again.") and in `forge logs` with the HTTP status.
 */
async function fetchIssueLive(apiClient, issueId) {
  const response = await apiClient.requestJira(
    route`/rest/api/3/issue/${issueId}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) {
    throw new Error(`Jira issue read failed for ${issueId}: HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * Run the triage for one issue.
 *
 * @param {object} input - { issueId, issue }. `issue` is an inline issue
 *   in the triage.js shape. When it is present, triage runs on it
 *   directly (this is how the local tests work, and how the Rovo/MCP
 *   inline-issue path works). When only `issueId` is present, the live
 *   Jira read is attempted.
 * @param {string} [cloudId] - the site id from the request context
 *   (req.context.cloudId for the panel, payload.context.cloudId for
 *   Rovo/MCP actions). The Teamwork Graph read needs it to build the
 *   issue ARI; without it the graph read degrades to a noted stub
 *   while the Jira triage still runs.
 * @returns {Promise<object>} { ok, live, issue, context, triage } on
 *   success, or { ok: false, error, message } when the live read is
 *   not wired yet.
 */
async function runTriage(input, cloudId) {
  const inlineIssue = (input && input.issue) || null;
  const issueId = (input && input.issueId) || (inlineIssue && inlineIssue.key) || null;

  if (inlineIssue) {
    const context = await fetchTriageContext(api.asUser(), inlineIssue, cloudId);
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

  // ---- Live path (phase 2, step 1 — JIRA_LIVE is true) ----
  const jiraIssue = await fetchIssueLive(api.asUser(), issueId);
  const issue = toIssueShape(jiraIssue);
  const context = await fetchTriageContext(api.asUser(), issue, cloudId);
  const triage = triageIssue(issue, context);
  return { ok: true, live: true, issue, context, triage };
}

const resolver = new Resolver();

resolver.define('getTriageContext', async (req) => {
  const payload = (req && req.payload) || req || {};
  // The resolver request context carries the site id (Context type in
  // the Forge resolver reference: cloudId is "the ID of the
  // application on which the extension is working").
  const cloudId = (req && req.context && req.context.cloudId) || null;
  return runTriage(payload, cloudId);
});

export const handler = resolver.getDefinitions();

/**
 * Action: get-triage-context. Shared by the Rovo agent and the MCP tools.
 * Same result as the panel resolver, so the agent and the panel agree.
 */
export async function getTriageContext(payload) {
  const input = (payload && payload.payload) || payload || {};
  // Rovo action payloads carry the site id at payload.context.cloudId.
  const cloudId =
    (input && input.context && input.context.cloudId) ||
    (payload && payload.context && payload.context.cloudId) ||
    null;
  return runTriage(input, cloudId);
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
