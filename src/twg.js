/**
 * Teamwork Graph client for Triage Context.
 *
 * The Teamwork Graph API is GraphQL, in Preview since 15 Oct 2026.
 * Endpoint (from the official tutorial "Call the Teamwork Graph API"):
 *   POST https://<site>.atlassian.net/gateway/api/graphql/twg
 * From a Forge function it is reached through
 *   api.asUser().requestTeamworkGraph(query)
 * which handles the endpoint and the user identity for you.
 *
 * Only curated queries are used (ready-made GraphQL fields, no
 * registration step). Raw Cypher sent at request time is NOT available
 * to new apps, so it is never attempted here.
 *
 * Phase 1 status: the query builders below are real and use the exact
 * curated field names and arguments from the official curated-queries
 * reference. The live fetch is STUBBED: TWG_LIVE is false, so
 * fetchTriageContext returns an empty context with live: false and a
 * note. Nothing here calls the network in phase 1.
 *
 * TODO(PHASE 2): flip TWG_LIVE to true only after these two checks pass
 * on the dev site:
 *   1. The echo query returns data (connectivity + scopes granted).
 *   2. One curated query returns known data (scope names correct).
 * Before flipping, confirm the node subfields against the live schema
 * (GET .../gateway/api/graphql/twg/schema, or the Query Builder at
 * https://teamwork-graph.atlassian.com/query-builder) and extend the
 * selections below. Right now every node selects only `id`, the one
 * field the Relay Node interface guarantees. Also confirm whether the
 * `id` argument wants the full issue ARI or the numeric Jira issue id;
 * the panel passes the issue id it receives from useProductContext.
 */

// TODO(PHASE 2): set to true after the echo test passes on the dev site.
const TWG_LIVE = false;

// The API caps `first` at 25. Asking for more returns an error.
const TWG_FIRST = 25;

function escapeArg(value) {
  return JSON.stringify(String(value));
}

/**
 * Connectivity test from the official tutorial. Run this first in
 * phase 2; if it fails, the problem is connectivity or scopes, not
 * the triage queries.
 */
function buildEchoQuery() {
  return 'query { echo(myString: "Hello World!") }';
}

/**
 * Goals linked to a work item.
 * Curated field: jiraWorkItemGoals(id: ID!)
 */
