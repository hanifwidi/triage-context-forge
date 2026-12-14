/**
 * Local tests for the deterministic triage rules (src/triage.js) and the
 * Teamwork Graph query builders (src/twg.js). Plain Node, no Forge
 * runtime and no auth needed. Run with: npm test
 *
 * The tests freeze "now" so the stale signal is stable whenever the
 * suite runs.
 */

const assert = require('assert');
const { triageIssue, adfToText, normaliseIssueId } = require('../src/triage');
const twg = require('../src/twg');

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-09T09:00:00.000Z');
const daysAgo = (days) => new Date(NOW - days * DAY_MS).toISOString();

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`FAIL - ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

const pendingAsync = [];
function asyncTest(name, fn) {
  pendingAsync.push(
    (async () => {
      try {
        await fn();
        console.log(`ok - ${name}`);
      } catch (error) {
        console.error(`FAIL - ${name}: ${error.message}`);
        process.exitCode = 1;
      }
    })()
  );
}

const TEAM = [
  { accountId: 'anna', displayName: 'Anna', activeCount: 7 },
  { accountId: 'ben', displayName: 'Ben', activeCount: 2 },
  { accountId: 'cara', displayName: 'Cara', activeCount: 4 },
];

// 1. Full-signal bug: bug + crash keyword + no goal + stale + open PR
//    without deploy + overloaded assignee. Score 1 + 2 + 1 + 1 + 1 = 6.
test('full-signal bug escalates to Highest and suggests reassign', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-42',
      summary: 'Checkout crashes when payment is submitted',
      description: 'Users report the checkout page crashes on submit. This is blocking the release.',
      issueType: 'Bug',
      status: 'In Progress',
      priority: 'Medium',
      assignee: { accountId: 'anna', displayName: 'Anna' },
      updated: daysAgo(12),
      created: daysAgo(20),
    },
    {
      goals: [],
      comments: [{ created: daysAgo(12) }],
      pullRequests: [{ state: 'OPEN' }],
      deployments: [],
      assigneeWorkload: { activeCount: 7 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.score, 6);
  assert.strictEqual(result.recommendedPriority, 'Highest');
  assert.strictEqual(result.priorityChanged, true);
  assert.strictEqual(result.assignee.action, 'reassign');
  assert.strictEqual(result.assignee.accountId, 'ben');
  assert.ok(result.signals.some((signal) => signal.id === 'no-goal-link'));
  assert.ok(result.signals.some((signal) => signal.id === 'stale'));
  assert.ok(result.signals.some((signal) => signal.id === 'awaiting-deploy'));
  assert.ok(result.signals.some((signal) => signal.id === 'overloaded'));
  assert.ok(result.nextSteps.length >= 4);
});

// 2. Healthy task: goal linked, recent activity, assignee within limit.
test('healthy task keeps its priority and assignee', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-7',
      summary: 'Add a help link to the settings page',
      description: 'Small usability improvement.',
      issueType: 'Task',
      status: 'In Progress',
      priority: 'Medium',
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(1),
      created: daysAgo(5),
    },
    {
      goals: [{ id: 'goal-1' }],
      comments: [{ created: daysAgo(1) }],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.score, 0);
  assert.strictEqual(result.recommendedPriority, 'Medium');
  assert.strictEqual(result.priorityChanged, false);
  assert.strictEqual(result.assignee.action, 'keep');
  assert.strictEqual(result.signals.length, 0);
  assert.strictEqual(result.nextSteps.length, 1);
});

// 3. Stale task with no goal: score 2 -> High.
test('stale task without a goal escalates to High', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-9',
      summary: 'Review the onboarding copy',
      description: '',
      issueType: 'Task',
      status: 'To Do',
      priority: 'Low',
      assignee: { accountId: 'cara', displayName: 'Cara' },
      updated: daysAgo(10),
      created: daysAgo(30),
    },
    {
      goals: [],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 4 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.score, 2);
  assert.strictEqual(result.recommendedPriority, 'High');
  assert.ok(result.nextSteps.some((step) => step.text.includes('Link this issue to a goal')));
});

// 4. Unassigned issue: suggest the least loaded team member.
test('unassigned issue suggests the least loaded member', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-11',
      summary: 'Update the API documentation',
      description: '',
      issueType: 'Task',
      status: 'To Do',
      priority: 'Medium',
      assignee: null,
      updated: daysAgo(2),
      created: daysAgo(3),
    },
    {
      goals: [{ id: 'goal-2' }],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: null,
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.assignee.action, 'assign');
  assert.strictEqual(result.assignee.accountId, 'ben');
});

// 5. Done issue: never re-prioritised, even with risk signals.
test('done issue keeps its priority', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-3',
      summary: 'Login page crashes on old browsers',
      description: 'Crash on submit.',
      issueType: 'Bug',
      status: 'Done',
      priority: 'Medium',
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(2),
      created: daysAgo(9),
    },
    {
      goals: [],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.recommendedPriority, 'Medium');
  assert.strictEqual(result.priorityChanged, false);
  assert.ok(result.priorityReasons[0].includes('Done'));
  assert.strictEqual(result.nextSteps.length, 1);
  assert.ok(result.nextSteps[0].text.includes('already Done'));
});

// 6. Word boundaries: "download" must not trigger on "down".
test('urgency keywords need word boundaries', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-15',
      summary: 'Download fails for large files',
      description: 'The download stops halfway.',
      issueType: 'Task',
      status: 'In Progress',
      priority: 'Low',
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(1),
      created: daysAgo(2),
    },
    {
      goals: [{ id: 'goal-3' }],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.score, 0);
  assert.ok(!result.signals.some((signal) => signal.id === 'urgency-keywords'));
});

// 7. No context at all: triage still runs on the issue alone.
test('triage runs with no context', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-1',
      summary: 'Fix the typo on the home page',
      description: '',
      issueType: 'Task',
      status: 'To Do',
      priority: 'Low',
      assignee: null,
      updated: daysAgo(1),
      created: daysAgo(1),
    },
    null,
    NOW
  );
  assert.strictEqual(result.score, 1); // no-goal-link only
  assert.strictEqual(result.recommendedPriority, 'Medium');
  assert.strictEqual(result.assignee.action, 'ask-lead');
});

// 8. Teamwork Graph query builders use named operations, variables
//    and inline fragments (the API refuses anonymous operations).
test('twg query builders use named operations, variables and fragments', () => {
  const echo = twg.buildEchoQuery();
  assert.strictEqual(echo.operationName, 'triage_echo');
  assert.ok(echo.query.includes('query triage_echo'));
  assert.ok(echo.query.includes('echo(myString: "Hello World!")'));
  const goals = twg.buildWorkItemGoalsQuery('ari:cloud:jira:cloud-1:issue/10000');
  assert.strictEqual(goals.operationName, 'triage_workItemGoals');
  assert.ok(goals.query.includes('jiraWorkItemGoals'));
  assert.ok(goals.query.includes('... on AtlassianGoal'));
  assert.ok(goals.query.includes('name'));
  assert.strictEqual(goals.variables.id, 'ari:cloud:jira:cloud-1:issue/10000');
  assert.strictEqual(goals.variables.first, 25);
  const comments = twg.buildWorkItemCommentsQuery('x');
  assert.ok(comments.query.includes('jiraWorkItemComments'));
  assert.ok(comments.query.includes('... on JiraWorkItemComment'));
  assert.ok(comments.query.includes('content'));
  assert.ok(comments.query.includes('createdAt'));
  assert.strictEqual(comments.variables.since, 'P30D');
  assert.ok(twg.buildLinkedPullRequestsQuery('x').query.includes('jiraWorkItemLinkedExternalPullRequests'));
  assert.ok(twg.buildLinkedPullRequestsQuery('x').query.includes('... on ExternalPullRequest'));
  assert.ok(twg.buildLinkedDeploymentsQuery('x').query.includes('jiraWorkItemLinkedExternalDeployments'));
  assert.ok(twg.buildUserAssignedWorkItemsQuery('u').query.includes('atlassianUserAssignedJiraWorkItems'));
  assert.ok(twg.buildGoalUpdatesQuery('g').query.includes('atlassianGoalUpdates'));
  assert.strictEqual(
    twg.workItemAri('cloud-1', '10000'),
    'ari:cloud:jira:cloud-1:issue/10000'
  );
  assert.strictEqual(
    twg.userAriFromAccountId('abc123'),
    'ari:cloud:identity::user/abc123'
  );
});

// Helpers for the live-path tests below: a fake TWG API client that
// answers canned GraphQL bodies per operation name, and a Relay
// connection builder.
function fakeTwgClient(respond) {
  return {
    requestTeamworkGraph: async (query, variables, operationName) => ({
      ok: true,
      status: 200,
      json: async () => respond(operationName, variables),
    }),
  };
}
function connection(nodes) {
  return {
    edges: nodes.map((node) => ({ node })),
    pageInfo: { hasNextPage: false, endCursor: null },
  };
}

// 9. TWG_LIVE is true now: without an API client (or without a
//    cloudId / numeric issue id) the fetch degrades to a noted stub
//    and makes no network call.
asyncTest('twg fetch degrades without a client, cloudId or issue id', async () => {
  assert.strictEqual(twg.TWG_LIVE, true);
  const noClient = await twg.fetchTriageContext(null, { id: '10000' }, 'cloud-1');
  assert.strictEqual(noClient.live, false);
  assert.deepStrictEqual(noClient.goals, []);
  assert.ok(noClient.note.includes('no API client'));
  assert.strictEqual(noClient.sources.goals, 'skipped');
  const mustNotCall = fakeTwgClient(() => {
    throw new Error('must not be called');
  });
  const noCloud = await twg.fetchTriageContext(mustNotCall, { id: '10000' }, null);
  assert.ok(noCloud.note.includes('site ID'));
  const noId = await twg.fetchTriageContext(mustNotCall, { key: 'KAN-1' }, 'cloud-1');
  assert.ok(noId.note.includes('numeric ID'));
});

// 10. Live path end to end with a fake API client: echo, goals,
//     comments, PRs, deployments, assignee workload (OPEN items only)
//     and team members with real workload counts.
asyncTest('twg live path maps real graph shapes', async () => {
  const client = fakeTwgClient((op, vars) => {
    switch (op) {
      case 'triage_echo':
        return { data: { echo: 'Hello World!' } };
      case 'triage_workItemGoals':
        return { data: { jiraWorkItemGoals: connection([{ id: 'ari:goal/G-1', name: 'Ship v2', url: 'https://kuilxhaia.atlassian.net/goals/G-1' }]) } };
      case 'triage_workItemComments':
        return { data: { jiraWorkItemComments: connection([{ id: 'c-1', content: 'Decided: use approach X.', createdAt: daysAgo(1), author: { name: 'Kuil', accountId: 'u-kuil' } }]) } };
      case 'triage_linkedPullRequests':
        return { data: { jiraWorkItemLinkedExternalPullRequests: connection([{ id: 'pr-1', title: 'Fix checkout', status: 'OPEN' }]) } };
      case 'triage_linkedDeployments':
        return { data: { jiraWorkItemLinkedExternalDeployments: connection([]) } };
      case 'triage_assignedWork': {
        if (vars.userId === 'ari:cloud:identity::user/u-assignee') {
          return { data: { atlassianUserAssignedJiraWorkItems: connection([
            { id: 'i-1', key: 'KAN-2', status: { name: 'In Progress' } },
            { id: 'i-2', key: 'KAN-3', status: { name: 'To Do' } },
            { id: 'i-3', key: 'KAN-4', status: { name: 'Done' } },
          ]) } };
        }
        if (vars.userId === 'ari:cloud:identity::user/u1') {
          return { data: { atlassianUserAssignedJiraWorkItems: connection([{ id: 'i-5', key: 'KAN-5', status: { name: 'To Do' } }]) } };
        }
        if (vars.userId === 'ari:cloud:identity::user/u2') {
          return { data: { atlassianUserAssignedJiraWorkItems: connection([
            { id: 'i-6', key: 'KAN-6', status: { name: 'To Do' } },
            { id: 'i-7', key: 'KAN-7', status: { name: 'In Progress' } },
            { id: 'i-8', key: 'KAN-8', status: { name: 'To Do' } },
          ]) } };
        }
        return { data: { atlassianUserAssignedJiraWorkItems: connection([]) } };
      }
      case 'triage_userTeams':
        return { data: { atlassianUserInTeams: connection([{ id: 'ari:cloud:identity::team/t-1', displayName: 'Squad' }]) } };
      case 'triage_teamMembers':
        return { data: { atlassianTeamMembers: connection([
          { id: 'ari:cloud:identity::user/u1', accountId: 'u1', name: 'Uma' },
          { id: 'ari:cloud:identity::user/u2', accountId: 'u2', name: 'Vic' },
        ]) } };
      default:
        return { data: {} };
    }
  });
  const issue = {
    id: '10000',
    key: 'KAN-1',
    summary: 'Create your first tasks',
    description: '',
    issueType: 'Task',
    status: 'To Do',
    priority: 'High',
    assignee: { accountId: 'u-assignee', displayName: 'Kuil Haia' },
    updated: daysAgo(1),
    created: daysAgo(2),
  };
  const context = await twg.fetchTriageContext(client, issue, 'cloud-1');
  assert.strictEqual(context.live, true);
  // B01: deployments returned zero rows on a live read, so the
  // absence is unverified and the note says so.
  assert.ok(context.note.includes('deployments'));
  assert.ok(context.note.includes('could not be verified'));
  assert.deepStrictEqual(context.sources, { goals: 'ok', comments: 'ok', pullRequests: 'ok', deployments: 'ok', workload: 'ok' });
  assert.deepStrictEqual(context.states, { goals: 'present', comments: 'present', pullRequests: 'present', deployments: 'unknown', workload: 'present' });
  assert.strictEqual(context.goals[0].name, 'Ship v2');
  assert.strictEqual(context.goals[0].url, 'https://kuilxhaia.atlassian.net/goals/G-1');
  assert.strictEqual(context.comments[0].content, 'Decided: use approach X.');
  assert.strictEqual(context.comments[0].created, daysAgo(1));
  assert.strictEqual(context.comments[0].authorName, 'Kuil');
  assert.strictEqual(context.pullRequests[0].state, 'OPEN');
  assert.deepStrictEqual(context.deployments, []);
  // Assignee workload counts OPEN items only: 2 of 3 (one is Done).
  assert.strictEqual(context.assigneeWorkload.activeCount, 2);
  // Tier B short-circuit: the assignee has 2 items (within the limit
  // of 5), so the team lookup is skipped and teamWorkloads stays empty.
  // (Before Tier B this returned Uma/Vic with real counts.)
  assert.deepStrictEqual(context.teamWorkloads, []);
  // Triage on the live context: goal linked, recent activity, one
  // OPEN PR but deployments are unverified-empty (B01), so
  // awaiting-deploy does NOT fire and no penalty is applied.
  const result = triageIssue(issue, context, NOW);
  assert.strictEqual(result.score, 0);
  assert.strictEqual(result.recommendedPriority, 'High');
  assert.strictEqual(result.priorityChanged, false);
  assert.ok(!result.signals.some((signal) => signal.id === 'awaiting-deploy'));
  assert.strictEqual(result.contextStates.deployments, 'unknown');
  assert.ok(result.uncertainties.some((text) => text.includes('deployments')));
  assert.strictEqual(result.assignee.action, 'keep');
});

// 11. A failed goals query is reported, never mistaken for "no goals":
//     the no-goal-link signal is suppressed for that source.
asyncTest('twg goals failure is reported, not mistaken for no goals', async () => {
  const client = fakeTwgClient((op) => {
    if (op === 'triage_echo') return { data: { echo: 'Hello World!' } };
    if (op === 'triage_workItemGoals') {
      return { errors: [{ message: 'Field jiraWorkItemGoals failed: scope not granted' }] };
    }
    const field = {
      triage_workItemComments: 'jiraWorkItemComments',
      triage_linkedPullRequests: 'jiraWorkItemLinkedExternalPullRequests',
      triage_linkedDeployments: 'jiraWorkItemLinkedExternalDeployments',
    }[op];
    return { data: { [field]: connection([]) } };
  });
  const issue = {
    id: '10000',
    key: 'KAN-1',
    summary: 'Create your first tasks',
    description: '',
    issueType: 'Task',
    status: 'To Do',
    priority: 'Medium',
    assignee: null,
    updated: daysAgo(1),
    created: daysAgo(2),
  };
  const context = await twg.fetchTriageContext(client, issue, 'cloud-1');
  assert.strictEqual(context.sources.goals, 'error');
  assert.strictEqual(context.sources.comments, 'ok');
  assert.deepStrictEqual(context.goals, []);
  assert.ok(context.note.includes('goals'));
  const result = triageIssue(issue, context, NOW);
  assert.ok(!result.signals.some((signal) => signal.id === 'no-goal-link'));
  assert.strictEqual(result.score, 0);
});

// 12. An echo failure marks every source as error (connectivity, not
//     an empty graph).
asyncTest('twg echo failure marks every source as error', async () => {
  const client = fakeTwgClient((op) => {
    if (op === 'triage_echo') return { errors: [{ message: 'Service unavailable' }] };
    return { data: {} };
  });
  const context = await twg.fetchTriageContext(client, { id: '10000', key: 'KAN-1' }, 'cloud-1');
  assert.strictEqual(context.live, true);
  assert.deepStrictEqual(context.goals, []);
  assert.ok(context.note.includes('echo'));
  assert.strictEqual(context.sources.goals, 'error');
  assert.strictEqual(context.sources.workload, 'error');
});

// 13. The stale check ignores comment dates when the comments read
//     failed (a recent comment the API could not return must not make
//     a quiet issue look fresh).
test('stale check ignores comment dates when the comments read failed', () => {
  const issue = {
    key: 'KAN-9',
    summary: 'Review the onboarding copy',
    description: '',
    issueType: 'Task',
    status: 'To Do',
    priority: 'Low',
    assignee: null,
    updated: daysAgo(10),
    created: daysAgo(30),
  };
  const base = {
    live: true,
    goals: [{ id: 'g-1' }],
    comments: [{ created: daysAgo(1) }],
    pullRequests: [],
    deployments: [],
    assigneeWorkload: null,
    teamWorkloads: [],
    note: null,
  };
  const withComments = {
    ...base,
    sources: { goals: 'ok', comments: 'ok', pullRequests: 'ok', deployments: 'ok', workload: 'skipped' },
  };
  const commentsFailed = {
    ...base,
    sources: { ...withComments.sources, comments: 'error' },
  };
  const fresh = triageIssue(issue, withComments, NOW);
  assert.ok(!fresh.signals.some((signal) => signal.id === 'stale'));
  const stale = triageIssue(issue, commentsFailed, NOW);
  assert.ok(stale.signals.some((signal) => signal.id === 'stale'));
});

// 13. The wired get-assignee-workload helper returns OPEN items only:
//     To Do and In Progress count; Done, Closed and Resolved do not.
//     (No-status items are covered by P1-1: they make the count
//     unverified instead of silently counting as zero load.)
asyncTest('twg assignee workload returns open items only', async () => {
  const seen = [];
  const client = fakeTwgClient((op) => {
    seen.push(op);
    if (op === 'triage_assignedWork') {
      return {
        data: {
          atlassianUserAssignedJiraWorkItems: connection([
            { id: 'w1', key: 'KAN-1', status: { name: 'To Do' } },
            { id: 'w2', key: 'KAN-2', status: { name: 'In Progress' } },
            { id: 'w3', key: 'KAN-3', status: { name: 'Done' } },
            { id: 'w4', key: 'KAN-4', status: { name: 'Closed' } },
            { id: 'w5', key: 'KAN-5', status: { name: 'Resolved' } },
          ]),
        },
      };
    }
    return { data: {} };
  });
  const result = await twg.fetchAssigneeWorkload(client, 'ari:cloud:identity::user/u1');
  assert.ok(seen.includes('triage_assignedWork'));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.activeCount, 2);
  assert.deepStrictEqual(result.items.map((item) => item.key), ['KAN-1', 'KAN-2']);
});

// 14. A failed workload read invents no count: activeCount stays null.
asyncTest('twg assignee workload failure returns no invented count', async () => {
  const client = fakeTwgClient(() => ({
    errors: [{ message: 'Field atlassianUserAssignedJiraWorkItems failed: scope not granted' }],
  }));
  const result = await twg.fetchAssigneeWorkload(client, 'ari:cloud:identity::user/u1');
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.activeCount, null);
  assert.deepStrictEqual(result.items, []);
});

// 15. The wired get-goal-progress helper returns mapped updates, latest by date.
asyncTest('twg goal updates return mapped updates and the latest', async () => {
  const seen = [];
  const client = fakeTwgClient((op) => {
    seen.push(op);
    if (op === 'triage_goalUpdates') {
      return {
        data: {
          atlassianGoalUpdates: connection([
            { id: 'u1', summary: 'On track', createdAt: '2026-12-01T09:00:00.000Z', newState: 'ON_TRACK', newScore: 0.8 },
            { id: 'u2', summary: 'At risk', createdAt: '2026-12-05T09:00:00.000Z', newState: 'AT_RISK', newScore: 0.4 },
          ]),
        },
      };
    }
    return { data: {} };
  });
  const result = await twg.fetchGoalUpdates(client, 'ari:cloud:platform:goal/g1');
  assert.ok(seen.includes('triage_goalUpdates'));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.updates.length, 2);
  assert.strictEqual(result.updates[0].id, 'u1');
  assert.strictEqual(result.updates[0].newScore, 0.8);
  assert.strictEqual(result.updates[1].newState, 'AT_RISK');
  assert.strictEqual(result.latest.id, 'u2');
  assert.strictEqual(result.latest.newScore, 0.4);
});

// 16. A failed goal-updates read invents no updates.
asyncTest('twg goal updates failure returns empty updates', async () => {
  const client = fakeTwgClient(() => ({
    errors: [{ message: 'Field atlassianGoalUpdates failed: scope not granted' }],
  }));
  const result = await twg.fetchGoalUpdates(client, 'ari:cloud:platform:goal/g1');
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.updates, []);
  assert.strictEqual(result.latest, null);
});

// 17. latestGoalUpdate picks the most recent dated update, else the first.
test('twg latestGoalUpdate picks the most recent dated update', () => {
  const a = { id: 'a', createdAt: '2026-12-05T09:00:00.000Z' };
  const b = { id: 'b', createdAt: '2026-12-01T09:00:00.000Z' };
  const c = { id: 'c', createdAt: null };
  assert.strictEqual(twg.latestGoalUpdate([b, a, c]).id, 'a');
  assert.strictEqual(twg.latestGoalUpdate([b, c]).id, 'b');
  assert.strictEqual(twg.latestGoalUpdate([c, b]).id, 'b');
  assert.strictEqual(twg.latestGoalUpdate([{ id: 'x' }, { id: 'y' }]).id, 'x');
  assert.strictEqual(twg.latestGoalUpdate([]), null);
});

// 18. Tier B: a Closed issue is never re-prioritised and gets no stale
//     signal, even with risk signals (Bug + crash keyword + no goal +
//     10 days quiet). The name fallback covers inline issues that
//     carry no statusCategory.
test('closed issue keeps its priority and gets no stale signal', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-21',
      summary: 'Login page crashes on old browsers',
      description: 'Crash on submit.',
      issueType: 'Bug',
      status: 'Closed',
      priority: 'Medium',
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(10),
      created: daysAgo(20),
    },
    {
      goals: [],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  // B01: a Done issue carries NO risk signals at all — bug and
  // urgency add neither score nor signals once work is complete.
  assert.strictEqual(result.score, 0);
  assert.strictEqual(result.signals.length, 0);
  assert.strictEqual(result.recommendedPriority, 'Medium');
  assert.strictEqual(result.priorityChanged, false);
  assert.ok(result.priorityReasons[0].includes('Done'));
  assert.strictEqual(result.assignee.action, 'keep');
  assert.strictEqual(result.nextSteps.length, 1);
  assert.ok(result.nextSteps[0].text.includes('already Done'));
});

// 19. Tier B: a Resolved issue with statusCategory "done" (the live
//     Jira path) is treated as Done the same way.
test('resolved issue with done category keeps its priority', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-22',
      summary: 'Login page crashes on old browsers',
      description: 'Crash on submit.',
      issueType: 'Bug',
      status: 'Resolved',
      statusCategory: 'done',
      priority: 'Medium',
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(10),
      created: daysAgo(20),
    },
    {
      goals: [],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.score, 0); // B01: Done carries no risk signals
  assert.strictEqual(result.signals.length, 0);
  assert.strictEqual(result.recommendedPriority, 'Medium');
  assert.strictEqual(result.priorityChanged, false);
});

// 20. Tier B: "metadata loss" must not trigger on "data loss".
test('metadata loss does not trigger the urgency signal', () => {
  const result = triageIssue(
    {
      key: 'TRIAGE-23',
      summary: 'Fix metadata loss in export',
      description: '',
      issueType: 'Task',
      status: 'In Progress',
      priority: 'Low',
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(1),
      created: daysAgo(2),
    },
    {
      goals: [{ id: 'goal-4' }],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
    },
    NOW
  );
  assert.strictEqual(result.score, 0);
  assert.ok(!result.signals.some((signal) => signal.id === 'urgency-keywords'));
});

// 21. Tier B: a real "data loss" (and "data losses") still triggers
//     the urgency signal.
test('real data loss still triggers the urgency signal', () => {
  const base = {
    issueType: 'Task',
    status: 'In Progress',
    priority: 'Low',
    assignee: { accountId: 'ben', displayName: 'Ben' },
    updated: daysAgo(1),
    created: daysAgo(2),
  };
  const context = {
    goals: [{ id: 'goal-5' }],
    comments: [],
    pullRequests: [],
    deployments: [],
    assigneeWorkload: { activeCount: 2 },
    teamWorkloads: TEAM,
  };
  const singular = triageIssue(
    { ...base, key: 'TRIAGE-24', summary: 'Production data loss after deploy', description: '' },
    context,
    NOW
  );
  assert.strictEqual(singular.score, 2);
  assert.ok(singular.signals.some((signal) => signal.id === 'urgency-keywords'));
  const plural = triageIssue(
    { ...base, key: 'TRIAGE-25', summary: 'Production data losses after deploy', description: '' },
    context,
    NOW
  );
  assert.strictEqual(plural.score, 2);
  assert.ok(plural.signals.some((signal) => signal.id === 'urgency-keywords'));
});

// 22. Custom Jira priority names preserve their real label and map onto
//     rank aliases so Blocker/Critical/P0 are never downgraded to High.
test('custom priority names preserve raw label and respect alias ranks', () => {
  for (const priority of ['Blocker', 'P0', 'Critical', 'Major', 'P1', 'Minor', 'Trivial', 'CustomTier']) {
    const result = triageIssue(
      {
        key: 'TRIAGE-26',
        summary: 'Review the onboarding copy',
        description: '',
        issueType: 'Task',
        status: 'To Do',
        priority,
        assignee: { accountId: 'ben', displayName: 'Ben' },
        updated: daysAgo(1),
        created: daysAgo(2),
      },
      {
        goals: [{ id: 'goal-6' }],
        comments: [],
        pullRequests: [],
        deployments: [],
        assigneeWorkload: { activeCount: 2 },
        teamWorkloads: TEAM,
      },
      NOW
    );
    assert.strictEqual(result.currentPriority, priority);
    assert.strictEqual(result.recommendedPriority, priority);
    assert.strictEqual(result.priorityChanged, false);
  }
  // Score 2 (floor High): Blocker/Critical/P0 (rank 4) must NOT downgrade
  // to High, whereas Minor (rank 1) and CustomTier (fallback rank 2) escalate.
  const scoreTwoIssue = (priority) => triageIssue(
    {
      key: 'TRIAGE-26B',
      summary: 'Review the onboarding copy',
      description: '',
      issueType: 'Task',
      status: 'To Do',
      priority,
      assignee: { accountId: 'ben', displayName: 'Ben' },
      updated: daysAgo(10),
      created: daysAgo(20),
    },
    { goals: [], comments: [], pullRequests: [], deployments: [], assigneeWorkload: { activeCount: 2 }, teamWorkloads: TEAM },
    NOW
  );
  for (const top of ['Blocker', 'P0', 'Critical']) {
    const res = scoreTwoIssue(top);
    assert.strictEqual(res.recommendedPriority, top);
    assert.strictEqual(res.priorityChanged, false);
  }
  const minorRes = scoreTwoIssue('Minor');
  assert.strictEqual(minorRes.currentPriority, 'Minor');
  assert.strictEqual(minorRes.recommendedPriority, 'High');
  assert.strictEqual(minorRes.priorityChanged, true);
});

// 23. Tier B: adfToText flattens ADF to plain text, null-safe.
test('adfToText flattens ADF and handles nulls', () => {
  assert.strictEqual(adfToText(null), '');
  assert.strictEqual(adfToText(undefined), '');
  assert.strictEqual(adfToText('plain string'), 'plain string');
  assert.strictEqual(
    adfToText({
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Hello' }, { type: 'text', text: 'world' }],
        },
      ],
    }),
    'Hello world'
  );
  assert.strictEqual(
    adfToText([{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }]),
    'one two'
  );
  assert.strictEqual(adfToText({ type: 'paragraph' }), '');
  assert.strictEqual(adfToText({ type: 'text' }), '');
  assert.strictEqual(adfToText({}), '');
});

// 24. Tier B: the team lookup is skipped when the assignee is within
//     the limit — no team queries run and teamWorkloads stays empty,
//     while the triage still recommends keeping the assignee.
asyncTest('twg team lookup skipped when assignee within limit', async () => {
  const seen = [];
  const client = fakeTwgClient((op, vars) => {
    seen.push(op);
    switch (op) {
      case 'triage_echo':
        return { data: { echo: 'Hello World!' } };
      case 'triage_workItemGoals':
        return { data: { jiraWorkItemGoals: connection([{ id: 'g-1', name: 'Ship v2' }]) } };
      case 'triage_workItemComments':
        return { data: { jiraWorkItemComments: connection([]) } };
      case 'triage_linkedPullRequests':
        return { data: { jiraWorkItemLinkedExternalPullRequests: connection([]) } };
      case 'triage_linkedDeployments':
        return { data: { jiraWorkItemLinkedExternalDeployments: connection([]) } };
      case 'triage_assignedWork':
        return {
          data: {
            atlassianUserAssignedJiraWorkItems: connection([
              { id: 'i-1', key: 'KAN-2', status: { name: 'In Progress' } },
              { id: 'i-2', key: 'KAN-3', status: { name: 'To Do' } },
            ]),
          },
        };
      default:
        return { data: {} };
    }
  });
  const issue = {
    id: '10000',
    key: 'KAN-21',
    summary: 'Add a help link to the settings page',
    description: '',
    issueType: 'Task',
    status: 'To Do',
    priority: 'Medium',
    assignee: { accountId: 'u-assignee', displayName: 'Assignee' },
    updated: daysAgo(1),
    created: daysAgo(2),
  };
  const context = await twg.fetchTriageContext(client, issue, 'cloud-1');
  assert.strictEqual(context.assigneeWorkload.activeCount, 2);
  assert.deepStrictEqual(context.teamWorkloads, []);
  assert.ok(!seen.includes('triage_userTeams'));
  assert.ok(!seen.includes('triage_teamMembers'));
  const result = triageIssue(issue, context, NOW);
  assert.strictEqual(result.assignee.action, 'keep');
});

// 25. Tier B: the team lookup still runs when the assignee is
//     overloaded, and the reassign suggestion appears (regression
//     for the short-circuit above).
asyncTest('twg team lookup runs when assignee overloaded', async () => {
  const seen = [];
  const client = fakeTwgClient((op, vars) => {
    seen.push(op);
    switch (op) {
      case 'triage_echo':
        return { data: { echo: 'Hello World!' } };
      case 'triage_workItemGoals':
        return { data: { jiraWorkItemGoals: connection([{ id: 'g-1', name: 'Ship v2' }]) } };
      case 'triage_workItemComments':
        return { data: { jiraWorkItemComments: connection([]) } };
      case 'triage_linkedPullRequests':
        return { data: { jiraWorkItemLinkedExternalPullRequests: connection([]) } };
      case 'triage_linkedDeployments':
        return { data: { jiraWorkItemLinkedExternalDeployments: connection([]) } };
      case 'triage_assignedWork': {
        if (vars.userId === 'ari:cloud:identity::user/u-assignee') {
          return {
            data: {
              atlassianUserAssignedJiraWorkItems: connection([
                { id: 'i-1', key: 'KAN-2', status: { name: 'In Progress' } },
                { id: 'i-2', key: 'KAN-3', status: { name: 'To Do' } },
                { id: 'i-3', key: 'KAN-4', status: { name: 'In Progress' } },
                { id: 'i-4', key: 'KAN-5', status: { name: 'To Do' } },
                { id: 'i-5', key: 'KAN-6', status: { name: 'In Progress' } },
                { id: 'i-6', key: 'KAN-7', status: { name: 'To Do' } },
                { id: 'i-7', key: 'KAN-8', status: { name: 'In Progress' } },
              ]),
            },
          };
        }
        if (vars.userId === 'ari:cloud:identity::user/u1') {
          return {
            data: {
              atlassianUserAssignedJiraWorkItems: connection([
                { id: 'i-9', key: 'KAN-9', status: { name: 'To Do' } },
              ]),
            },
          };
        }
        if (vars.userId === 'ari:cloud:identity::user/u2') {
          return {
            data: {
              atlassianUserAssignedJiraWorkItems: connection([
                { id: 'i-10', key: 'KAN-10', status: { name: 'To Do' } },
                { id: 'i-11', key: 'KAN-11', status: { name: 'In Progress' } },
                { id: 'i-12', key: 'KAN-12', status: { name: 'To Do' } },
              ]),
            },
          };
        }
        return { data: { atlassianUserAssignedJiraWorkItems: connection([]) } };
      }
      case 'triage_userTeams':
        return { data: { atlassianUserInTeams: connection([{ id: 'ari:cloud:identity::team/t-1', displayName: 'Squad' }]) } };
      case 'triage_teamMembers':
        return {
          data: {
            atlassianTeamMembers: connection([
              { id: 'ari:cloud:identity::user/u1', accountId: 'u1', name: 'Uma' },
              { id: 'ari:cloud:identity::user/u2', accountId: 'u2', name: 'Vic' },
            ]),
          },
        };
      default:
        return { data: {} };
    }
  });
  const issue = {
    id: '10000',
    key: 'KAN-22',
    summary: 'Review the onboarding copy',
    description: '',
    issueType: 'Task',
    status: 'To Do',
    priority: 'Medium',
    assignee: { accountId: 'u-assignee', displayName: 'Assignee' },
    updated: daysAgo(1),
    created: daysAgo(2),
  };
  const context = await twg.fetchTriageContext(client, issue, 'cloud-1');
  assert.strictEqual(context.assigneeWorkload.activeCount, 7);
  assert.ok(seen.includes('triage_userTeams'));
  assert.ok(seen.includes('triage_teamMembers'));
  assert.deepStrictEqual(context.teamWorkloads, [
    { accountId: 'u1', displayName: 'Uma', activeCount: 1 },
    { accountId: 'u2', displayName: 'Vic', activeCount: 3 },
  ]);
  const result = triageIssue(issue, context, NOW);
  assert.strictEqual(result.assignee.action, 'reassign');
  assert.strictEqual(result.assignee.accountId, 'u1');
});

// 26. Inflected urgency keywords ("crashes", "outages", "breaches",
//     "blocker") and split-node ADF "data" + " loss" match cleanly.
test('inflected urgency keywords and split ADF data loss trigger urgency', () => {
  const ctx = { goals: [{ id: 'g-1' }], comments: [], pullRequests: [], deployments: [], assigneeWorkload: { activeCount: 1 }, teamWorkloads: [] };
  for (const summary of [
    'Checkout crashes on submit',
    'Regional outages reported',
    'Token breaches detected',
    'Release blocker in auth flow',
    adfToText({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Silent data' }, { type: 'text', text: ' loss on save' }] }] }),
  ]) {
    const res = triageIssue(
      { key: 'TRIAGE-27', summary, description: '', issueType: 'Task', status: 'In Progress', priority: 'Low', assignee: { accountId: 'ben', displayName: 'Ben' }, updated: daysAgo(1), created: daysAgo(2) },
      ctx,
      NOW
    );
    assert.ok(res.signals.some((s) => s.id === 'urgency-keywords'), `expected match for: ${summary}`);
  }
  const clean = triageIssue(
    { key: 'TRIAGE-27B', summary: 'Add a text block to dropdown markdown', description: '', issueType: 'Task', status: 'In Progress', priority: 'Low', assignee: { accountId: 'ben', displayName: 'Ben' }, updated: daysAgo(1), created: daysAgo(2) },
    ctx,
    NOW
  );
  assert.ok(!clean.signals.some((s) => s.id === 'urgency-keywords'));
});

// 27. Closed unassigned or overloaded issues do not emit assign/reassign
//     recommendations or awaiting-deploy/overloaded signals.
test('closed unassigned or overloaded issue suppresses active follow-ups', () => {
  const unassignedDone = triageIssue(
    { key: 'TRIAGE-28A', summary: 'Ship docs', description: '', issueType: 'Task', status: 'Closed', statusCategory: 'done', priority: 'Medium', assignee: null, updated: daysAgo(15), created: daysAgo(20) },
    { goals: [], comments: [], pullRequests: [{ state: 'OPEN' }], deployments: [], assigneeWorkload: null, teamWorkloads: TEAM },
    NOW
  );
  assert.strictEqual(unassignedDone.assignee.action, 'keep');
  assert.strictEqual(unassignedDone.signals.length, 0);
  assert.strictEqual(unassignedDone.nextSteps.length, 1);
  assert.ok(unassignedDone.nextSteps[0].text.includes('already Done'));
});

// 28. normaliseIssueId extracts keys/IDs from ARIs and Jira URLs.
test('normaliseIssueId handles keys, numeric IDs, ARIs and Jira URLs', () => {
  assert.strictEqual(normaliseIssueId('KAN-1'), 'KAN-1');
  assert.strictEqual(normaliseIssueId('  10000  '), '10000');
  assert.strictEqual(normaliseIssueId(10042), '10042');
  assert.strictEqual(normaliseIssueId('ari:cloud:jira:cloud-123:issue/10099'), '10099');
  assert.strictEqual(normaliseIssueId('https://demo.atlassian.net/browse/clsd-2?focusedCommentId=1'), 'CLSD-2');
  assert.strictEqual(normaliseIssueId('https://demo.atlassian.net/jira/software/projects/KAN/boards/1?selectedIssue=kan-7'), 'KAN-7');
  assert.strictEqual(normaliseIssueId('   '), null);
  assert.strictEqual(normaliseIssueId(null), null);
});

// 29. A pull request with null status is not invented as open.
test('null pull request status does not trigger awaiting-deploy', () => {
  const res = triageIssue(
    { key: 'TRIAGE-29', summary: 'Refactor helper', description: '', issueType: 'Task', status: 'In Progress', priority: 'Medium', assignee: { accountId: 'ben', displayName: 'Ben' }, updated: daysAgo(1), created: daysAgo(2) },
    { goals: [{ id: 'g-1' }], comments: [], pullRequests: [{ id: 'pr-null', state: null }], deployments: [], assigneeWorkload: { activeCount: 1 }, teamWorkloads: [] },
    NOW
  );
  assert.ok(!res.signals.some((s) => s.id === 'awaiting-deploy'));
});

// 30. Overlapping teams deduplicate teammates and skip re-querying the assignee.
asyncTest('twg team fan-out deduplicates overlapping teams and excludes assignee', async () => {
  const assignedCalls = [];
  const client = fakeTwgClient((op, vars) => {
    switch (op) {
      case 'triage_echo':
        return { data: { echo: 'Hello World!' } };
      case 'triage_workItemGoals':
        return { data: { jiraWorkItemGoals: connection([{ id: 'g-1', name: 'Ship v2' }]) } };
      case 'triage_workItemComments':
        return { data: { jiraWorkItemComments: connection([]) } };
      case 'triage_linkedPullRequests':
        return { data: { jiraWorkItemLinkedExternalPullRequests: connection([]) } };
      case 'triage_linkedDeployments':
        return { data: { jiraWorkItemLinkedExternalDeployments: connection([]) } };
      case 'triage_assignedWork':
        assignedCalls.push(vars.userId);
        if (vars.userId === 'ari:cloud:identity::user/u-assignee') {
          return { data: { atlassianUserAssignedJiraWorkItems: connection(
            ['1', '2', '3', '4', '5', '6'].map((n) => ({ id: `i-${n}`, key: `KAN-${n}`, status: { name: 'To Do' } }))
          ) } };
        }
        return { data: { atlassianUserAssignedJiraWorkItems: connection([{ id: 'i-9', key: 'KAN-9', status: { name: 'To Do' } }]) } };
      case 'triage_userTeams':
        return { data: { atlassianUserInTeams: connection([
          { id: 'ari:cloud:identity::team/t-1', displayName: 'Squad A' },
          { id: 'ari:cloud:identity::team/t-2', displayName: 'Squad B' },
        ]) } };
      case 'triage_teamMembers':
        return { data: { atlassianTeamMembers: connection([
          { id: 'ari:cloud:identity::user/u-assignee', accountId: 'u-assignee', name: 'Assignee' },
          { id: 'ari:cloud:identity::user/u1', accountId: 'u1', name: 'Uma' },
        ]) } };
      default:
        return { data: {} };
    }
  });
  const issue = {
    id: '10000',
    key: 'KAN-30',
    summary: 'Check fan-out dedup',
    description: '',
    issueType: 'Task',
    status: 'To Do',
    priority: 'Medium',
    assignee: { accountId: 'u-assignee', displayName: 'Assignee' },
    updated: daysAgo(1),
    created: daysAgo(2),
  };
  const context = await twg.fetchTriageContext(client, issue, 'cloud-1');
  assert.deepStrictEqual(assignedCalls, [
    'ari:cloud:identity::user/u-assignee',
    'ari:cloud:identity::user/u1',
  ]);
  assert.deepStrictEqual(context.teamWorkloads, [{ accountId: 'u1', displayName: 'Uma', activeCount: 1 }]);
});

// ---- B01 tri-state regression tests (12 Dec 2026, Astra spec) ----

const B01_ISSUE = {
  key: 'KAN-77',
  summary: 'Review the onboarding copy',
  description: '',
  issueType: 'Task',
  status: 'To Do',
  priority: 'Low',
  assignee: { accountId: 'ben', displayName: 'Ben' },
  updated: daysAgo(1),
  created: daysAgo(2),
};

// B01-1. A skipped Graph read (no client/cloudId/issue id) applies
// no penalty: missing Graph context must not raise Low -> Medium.
asyncTest('B01 skipped graph read applies no penalty', async () => {
  const context = await twg.fetchTriageContext(null, { id: '10000' }, 'cloud-1');
  assert.strictEqual(context.states.goals, 'unknown');
  const result = triageIssue(B01_ISSUE, context, NOW);
  assert.strictEqual(result.score, 0);
  assert.strictEqual(result.recommendedPriority, 'Low');
  assert.ok(!result.signals.some((signal) => signal.id === 'no-goal-link'));
});

// B01-2. Live ok-but-empty goals + open PR + empty deployments:
// neither no-goal nor awaiting-deploy may fire (unverified empty).
test('B01 live empty graph results apply no penalty', () => {
  const result = triageIssue(
    B01_ISSUE,
    {
      live: true,
      goals: [],
      comments: [],
      pullRequests: [{ id: 'pr-1', state: 'OPEN' }],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
      sources: { goals: 'ok', comments: 'ok', pullRequests: 'ok', deployments: 'ok', workload: 'ok' },
      states: { goals: 'unknown', comments: 'unknown', pullRequests: 'present', deployments: 'unknown', workload: 'present' },
    },
    NOW
  );
  assert.strictEqual(result.score, 0);
  assert.strictEqual(result.recommendedPriority, 'Low');
  assert.ok(!result.signals.some((signal) => signal.id === 'no-goal-link'));
  assert.ok(!result.signals.some((signal) => signal.id === 'awaiting-deploy'));
  assert.ok(result.uncertainties.length >= 2);
});

// B01-3. Confirmed absence still penalises: with explicit
// confirmed_absent states both graph signals fire as before.
test('B01 confirmed absent still applies graph penalties', () => {
  const result = triageIssue(
    B01_ISSUE,
    {
      live: true,
      goals: [],
      comments: [],
      pullRequests: [{ id: 'pr-1', state: 'OPEN' }],
      deployments: [],
      assigneeWorkload: { activeCount: 2 },
      teamWorkloads: TEAM,
      states: { goals: 'confirmed_absent', comments: 'confirmed_absent', pullRequests: 'present', deployments: 'confirmed_absent', workload: 'present' },
    },
    NOW
  );
  assert.strictEqual(result.score, 2);
  assert.strictEqual(result.recommendedPriority, 'High');
  assert.ok(result.signals.some((signal) => signal.id === 'no-goal-link'));
  assert.ok(result.signals.some((signal) => signal.id === 'awaiting-deploy'));
});

// B01-4. A malformed connection (field missing) is an error with
// state unknown, never an empty result.
asyncTest('B01 malformed graph connection is an error, not empty', async () => {
  const client = fakeTwgClient((op) => {
    if (op === 'triage_echo') return { data: { echo: 'Hello World!' } };
    if (op === 'triage_workItemGoals') return { data: {} }; // field missing
    const field = {
      triage_workItemComments: 'jiraWorkItemComments',
      triage_linkedPullRequests: 'jiraWorkItemLinkedExternalPullRequests',
      triage_linkedDeployments: 'jiraWorkItemLinkedExternalDeployments',
    }[op];
    return { data: { [field]: connection([]) } };
  });
  const context = await twg.fetchTriageContext(client, { id: '10000', key: 'KAN-77' }, 'cloud-1');
  assert.strictEqual(context.sources.goals, 'error');
  assert.strictEqual(context.states.goals, 'unknown');
  const result = triageIssue(B01_ISSUE, context, NOW);
  assert.ok(!result.signals.some((signal) => signal.id === 'no-goal-link'));
});

// B01-5. Unknown workloads are never recommended: unassigned with
// only-unknown teammates asks the lead; an overloaded assignee with
// unknown/heavier teammates gets no reassign suggestion.
test('B01 unknown or heavier workloads are never recommended', () => {
  const unknownTeam = [
    { accountId: 'u1', displayName: 'Uma', activeCount: null },
    { accountId: 'u2', displayName: 'Vic', activeCount: null },
  ];
  const unassigned = triageIssue(
    { ...B01_ISSUE, assignee: null },
    { goals: [{ id: 'g-1' }], comments: [], pullRequests: [], deployments: [], assigneeWorkload: null, teamWorkloads: unknownTeam },
    NOW
  );
  assert.strictEqual(unassigned.assignee.action, 'ask-lead');

  const overloaded = triageIssue(
    { ...B01_ISSUE, assignee: { accountId: 'anna', displayName: 'Anna' } },
    {
      goals: [{ id: 'g-1' }],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 7 },
      teamWorkloads: [
        { accountId: 'u1', displayName: 'Uma', activeCount: null },
        { accountId: 'u2', displayName: 'Vic', activeCount: 9 },
        { accountId: 'u3', displayName: 'Wes', activeCount: 7 },
      ],
    },
    NOW
  );
  assert.strictEqual(overloaded.assignee.action, 'keep');

  const lighter = triageIssue(
    { ...B01_ISSUE, assignee: { accountId: 'anna', displayName: 'Anna' } },
    {
      goals: [{ id: 'g-1' }],
      comments: [],
      pullRequests: [],
      deployments: [],
      assigneeWorkload: { activeCount: 7 },
      teamWorkloads: [
        { accountId: 'u1', displayName: 'Uma', activeCount: null },
        { accountId: 'u2', displayName: 'Vic', activeCount: 3 },
      ],
    },
    NOW
  );
  assert.strictEqual(lighter.assignee.action, 'reassign');
  assert.strictEqual(lighter.assignee.accountId, 'u2');
});

// B01-6. Workload evidence: an empty live connection is unverified
// (null), while rows that are all Done verify a real zero.
asyncTest('B01 empty workload is null, all-done rows verify zero', async () => {
  const emptyClient = fakeTwgClient(() => ({
    data: { atlassianUserAssignedJiraWorkItems: connection([]) },
  }));
  const empty = await twg.fetchAssigneeWorkload(emptyClient, 'ari:cloud:identity::user/u1');
  assert.strictEqual(empty.ok, false);
  assert.strictEqual(empty.state, 'unknown');
  assert.strictEqual(empty.activeCount, null);

  const doneClient = fakeTwgClient(() => ({
    data: {
      atlassianUserAssignedJiraWorkItems: connection([
        { id: 'w1', key: 'KAN-1', status: { name: 'Done' } },
        { id: 'w2', key: 'KAN-2', status: { name: 'Resolved' } },
      ]),
    },
  }));
  const done = await twg.fetchAssigneeWorkload(doneClient, 'ari:cloud:identity::user/u1');
  assert.strictEqual(done.ok, true);
  assert.strictEqual(done.state, 'present');
  assert.strictEqual(done.activeCount, 0);
});

// B01-7. An escalation never says "No action needed": a bug with
// urgency keywords escalates Low -> Highest with a raise step, and
// active signals at an already-covering priority get a review step.
test('B01 escalation carries an action step', () => {
  const escalated = triageIssue(
    {
      ...B01_ISSUE,
      summary: 'Checkout crashes on submit',
      description: 'Crash blocks release.',
      issueType: 'Bug',
    },
    { goals: [{ id: 'g-1' }], comments: [], pullRequests: [], deployments: [], assigneeWorkload: { activeCount: 2 }, teamWorkloads: TEAM },
    NOW
  );
  assert.strictEqual(escalated.recommendedPriority, 'Highest');
  assert.strictEqual(escalated.priorityChanged, true);
  assert.ok(escalated.nextSteps.some((step) => step.text.includes('Raise the priority')));
  assert.ok(!escalated.nextSteps.some((step) => step.text.includes('No action needed')));

  const covered = triageIssue(
    { ...B01_ISSUE, priority: 'High', updated: daysAgo(10), created: daysAgo(30) },
    { goals: [{ id: 'g-1' }], comments: [], pullRequests: [], deployments: [], assigneeWorkload: { activeCount: 2 }, teamWorkloads: TEAM },
    NOW
  );
  assert.strictEqual(covered.priorityChanged, false);
  assert.ok(covered.signals.some((signal) => signal.id === 'stale'));
  assert.ok(!covered.nextSteps.some((step) => step.text.includes('No action needed')));
});

// P1-1. Missing status must not report zero active: one status-less
// item makes the whole count unverified (null), never a number.
asyncTest('P1 missing status makes workload unverified, not zero', async () => {
  const client = fakeTwgClient(() => ({
    data: {
      atlassianUserAssignedJiraWorkItems: connection([
        { id: 'w1', key: 'KAN-1' },
      ]),
    },
  }));
  const result = await twg.fetchAssigneeWorkload(client, 'ari:cloud:identity::user/u1');
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.state, 'unknown');
  assert.strictEqual(result.activeCount, null);
  assert.strictEqual(result.error, 'UNVERIFIED_MISSING_STATUS');
});

// P1-2. Pagination: 25 Done items on page 1 must not hide active
// items on page 2; the cursor is followed.
asyncTest('P1 workload paginates beyond the first 25 items', async () => {
  const page1 = Array.from({ length: 25 }, (_, i) => (
    { id: `d${i}`, key: `KAN-${i}`, status: { name: 'Done' } }
  ));
  const client = fakeTwgClient((op, vars) => {
    if (!vars.after) {
      return { data: { atlassianUserAssignedJiraWorkItems: {
        edges: page1.map((node) => ({ node })),
        pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
      } } };
    }
    assert.strictEqual(vars.after, 'cursor-1');
    return { data: { atlassianUserAssignedJiraWorkItems: connection([
      { id: 'a1', key: 'KAN-100', status: { name: 'To Do' } },
      { id: 'a2', key: 'KAN-101', status: { name: 'In Progress' } },
    ]) } };
  });
  const result = await twg.fetchAssigneeWorkload(client, 'ari:cloud:identity::user/u1');
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.activeCount, 2);
});

// P1-3. Custom status handling: the status category decides, so a
// custom "Released" in the done category is not load, and a custom
// active name in the indeterminate category is.
asyncTest('P1 custom status uses status category', async () => {
  const client = fakeTwgClient(() => ({
    data: {
      atlassianUserAssignedJiraWorkItems: connection([
        { id: 'w1', key: 'KAN-1', status: { name: 'Released', statusCategory: { key: 'done' } } },
        { id: 'w2', key: 'KAN-2', status: { name: 'Released' } },
        { id: 'w3', key: 'KAN-3', status: { name: 'In Review', statusCategory: { key: 'indeterminate' } } },
        { id: 'w4', key: 'KAN-4', status: { name: 'Backlog', statusCategory: { key: 'new' } } },
      ]),
    },
  }));
  const result = await twg.fetchAssigneeWorkload(client, 'ari:cloud:identity::user/u1');
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.activeCount, 2);
  assert.deepStrictEqual(result.items.map((item) => item.key), ['KAN-3', 'KAN-4']);
});

// P1-4. Never suggest a teammate who is also over the limit:
// owner 7, only teammate 6 -> keep, no reassign. Unassigned with
// only over-limit teammates -> ask-lead.
test('P1 over-limit teammate is never suggested', () => {
  const overloaded = triageIssue(
    { ...B01_ISSUE, assignee: { accountId: 'anna', displayName: 'Anna' } },
    {
      goals: [{ id: 'g-1' }], comments: [], pullRequests: [], deployments: [],
      assigneeWorkload: { activeCount: 7 },
      teamWorkloads: [{ accountId: 'u1', displayName: 'Uma', activeCount: 6 }],
    },
    NOW
  );
  assert.strictEqual(overloaded.assignee.action, 'keep');

  const unassigned = triageIssue(
    { ...B01_ISSUE, assignee: null },
    {
      goals: [{ id: 'g-1' }], comments: [], pullRequests: [], deployments: [],
      assigneeWorkload: null,
      teamWorkloads: [{ accountId: 'u1', displayName: 'Uma', activeCount: 6 }],
    },
    NOW
  );
  assert.strictEqual(unassigned.assignee.action, 'ask-lead');
});

// P1-5. Unassigned handling live path: team lookup anchors on the
// reporter, so a verified within-limit teammate is suggested.
asyncTest('P1 unassigned issue suggests reporter teammate within limit', async () => {
  const client = fakeTwgClient((op, vars) => {
    switch (op) {
      case 'triage_echo':
        return { data: { echo: 'Hello World!' } };
      case 'triage_userTeams':
        return { data: { atlassianUserInTeams: connection([{ id: 'ari:cloud:identity::team/t-1', displayName: 'Squad' }]) } };
      case 'triage_teamMembers':
        return { data: { atlassianTeamMembers: connection([
          { id: 'ari:cloud:identity::user/u1', accountId: 'u1', name: 'Uma' },
          { id: 'ari:cloud:identity::user/u2', accountId: 'u2', name: 'Vic' },
        ]) } };
      case 'triage_assignedWork': {
        const count = vars.userId.endsWith('/u1') ? 2 : 6;
        return { data: { atlassianUserAssignedJiraWorkItems: connection(
          Array.from({ length: count }, (_, i) => (
            { id: `i-${i}`, key: `KAN-${i}`, status: { name: 'To Do' } }
          ))
        ) } };
      }
      default: {
        const field = {
          triage_workItemGoals: 'jiraWorkItemGoals',
          triage_workItemComments: 'jiraWorkItemComments',
          triage_linkedPullRequests: 'jiraWorkItemLinkedExternalPullRequests',
          triage_linkedDeployments: 'jiraWorkItemLinkedExternalDeployments',
        }[op];
        return { data: { [field]: connection([]) } };
      }
    }
  });
  const issue = {
    id: '10000', key: 'KAN-1', summary: 'Unassigned work', description: '',
    issueType: 'Task', status: 'To Do', priority: 'Medium',
    assignee: null,
    reporter: { accountId: 'u-reporter', displayName: 'Rae' },
    updated: daysAgo(1), created: daysAgo(2),
  };
  const context = await twg.fetchTriageContext(client, issue, 'cloud-1');
  assert.deepStrictEqual(context.teamWorkloads, [
    { accountId: 'u1', displayName: 'Uma', activeCount: 2 },
    { accountId: 'u2', displayName: 'Vic', activeCount: 6 },
  ]);
  const result = triageIssue(issue, context, NOW);
  assert.strictEqual(result.assignee.action, 'assign');
  assert.strictEqual(result.assignee.accountId, 'u1');
});


(async () => {
  await Promise.all(pendingAsync);
  if (process.exitCode) {
    console.error('Some tests failed.');
  } else {
    console.log('All tests passed.');
  }
})();
