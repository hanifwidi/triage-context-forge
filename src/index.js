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
 * Phase 2, step 3 (9 Dec 2026): the Rovo/MCP actions getAssigneeWorkload
 * and getGoalProgress are wired to the same Teamwork Graph queries, so the
 * agent reports real workloads and goal updates instead of a stub error.
 */

import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { triageIssue, adfToText, normaliseIssueId } from './triage';
import { fetchTriageContext, fetchAssigneeWorkload, fetchGoalUpdates, userAriFromAccountId } from './twg';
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
 * Map a Jira REST issue to the shape triage.js expects. The status
 * category key is passed through so triage.js can treat Closed and
 * Resolved (category "done") as Done; when Jira does not return it,
 * the field is '' and triage.js falls back to the status name.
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
    statusCategory: (fields.status && fields.status.statusCategory && fields.status.statusCategory.key) || '',
    priority: (fields.priority && fields.priority.name) || '',
    assignee: fields.assignee
      ? {
          accountId: fields.assignee.accountId,
          displayName: fields.assignee.displayName,
        }
      : null,
    // Reporter anchors the team lookup for unassigned issues.
    reporter: fields.reporter
      ? {
          accountId: fields.reporter.accountId,
          displayName: fields.reporter.displayName,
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
 * but wrong triage for it. runTriage catches the throw, logs the HTTP
 * status to `forge logs`, and returns JIRA_READ_FAILED cleanly.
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
  const issueId = normaliseIssueId(
    (input && input.issueId) || (inlineIssue && inlineIssue.key) || null
  );

  if (inlineIssue) {
    const context = await fetchTriageContext(api.asUser(), inlineIssue, cloudId);
    const triage = triageIssue(inlineIssue, context);
    return { ok: true, live: false, issue: inlineIssue, context, triage };
  }

  if (!issueId) {
    return {
      ok: false,
      live: false,
      error: 'MISSING_ISSUE_ID',
      message:
        'No Jira issue key or ID was supplied. Pass an issue key (e.g. KAN-1) or numeric issue ID.',
    };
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
  let jiraIssue;
  try {
    jiraIssue = await fetchIssueLive(api.asUser(), issueId);
  } catch (error) {
    console.error(`[triage-context] ${String((error && error.message) || error)}`);
    return {
      ok: false,
      live: true,
      error: 'JIRA_READ_FAILED',
      issueId,
      message: `Could not read Jira issue ${issueId}. Check that the issue exists and you have permission to view it.`,
    };
  }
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
 * Returns the user's real active (open) assigned work items from Teamwork
 * Graph. The input userId is the full user ARI (as the manifest declares);
 * a bare account id is converted to an ARI. Never invents a count: on
 * failure it returns activeCount null and items [].
 */
export async function getAssigneeWorkload(payload) {
  const input = (payload && payload.payload) || payload || {};
  const userId = input.userId || null;
  if (!userId) {
    return {
      ok: false,
      live: false,
      error: 'MISSING_USER_ID',
      userId: null,
      activeCount: null,
      items: [],
      message: 'No userId was supplied, so no workload could be read.',
    };
  }
  const userAri = userId.startsWith('ari:') ? userId : userAriFromAccountId(userId);
  const result = await fetchAssigneeWorkload(api.asUser(), userAri);
  if (!result.ok) {
    return {
      ok: false,
      live: false,
      error: 'TWG_READ_FAILED',
      userId,
      activeCount: null,
      items: [],
      message: `The Teamwork Graph workload read failed (${result.error}). No workload data is available; do not guess a workload.`,
    };
  }
  return {
    ok: true,
    live: true,
    userId,
    activeCount: result.activeCount,
    items: result.items,
    truncated: result.truncated === true,
    countIsLowerBound: result.countIsLowerBound === true,
  };
}

/**
 * Action: get-goal-progress.
 * Returns the real goal updates from Teamwork Graph, with the latest
 * update picked by createdAt. Never invents updates: on failure it
 * returns updates [] and latest null.
 */
export async function getGoalProgress(payload) {
  const input = (payload && payload.payload) || payload || {};
  const goalId = input.goalId || null;
  if (!goalId) {
    return {
      ok: false,
      live: false,
      error: 'MISSING_GOAL_ID',
      goalId: null,
      updates: [],
      latest: null,
      message: 'No goalId was supplied, so no goal updates could be read.',
    };
  }
  const result = await fetchGoalUpdates(api.asUser(), goalId);
  if (!result.ok) {
    return {
      ok: false,
      live: false,
      error: 'TWG_READ_FAILED',
      goalId,
      updates: [],
      latest: null,
      message: `The Teamwork Graph goal-updates read failed (${result.error}). No goal updates are available; do not invent goal updates.`,
    };
  }
  return {
    ok: true,
    live: true,
    goalId,
    updates: result.updates,
    latest: result.latest,
  };
}

export { SAMPLE_ISSUE, SAMPLE_CONTEXT };
