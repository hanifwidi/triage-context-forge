/**
 * Teamwork Graph client for Triage Context.
 *
 * The Teamwork Graph API is GraphQL, in Preview since 15 Oct 2026.
 * Endpoint (from the official tutorial "Call the Teamwork Graph API"):
 *   POST https://<site>.atlassian.net/gateway/api/graphql/twg
 * From a Forge function it is reached through
 *   api.asUser().requestTeamworkGraph(query, variables, operationName)
 * which handles the endpoint and the user identity for you.
 *
 * Only curated queries are used (ready-made GraphQL fields, no
 * registration step). Raw Cypher sent at request time is NOT available
 * to new apps, so it is never attempted here.
 *
 * Live status (phase 2, step 2, 9 Dec 2026): TWG_LIVE is true. The
 * query builders below were verified against the official docs:
 *   - Curated queries catalog (field names, arguments, `first` cap 25,
 *     ARI arguments, inline fragments for union nodes):
 *     https://developer.atlassian.com/platform/teamwork-graph/curated-queries/
 *   - Scopes reference (one scope per object type):
 *     https://developer.atlassian.com/platform/teamwork-graph/scopes/
 *   - Object-type reference (node subfields):
 *     https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/overview/
 *   - ARI format (issue ARI = ari:cloud:jira:{cloudId}:issue/{id}):
 *     https://developer.atlassian.com/platform/teamwork-graph/understanding-aris/
 *   - Field-tested reference implementation (operation names, retries,
 *     error handling, ARI building, cloudId from the request context):
 *     https://dev.to/mihai_leanzero/atlassian-teamwork-graph-api-forge-rovo-agent-3mcc
 *
 * GOTCHAS baked into this client (all from the sources above):
 *   1. Every query needs a NAMED operation of the shape
 *      [company]_[operation] (company >= 3 chars, operation >= 4).
 *      An anonymous query is answered HTTP 200 with a
 *      DataFetchingException in the errors array — a check on
 *      response.ok alone passes while the query actually failed.
 *      Every builder here names its operation `triage_<name>`.
 *   2. A call is good ONLY when it has data AND no errors array.
 *      "Empty plus errors" means "could not read", never "nothing
 *      there" — and a rate-limited call can come back with zero rows.
 *      Transient errors are retried (max 2 retries, short backoff).
 *   3. The `id` argument of the work-item curated queries takes the
 *      full issue ARI, NOT the issue key and NOT the numeric id.
 *      The ARI is built from the request context's cloudId plus the
 *      numeric issue id from the Jira REST read:
 *      ari:cloud:jira:{cloudId}:issue/{issueId}.
 *   4. A missing scope does NOT produce an error: the query succeeds
 *      but the unreadable rows are silently omitted. fetchTriageContext
 *      therefore returns a per-source status (`sources`) and a `note`
 *      instead of letting an empty list masquerade as "no data", and
 *      triage.js suppresses the graph-dependent signals for sources
 *      that errored. The echo query runs first: if it fails, the
 *      problem is connectivity, not the triage queries.
 *   5. The node on each edge is a union, so type-specific fields are
 *      selected with inline fragments (`... on AtlassianGoal { ... }`).
 *      Selecting only `id` (the Node interface field) would work but
 *      would leave the panel showing bare ARIs.
 */

const { OVERLOAD_THRESHOLD } = require('./triage');

// TWG_LIVE is true since 9 Dec 2026 and verified live on the dev and
// demo sites. If the panel shows a Teamwork Graph note, read
// `forge logs`: every failed query is logged there (failure-only;
// successes leave no logs).
const TWG_LIVE = true;

// The API caps `first` at 25. Asking for more returns an error.
const TWG_FIRST = 25;

// Operation-name prefix. The API requires [company]_[operation] with
// company >= 3 chars and operation >= 4 chars (max 100 total).
const OP_PREFIX = 'triage_';

const TRANSIENT = /RATE_LIMIT|THROTTL|429|502|503|504/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build a Jira work-item ARI from the site (cloud) id and the numeric
 * Jira issue id. Format from the official ARIs doc:
 *   ari:cloud:jira:{siteId}:issue/{objectId}
 * The issue key (e.g. "KAN-1") does NOT work here.
 */