function buildWorkItemGoalsQuery(issueId) {
  return `query { jiraWorkItemGoals(id: ${escapeArg(issueId)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Recent comments on a work item (decisions and discussion).
 * Curated field: jiraWorkItemComments(id: ID!, since: String!)
 * `since` uses an ISO-8601 duration; P30D is the documented default.
 */
function buildWorkItemCommentsQuery(issueId, since) {
  return `query { jiraWorkItemComments(id: ${escapeArg(issueId)}, since: ${escapeArg(since || 'P30D')}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Pull requests linked to a work item.
 * Curated field: jiraWorkItemLinkedExternalPullRequests(id: ID!)
 */
function buildLinkedPullRequestsQuery(issueId) {
  return `query { jiraWorkItemLinkedExternalPullRequests(id: ${escapeArg(issueId)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Deployments linked to a work item.
 * Curated field: jiraWorkItemLinkedExternalDeployments(id: ID!)
 */
function buildLinkedDeploymentsQuery(issueId) {
  return `query { jiraWorkItemLinkedExternalDeployments(id: ${escapeArg(issueId)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Work items assigned to a user (workload).
 * Curated field: atlassianUserAssignedJiraWorkItems(userId: ID!)
 */
function buildUserAssignedWorkItemsQuery(userAri) {
  return `query { atlassianUserAssignedJiraWorkItems(userId: ${escapeArg(userAri)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Goals and projects a user owns or contributes to.
 * Curated field: atlassianUserGoalsAndProjects(userId: ID!)
 */
function buildUserGoalsAndProjectsQuery(userAri) {
  return `query { atlassianUserGoalsAndProjects(userId: ${escapeArg(userAri)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Latest updates for one goal.
 * Curated field: atlassianGoalUpdates(goalId: ID!)
 */
function buildGoalUpdatesQuery(goalAri) {
  return `query { atlassianGoalUpdates(goalId: ${escapeArg(goalAri)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Teams a user belongs to.
 * Curated field: atlassianUserInTeams(userId: ID!)
 */
function buildUserTeamsQuery(userAri) {
  return `query { atlassianUserInTeams(userId: ${escapeArg(userAri)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Members of a team.
 * Curated field: atlassianTeamMembers(teamAri: ID!)
 */
function buildTeamMembersQuery(teamAri) {
  return `query { atlassianTeamMembers(teamAri: ${escapeArg(teamAri)}, first: ${TWG_FIRST}) { edges { node { id } } pageInfo { hasNextPage endCursor } } }`;
}

/**
 * Build an Atlassian user ARI from a Jira accountId.
 * Format from the official docs: ari:cloud:identity::user/<accountId>
 */
function userAriFromAccountId(accountId) {
  return `ari:cloud:identity::user/${accountId}`;
}

function nodesFrom(data, field) {
  const edges = (data && data.data && data.data[field] && data.data[field].edges) || [];
  return edges.map((edge) => edge.node).filter(Boolean);
}

/**
 * Fetch the Teamwork Graph context for one issue.
 *
 * Phase 1: TWG_LIVE is false, so this always returns the stub context
 * below. No network call is made and no auth is needed.
 *
 * Phase 2: flip TWG_LIVE to true and pass the Forge API client
 * (api.asUser()) as `apiClient`. The live path runs the curated queries
 * in parallel (never chained) so the call stays inside the 25 second
 * Forge function limit, and returns the same shape as the stub.
 *
 * @param {object} apiClient - api.asUser() from @forge/api (phase 2 only).
 * @param {object} issue - { id, key, assignee: { accountId } | null }
 * @returns {Promise<object>} { live, goals, comments, pullRequests,
 *   deployments, assigneeWorkload, teamWorkloads, note }
 */
async function fetchTriageContext(apiClient, issue) {
  const stubNote =
    'Teamwork Graph live read is not wired yet (phase 2). ' +
    'The panel and the agent triage on Jira issue data only for now.';

  if (!TWG_LIVE) {
    return {
      live: false,
      goals: [],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: null,
      teamWorkloads: [],
      note: stubNote,
    };
  }

  // ---- Live path (phase 2 only, unreachable while TWG_LIVE is false) ----
  // TODO(PHASE 2): extend the node selections in the query builders with
  // the real subfields from the live schema before relying on this path.
  const issueId = issue.id;
  const assigneeAri = issue.assignee && issue.assignee.accountId
    ? userAriFromAccountId(issue.assignee.accountId)
    : null;

  const runQuery = async (query) => {
    const response = await apiClient.requestTeamworkGraph(query);
    return response.json();
  };

  const [goalsData, commentsData, pullRequestsData, deploymentsData] = await Promise.all([
    runQuery(buildWorkItemGoalsQuery(issueId)),
    runQuery(buildWorkItemCommentsQuery(issueId)),
    runQuery(buildLinkedPullRequestsQuery(issueId)),
    runQuery(buildLinkedDeploymentsQuery(issueId)),
  ]);

  let assigneeWorkload = null;
  let teamWorkloads = [];
  if (assigneeAri) {
    const assignedData = await runQuery(buildUserAssignedWorkItemsQuery(assigneeAri));
    const assignedNodes = nodesFrom(assignedData, 'atlassianUserAssignedJiraWorkItems');
    assigneeWorkload = { activeCount: assignedNodes.length };
    // Team workloads are resolved best-effort: if the team lookup fails,
    // the assignee recommendation falls back to "keep" instead of erroring.
    try {
      const teamsData = await runQuery(buildUserTeamsQuery(assigneeAri));
      const teams = nodesFrom(teamsData, 'atlassianUserInTeams');
      const membersByTeam = await Promise.all(
        teams.slice(0, 3).map((team) => runQuery(buildTeamMembersQuery(team.id)))
      );
      const members = membersByTeam.flatMap((teamData) => nodesFrom(teamData, 'atlassianTeamMembers'));
      teamWorkloads = members.map((member) => ({
        accountId: member.id,
        displayName: member.id,
        activeCount: 0,
      }));
    } catch (error) {
      teamWorkloads = [];
    }
  }

  return {
    live: true,
    goals: nodesFrom(goalsData, 'jiraWorkItemGoals'),
    comments: nodesFrom(commentsData, 'jiraWorkItemComments'),
    pullRequests: nodesFrom(pullRequestsData, 'jiraWorkItemLinkedExternalPullRequests'),
    deployments: nodesFrom(deploymentsData, 'jiraWorkItemLinkedExternalDeployments'),
    assigneeWorkload,
    teamWorkloads,
    note: null,
  };
}

module.exports = {
  TWG_LIVE,
  TWG_FIRST,
  buildEchoQuery,
  buildWorkItemGoalsQuery,
  buildWorkItemCommentsQuery,
  buildLinkedPullRequestsQuery,
  buildLinkedDeploymentsQuery,
  buildUserAssignedWorkItemsQuery,
  buildUserGoalsAndProjectsQuery,
  buildGoalUpdatesQuery,
  buildUserTeamsQuery,
  buildTeamMembersQuery,
  userAriFromAccountId,
  fetchTriageContext,
};