function workItemAri(cloudId, issueId) {
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

/**
 * Build an Atlassian user ARI from a Jira accountId.
 * Format from the official docs: ari:cloud:identity::user/<accountId>
 */
function userAriFromAccountId(accountId) {
  return `ari:cloud:identity::user/${accountId}`;
}

// ---- Query builders -------------------------------------------------
// Each builder returns { query, variables, operationName }: the full
// GraphQL text (with its named operation), the variables to pass, and
// the operation name to pass as the 3rd argument of
// requestTeamworkGraph(query, variables, operationName). Arguments are
// passed as variables, never interpolated into the query text.

/**
 * Connectivity test from the official tutorial. Run this first; if it
 * fails, the problem is connectivity, not the triage queries.
 */
function buildEchoQuery() {
  return {
    query: 'query triage_echo { echo(myString: "Hello World!") }',
    variables: {},
    operationName: `${OP_PREFIX}echo`,
  };
}

/**
 * Goals linked to a work item.
 * Curated field: jiraWorkItemGoals(id: ID!)
 * Node: AtlassianGoal { id, name, url }.
 */
function buildWorkItemGoalsQuery(issueAri) {
  return {
    query: `query triage_workItemGoals($id: ID!, $first: Int, $after: String) {
      jiraWorkItemGoals(id: $id, first: $first, after: $after) {
        edges { node { ... on AtlassianGoal { id name url } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { id: issueAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}workItemGoals`,
  };
}

/**
 * Recent comments on a work item (decisions and discussion).
 * Curated field: jiraWorkItemComments(id: ID!, since: String!)
 * `since` uses an ISO-8601 duration; P30D is the documented default.
 * Node: JiraWorkItemComment { id, content, createdAt, author }.
 * The author is a User: `name` is on the User interface, `accountId`
 * needs the AtlassianUser fragment (shape copied from the field-tested
 * dev.to reference implementation).
 */
function buildWorkItemCommentsQuery(issueAri, since) {
  return {
    query: `query triage_workItemComments($id: ID!, $since: String!, $first: Int, $after: String) {
      jiraWorkItemComments(id: $id, since: $since, first: $first, after: $after) {
        edges { node { ... on JiraWorkItemComment { id content createdAt author { name ... on AtlassianUser { accountId } } } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { id: issueAri, since: since || 'P30D', first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}workItemComments`,
  };
}

/**
 * Pull requests linked to a work item.
 * Curated field: jiraWorkItemLinkedExternalPullRequests(id: ID!)
 * Node: ExternalPullRequest { id, title, status }. `status` is mapped
 * to `state` by mapPullRequest (triage.js reads pr.state).
 * NOTE: the exact ExternalPullRequestStatus enum values were NOT in
 * the public object-type reference (only the field type was listed).
 * The mapping keeps the raw value and triage.js matches it
 * case-insensitively against "open"; confirm the values against the
 * live schema (GET .../gateway/api/graphql/twg/schema) if a linked PR
 * is ever misclassified.
 */
function buildLinkedPullRequestsQuery(issueAri) {
  return {
    query: `query triage_linkedPullRequests($id: ID!, $first: Int, $after: String) {
      jiraWorkItemLinkedExternalPullRequests(id: $id, first: $first, after: $after) {
        edges { node { ... on ExternalPullRequest { id title status } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { id: issueAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}linkedPullRequests`,
  };
}

/**
 * Deployments linked to a work item.
 * Curated field: jiraWorkItemLinkedExternalDeployments(id: ID!)
 * Node: ExternalDeployment { id, displayName, state }.
 */
function buildLinkedDeploymentsQuery(issueAri) {
  return {
    query: `query triage_linkedDeployments($id: ID!, $first: Int, $after: String) {
      jiraWorkItemLinkedExternalDeployments(id: $id, first: $first, after: $after) {
        edges { node { ... on ExternalDeployment { id displayName state } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { id: issueAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}linkedDeployments`,
  };
}

/**
 * Work items assigned to a user (workload).
 * Curated field: atlassianUserAssignedJiraWorkItems(userId: ID!)
 * Node: JiraWorkItem { id, key, status { name statusCategory { key } } }.
 * The status is selected so the workload counts OPEN items only (a
 * Done item is not load); selecting it touches JiraWorkItemStatus,
 * which is why the manifest also declares
 * read:graph:issue-status:jira. The status CATEGORY key
 * (new/indeterminate/done) is the primary done signal so custom
 * status names (e.g. "Released" in the done category) classify
 * correctly; the name is only a fallback.
 */
function buildUserAssignedWorkItemsQuery(userAri, after) {
  return {
    query: `query triage_assignedWork($userId: ID!, $first: Int, $after: String) {
      atlassianUserAssignedJiraWorkItems(userId: $userId, first: $first, after: $after) {
        edges { node { ... on JiraWorkItem { id key status { name statusCategory { key } } } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { userId: userAri, first: TWG_FIRST, after: after || null },
    operationName: `${OP_PREFIX}assignedWork`,
  };
}

/**
 * Goals and projects a user owns or contributes to.
 * Curated field: atlassianUserGoalsAndProjects(userId: ID!)
 * The field returns a union of AtlassianGoal and AtlassianProject, so
 * both fragments are selected plus __typename to tell them apart.
 * `roles` is optional in the schema and is not passed.
 */
function buildUserGoalsAndProjectsQuery(userAri) {
  return {
    query: `query triage_userGoalsProjects($userId: ID!, $first: Int, $after: String) {
      atlassianUserGoalsAndProjects(userId: $userId, first: $first, after: $after) {
        edges { node { __typename ... on AtlassianGoal { id name } ... on AtlassianProject { id name } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { userId: userAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}userGoalsProjects`,
  };
}

/**
 * Latest updates for one goal.
 * Curated field: atlassianGoalUpdates(goalId: ID!)
 * Node: AtlassianGoalUpdate { id, summary, createdAt, newState,
 * newScore }. Used by the get-goal-progress action; the panel does
 * not call it yet.
 */
function buildGoalUpdatesQuery(goalAri) {
  return {
    query: `query triage_goalUpdates($goalId: ID!, $first: Int, $after: String) {
      atlassianGoalUpdates(goalId: $goalId, first: $first, after: $after) {
        edges { node { ... on AtlassianGoalUpdate { id summary createdAt newState newScore } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { goalId: goalAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}goalUpdates`,
  };
}

/**
 * Teams a user belongs to.
 * Curated field: atlassianUserInTeams(userId: ID!)
 * Node: AtlassianTeam { id, displayName }.
 */
function buildUserTeamsQuery(userAri) {
  return {
    query: `query triage_userTeams($userId: ID!, $first: Int, $after: String) {
      atlassianUserInTeams(userId: $userId, first: $first, after: $after) {
        edges { node { ... on AtlassianTeam { id displayName } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { userId: userAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}userTeams`,
  };
}

/**
 * Members of a team.
 * Curated field: atlassianTeamMembers(teamAri: ID!)
 * Node: AtlassianUser { id, accountId, name }. `name` (not
 * `displayName`) is the User field; `accountId` is the plain Jira
 * account id used to compare members with the issue assignee.
 */
function buildTeamMembersQuery(teamAri) {
  return {
    query: `query triage_teamMembers($teamAri: ID!, $first: Int, $after: String) {
      atlassianTeamMembers(teamAri: $teamAri, first: $first, after: $after) {
        edges { node { ... on AtlassianUser { id accountId name } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    variables: { teamAri, first: TWG_FIRST, after: null },
    operationName: `${OP_PREFIX}teamMembers`,
  };
}

// ---- Response mapping ------------------------------------------------
// Every mapper is defensive: a missing field becomes null (or '' for
// text the triage rules concatenate), never a crash. Unknown extra
// fields from the API are ignored.

function mapGoal(node) {
  return {
    id: (node && node.id) || null,
    name: (node && node.name) || null,
    url: (node && node.url) || null,
  };
}

function mapComment(node) {
  const author = (node && node.author) || null;
  return {
    id: (node && node.id) || null,
    // Plain-text content (the API reference: "content of the comment
    // in plain text format"). Mapped to `created` because triage.js
    // reads comment.created for the stale check.
    content: (node && node.content) || '',
    created: (node && node.createdAt) || null,
    authorName: (author && author.name) || null,
    authorAccountId: (author && author.accountId) || null,
  };
}

function mapPullRequest(node) {
  return {
    id: (node && node.id) || null,
    title: (node && node.title) || null,
    // triage.js reads pr.state; the graph field is `status`.
    state: (node && node.status) || null,
  };
}

function mapDeployment(node) {
  return {
    id: (node && node.id) || null,
    displayName: (node && node.displayName) || null,
    state: (node && node.state) || null,
  };
}

function mapWorkItem(node) {
  const status = (node && node.status) || null;
  const category = (status && status.statusCategory) || null;
  return {
    id: (node && node.id) || null,
    key: (node && node.key) || null,
    statusName: (status && status.name) || null,
    statusCategoryKey: (category && category.key) || null,
  };
}

const DONE_STATUS_NAMES = /^(done|closed|resolved|released|completed|cancelled|canceled)$/i;

// Classify one assigned work item. The Jira status category wins
// over the display name: category "done" is finished whatever the
// custom status is called ("Released", "Shipped to prod", ...), and
// "new"/"indeterminate" are active. Without a category, known
// finished names are done and any other named status is active. An
// item with neither name nor category is `unknown` — it must never
// silently count as zero load (audit P1).
function classifyWorkItem(item) {
  const category = item && item.statusCategoryKey
    ? String(item.statusCategoryKey).toLowerCase()
    : null;
  if (category === 'done') return 'done';
  if (category === 'new' || category === 'indeterminate') return 'active';
  const name = item && item.statusName ? String(item.statusName).trim() : '';
  if (!name) return 'unknown';
  return DONE_STATUS_NAMES.test(name) ? 'done' : 'active';
}

function openWorkItems(items) {
  return (items || []).filter((item) => classifyWorkItem(item) === 'active');
}

// Used by the get-goal-progress / user goals-projects wiring; kept
// here so the mapping is written once.
// eslint-disable-next-line no-unused-vars
function mapGoalOrProject(node) {
  return {
    id: (node && node.id) || null,
    name: (node && node.name) || null,
    kind: (node && node.__typename) || null,
  };
}

// mapGoalUpdate shapes goal updates for fetchGoalUpdates, used by the
// getGoalProgress action in src/index.js.
function mapGoalUpdate(node) {
  return {
    id: (node && node.id) || null,
    summary: (node && node.summary) || '',
    createdAt: (node && node.createdAt) || null,
    newState: (node && node.newState) || null,
    newScore: (node && typeof node.newScore === 'number') ? node.newScore : null,
  };
}

function mapTeam(node) {
  return {
    id: (node && node.id) || null,
    displayName: (node && node.displayName) || null,
  };
}

function mapMember(node) {
  return {
    // accountId is the plain Jira account id (what triage.js compares
    // against the issue assignee). node.id is the user ARI, NOT the
    // account id — never use it as one.
    accountId: (node && node.accountId) || null,
    displayName: (node && node.name) || null,
  };
}

function nodesFrom(data, field, mapper) {
  const edges = (data && data[field] && data[field].edges) || [];
  return edges.map((edge) => edge && edge.node).filter(Boolean).map(mapper);
}

// B01: a connection is only readable when the field is present and
// carries an edges array. A missing/null field or a non-array edges
// value is a malformed read — it must surface as an error with
// state `unknown`, never as an empty (absent) result. A well-formed
// connection with zero edges is `unknown` too on a live read: a
// missing Graph scope silently omits rows (gotcha #4), so zero rows
// cannot confirm absence. Only returned rows prove `present`.
function connectionInfo(data, field, mapper) {
  const connection = data && data[field];
  if (!connection || !Array.isArray(connection.edges)) {
    return { wellFormed: false, nodes: [], state: 'unknown' };
  }
  const nodes = connection.edges
    .map((edge) => edge && edge.node)
    .filter(Boolean)
    .map(mapper);
  const pageInfo = connection.pageInfo || {};
  return {
    wellFormed: true,
    nodes,
    state: nodes.length > 0 ? 'present' : 'unknown',
    hasNextPage: pageInfo.hasNextPage === true,
    endCursor: pageInfo.endCursor || null,
  };
}

// ---- Transport -------------------------------------------------------
// One GraphQL call as the user, with up to 2 retries on transient
// errors. Answers { ok, data, error } and never throws. A call counts
// as good ONLY when it has data AND no errors array — the API reports
// some failures with HTTP 200, so response.ok alone is not enough.
async function runTwgQuery(apiClient, built) {
  const { query, variables, operationName } = built;
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let json = null;
    try {
      const response = await apiClient.requestTeamworkGraph(query, variables, operationName);
      status = response.status;
      json = await response.json().catch(() => null);
    } catch (error) {
      json = { errors: [{ message: String((error && error.message) || error) }] };
    }
    const errors = Array.isArray(json && json.errors) ? json.errors : [];
    const firstError = errors.length > 0
      ? String(errors[0].message || 'Teamwork Graph error').slice(0, 200)
      : (status >= 400 ? `HTTP ${status}` : null);
    if (!firstError && json && json.data) {
      return { ok: true, data: json.data, error: null };
    }
    if (attempt < 2 && TRANSIENT.test(`${firstError || ''} ${status}`)) {
      await sleep(Math.min(800, 200 * 2 ** attempt) + Math.floor(Math.random() * 100));
      continue;
    }
    return { ok: false, data: (json && json.data) || null, error: firstError || 'no-data' };
  }
}

function skippedSources() {
  return {
    goals: 'skipped',
    comments: 'skipped',
    pullRequests: 'skipped',
    deployments: 'skipped',
    workload: 'skipped',
  };
}

// B01 tri-state evidence: nothing was read, so every source is
// `unknown` and triage.js applies no graph-dependent penalty.
function unknownStates() {
  return {
    goals: 'unknown',
    comments: 'unknown',
    pullRequests: 'unknown',
    deployments: 'unknown',
    workload: 'unknown',
  };
}

function emptyContext(live, note, sources, states) {
  return {
    live,
    goals: [],
    comments: [],
    pullRequests: [],
    deployments: [],
    assigneeWorkload: null,
    teamWorkloads: [],
    note,
    sources,
    states: states || unknownStates(),
  };
}

// Fetch a user's assigned work items from Teamwork Graph and return their
// real active (open) work items. Never throws and never invents a count:
// on failure it returns ok: false with activeCount null and items [].
// B01: a well-formed EMPTY connection is unverified (a missing scope
// looks identical), so it also returns activeCount null with state
// `unknown` instead of claiming 0. Rows returned — even all Done —
// prove the read works, so an open count of 0 is then verified.
// Hard cap on workload pagination: 10 pages x 25 = 250 assigned
// items. Beyond that the count is a lower bound, reported as such.
const WORKLOAD_MAX_PAGES = 10;

async function fetchAssigneeWorkload(apiClient, userAri) {
  if (!apiClient || !userAri) {
    return { ok: false, state: 'unknown', activeCount: null, items: [], error: 'MISSING_USER_ARI' };
  }
  // Paginate: the curated query caps `first` at 25, so a single page
  // silently undercounts anyone with more assigned items (audit P1:
  // 25 Done items on page 1 hid the active items on page 2).
  const allItems = [];
  let after = null;
  let truncated = false;
  for (let page = 0; page < WORKLOAD_MAX_PAGES; page++) {
    const res = await runTwgQuery(apiClient, buildUserAssignedWorkItemsQuery(userAri, after));
    if (!res.ok) {
      return { ok: false, state: 'unknown', activeCount: null, items: [], error: res.error };
    }
    const info = connectionInfo(res.data, 'atlassianUserAssignedJiraWorkItems', mapWorkItem);
    if (!info.wellFormed) {
      return { ok: false, state: 'unknown', activeCount: null, items: [], error: 'MALFORMED_WORKLOAD_CONNECTION' };
    }
    allItems.push(...info.nodes);
    if (!info.hasNextPage) break;
    if (!info.endCursor) { truncated = true; break; }
    after = info.endCursor;
    if (page === WORKLOAD_MAX_PAGES - 1) truncated = true;
  }
  if (allItems.length === 0) {
    return { ok: false, state: 'unknown', activeCount: null, items: [], error: 'UNVERIFIED_EMPTY_WORKLOAD' };
  }
  const openItems = openWorkItems(allItems);
  // An item with no readable status cannot be classified; claiming
  // the verified-open count as the total would understate load.
  if (allItems.some((item) => classifyWorkItem(item) === 'unknown')) {
    return {
      ok: false, state: 'unknown', activeCount: null, items: openItems,
      error: 'UNVERIFIED_MISSING_STATUS',
    };
  }
  if (truncated && openItems.length <= OVERLOAD_THRESHOLD) {
    // More pages exist but were not read, and the partial count does
    // not already prove overload: "within the limit" is unverified.
    return {
      ok: false, state: 'unknown', activeCount: null, items: openItems,
      truncated: true, error: 'UNVERIFIED_WORKLOAD_TRUNCATED',
    };
  }
  return {
    ok: true, state: 'present', activeCount: openItems.length,
    items: openItems, truncated, countIsLowerBound: truncated, error: null,
  };
}

// Best-effort team workloads anchored on one user (the assignee when
// overloaded, the reporter when the issue is unassigned): their
// teams, the members, and each member's real workload. Never
// invents a count — a member whose workload read fails or is
// unverified gets activeCount null, and triage.js never recommends
// an unknown or over-limit workload. Returns [] on any failure.
async function fetchTeamWorkloads(apiClient, anchorAri, excludeAccountId) {
  try {
    const teamsRes = await runTwgQuery(apiClient, buildUserTeamsQuery(anchorAri));
    if (!teamsRes.ok) return [];
    const teams = nodesFrom(teamsRes.data, 'atlassianUserInTeams', mapTeam);
    const membersByTeam = await Promise.all(
      teams.slice(0, 3).map((team) => runTwgQuery(apiClient, buildTeamMembersQuery(team.id)))
    );
    const members = membersByTeam.flatMap((teamRes) => (
      teamRes.ok ? nodesFrom(teamRes.data, 'atlassianTeamMembers', mapMember) : []
    ));
    const seenAccountIds = new Set(excludeAccountId ? [excludeAccountId] : []);
    const uniqueMembers = members.filter((member) => {
      if (!member.accountId || seenAccountIds.has(member.accountId)) return false;
      seenAccountIds.add(member.accountId);
      return true;
    });
    return await Promise.all(
      uniqueMembers.slice(0, 12).map(async (member) => {
        const memberRes = await fetchAssigneeWorkload(
          apiClient, userAriFromAccountId(member.accountId));
        return {
          accountId: member.accountId,
          displayName: member.displayName,
          activeCount: memberRes.ok ? memberRes.activeCount : null,
        };
      })
    );
  } catch (error) {
    return [];
  }
}

// Fetch the updates for a goal from Teamwork Graph. Never throws and never
// invents updates: on failure it returns ok: false with updates [] and latest null.
async function fetchGoalUpdates(apiClient, goalAri) {
  if (!apiClient || !goalAri) {
    return { ok: false, updates: [], latest: null, error: 'MISSING_GOAL_ARI' };
  }
  const res = await runTwgQuery(apiClient, buildGoalUpdatesQuery(goalAri));
  if (!res.ok) {
    return { ok: false, state: 'unknown', updates: [], latest: null, error: res.error };
  }
  const info = connectionInfo(res.data, 'atlassianGoalUpdates', mapGoalUpdate);
  if (!info.wellFormed) {
    return { ok: false, state: 'unknown', updates: [], latest: null, error: 'MALFORMED_GOAL_UPDATES_CONNECTION' };
  }
  return {
    ok: true,
    state: info.state,
    updates: info.nodes,
    latest: latestGoalUpdate(info.nodes),
    error: null,
  };
}

// Pick the most recent goal update by createdAt; fall back to the first
// update when none has a date, and to null for an empty list.
function latestGoalUpdate(updates) {
  if (!updates || updates.length === 0) return null;
  let latest = null;
  for (const update of updates) {
    if (!latest) { latest = update; continue; }
    if (update.createdAt && (!latest.createdAt || update.createdAt > latest.createdAt)) {
      latest = update;
    }
  }
  return latest;
}

/**
 * Fetch the Teamwork Graph context for one issue.
 *
 * When TWG_LIVE is false, or when the live read cannot even start
 * (no API client, no cloudId, no numeric issue id), this returns a
 * degraded context with live: false and a note explaining why — no
 * network call is made and nothing throws.
 *
 * When the live read runs, the echo query goes first (connectivity
 * check). If it fails, every source is 'error' and the note says so.
 * Otherwise the four primary curated queries run in parallel, then
 * the assignee workload, then (best-effort) the assignee's teams and
 * their members' workloads. Each source records 'ok' or 'error' in
 * `sources`; a failed source yields an empty list for that source, a
 * `note` naming the failed sources, and — via triage.js — suppression
 * of the graph-dependent signals for that source, so a failed read
 * never masquerades as "no goals" / "no pull requests". Failures are
 * logged with console.error (failure-only; successes leave no logs,
 * matching the resolver's logging rule).
 *
 * @param {object} apiClient - api.asUser() from @forge/api (live only).
 * @param {object} issue - { id, key, assignee: { accountId } | null }.
 *   `id` must be the NUMERIC Jira issue id (from the Jira REST read);
 *   the key alone cannot build the issue ARI.
 * @param {string} cloudId - the site id from the request context
 *   (req.context.cloudId for the panel, payload.context.cloudId for
 *   Rovo/MCP actions). Needed to build the issue ARI.
 * @returns {Promise<object>} { live, goals, comments, pullRequests,
 *   deployments, assigneeWorkload, teamWorkloads, note, sources }
 */
async function fetchTriageContext(apiClient, issue, cloudId) {
  if (!TWG_LIVE) {
    return emptyContext(
      false,
      'Teamwork Graph live read is not wired yet (phase 2). ' +
        'The panel and the agent triage on Jira issue data only for now.',
      skippedSources()
    );
  }

  if (!apiClient) {
    return emptyContext(
      false,
      'Teamwork Graph was not read: no API client was provided.',
      skippedSources()
    );
  }

  if (!cloudId) {
    return emptyContext(
      false,
      'Teamwork Graph was not read: the site ID is missing, so the issue ARI could not be built.',
      skippedSources()
    );
  }

  const issueId = issue && issue.id;
  if (!issueId) {
    return emptyContext(
      false,
      'Teamwork Graph was not read: the issue has no numeric ID, so the issue ARI could not be built.',
      skippedSources()
    );
  }

  const issueAri = workItemAri(cloudId, issueId);
  const assigneeAri = issue.assignee && issue.assignee.accountId
    ? userAriFromAccountId(issue.assignee.accountId)
    : null;

  // Echo first: if the API itself cannot be reached, say so plainly
  // instead of running four queries that will all fail the same way.
  const echo = await runTwgQuery(apiClient, buildEchoQuery());
  if (!echo.ok) {
    console.error(`[triage-context] Teamwork Graph echo failed: ${echo.error}`);
    return emptyContext(
      true,
      `Teamwork Graph could not be reached (echo failed: ${echo.error}). Recommendations use Jira data only.`,
      {
        goals: 'error',
        comments: 'error',
        pullRequests: 'error',
        deployments: 'error',
        workload: 'error',
      }
    );
  }

  const [goalsRes, commentsRes, prsRes, depsRes] = await Promise.all([
    runTwgQuery(apiClient, buildWorkItemGoalsQuery(issueAri)),
    runTwgQuery(apiClient, buildWorkItemCommentsQuery(issueAri)),
    runTwgQuery(apiClient, buildLinkedPullRequestsQuery(issueAri)),
    runTwgQuery(apiClient, buildLinkedDeploymentsQuery(issueAri)),
  ]);

  // B01: derive the tri-state per source. A malformed connection
  // (field missing / edges not an array) is an error, not an empty
  // result. A well-formed zero-row connection is `unknown`
  // (unverified), never confirmed absence.
  const sourceReads = [
    ['goals', goalsRes, 'jiraWorkItemGoals', mapGoal],
    ['comments', commentsRes, 'jiraWorkItemComments', mapComment],
    ['pullRequests', prsRes, 'jiraWorkItemLinkedExternalPullRequests', mapPullRequest],
    ['deployments', depsRes, 'jiraWorkItemLinkedExternalDeployments', mapDeployment],
  ];
  const sources = { workload: 'skipped' };
  const states = { workload: 'unknown' };
  const lists = {};
  const failedNames = [];
  const unverifiedNames = [];
  for (const [name, res, field, mapper] of sourceReads) {
    if (!res.ok) {
      console.error(`[triage-context] Teamwork Graph ${name} query failed: ${res.error}`);
      sources[name] = 'error';
      states[name] = 'unknown';
      lists[name] = [];
      failedNames.push(name);
      continue;
    }
    const info = connectionInfo(res.data, field, mapper);
    if (!info.wellFormed) {
      console.error(`[triage-context] Teamwork Graph ${name} connection malformed`);
      sources[name] = 'error';
      states[name] = 'unknown';
      lists[name] = [];
      failedNames.push(name);
      continue;
    }
    sources[name] = 'ok';
    states[name] = info.state;
    lists[name] = info.nodes;
    if (info.state === 'unknown') unverifiedNames.push(name);
  }

  const goals = lists.goals;
  const comments = lists.comments;
  const pullRequests = lists.pullRequests;
  const deployments = lists.deployments;

  let assigneeWorkload = null;
  let teamWorkloads = [];
  if (assigneeAri) {
    const workloadRes = await fetchAssigneeWorkload(apiClient, assigneeAri);
    states.workload = workloadRes.state || 'unknown';
    if (workloadRes.ok) {
      sources.workload = 'ok';
      assigneeWorkload = { activeCount: workloadRes.activeCount };
    } else if (String(workloadRes.error || '').startsWith('UNVERIFIED_')) {
      // The read ran but cannot prove the count (empty connection,
      // unreadable statuses, or truncated pagination): unverified,
      // not a failure and not a verified zero (B01/P1).
      sources.workload = 'ok';
      unverifiedNames.push('workload');
    } else {
      sources.workload = 'error';
      console.error(`[triage-context] Teamwork Graph assigned-work query failed: ${workloadRes.error}`);
      failedNames.push('workload');
    }

    // Team workloads are resolved best-effort (fetchTeamWorkloads):
    // a failed lookup falls back to "keep" instead of erroring, and
    // unknown member workloads stay null. The lookup is skipped
    // when the assignee is verified within the overload limit:
    // triage.js only reads teamWorkloads in the reassign branch, so
    // the common case stays at ~6 GraphQL calls with identical
    // output. When the workload is unverified or over the limit,
    // the lookup runs as before (conservative).
    const assigneeWithinLimit = workloadRes.ok && workloadRes.activeCount <= OVERLOAD_THRESHOLD;
    if (!assigneeWithinLimit) {
      teamWorkloads = await fetchTeamWorkloads(
        apiClient, assigneeAri,
        issue.assignee && issue.assignee.accountId);
    }
  } else if (issue.reporter && issue.reporter.accountId) {
    // Unassigned issue (audit P1): anchor the team lookup on the
    // reporter so triage.js can suggest the least-loaded verified
    // teammate within the limit instead of always asking the lead.
    // Without a reporter there is no team context and triage.js
    // honestly falls back to ask-lead.
    teamWorkloads = await fetchTeamWorkloads(
      apiClient, userAriFromAccountId(issue.reporter.accountId), null);
  }

  const noteParts = [];
  if (failedNames.length > 0) {
    noteParts.push(
      `Teamwork Graph could not be read for: ${failedNames.join(', ')}. ` +
        'Recommendations use Jira data only and may be incomplete.'
    );
  }
  if (unverifiedNames.length > 0) {
    noteParts.push(
      `Teamwork Graph returned no rows for: ${unverifiedNames.join(', ')}. ` +
        'That absence could not be verified (a missing Graph scope looks the same), so no penalty was applied for it.'
    );
  }
  const note = noteParts.length === 0 ? null : noteParts.join(' ');

  return {
    live: true,
    goals,
    comments,
    pullRequests,
    deployments,
    assigneeWorkload,
    teamWorkloads,
    note,
    sources,
    states,
  };
}

module.exports = {
  TWG_LIVE,
  TWG_FIRST,
  OP_PREFIX,
  workItemAri,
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
  connectionInfo,
  unknownStates,
  fetchTriageContext,
  fetchAssigneeWorkload,
  fetchTeamWorkloads,
  classifyWorkItem,
  fetchGoalUpdates,
  latestGoalUpdate,
};
