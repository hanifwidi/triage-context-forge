/**
 * Local tests for the deterministic triage rules (src/triage.js) and the
 * Teamwork Graph query builders (src/twg.js). Plain Node, no Forge
 * runtime and no auth needed. Run with: npm test
 *
 * The tests freeze "now" so the stale signal is stable whenever the
 * suite runs.
 */

const assert = require('assert');
const { triageIssue } = require('../src/triage');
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

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.error(`FAIL - ${name}: ${error.message}`);
    process.exitCode = 1;
  }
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

// 8. Teamwork Graph query builders use the exact curated field names.
test('twg query builders use curated fields and cap first at 25', () => {
  assert.ok(twg.buildEchoQuery().includes('echo(myString: "Hello World!")'));
  const goals = twg.buildWorkItemGoalsQuery('ari:cloud:jira::issue/123');
  assert.ok(goals.includes('jiraWorkItemGoals'));
  assert.ok(goals.includes('first: 25'));
  assert.ok(twg.buildWorkItemCommentsQuery('x').includes('jiraWorkItemComments'));
  assert.ok(twg.buildWorkItemCommentsQuery('x').includes('P30D'));
  assert.ok(twg.buildLinkedPullRequestsQuery('x').includes('jiraWorkItemLinkedExternalPullRequests'));
  assert.ok(twg.buildLinkedDeploymentsQuery('x').includes('jiraWorkItemLinkedExternalDeployments'));
  assert.ok(twg.buildUserAssignedWorkItemsQuery('u').includes('atlassianUserAssignedJiraWorkItems'));
  assert.ok(twg.buildGoalUpdatesQuery('g').includes('atlassianGoalUpdates'));
  assert.strictEqual(
    twg.userAriFromAccountId('abc123'),
    'ari:cloud:identity::user/abc123'
  );
});

// 9. Teamwork Graph fetch is stubbed in phase 1 (no network, no auth).
asyncTest('twg fetch returns a stub context while TWG_LIVE is false', async () => {
  assert.strictEqual(twg.TWG_LIVE, false);
  const context = await twg.fetchTriageContext(null, { id: '123' });
  assert.strictEqual(context.live, false);
  assert.deepStrictEqual(context.goals, []);
  assert.deepStrictEqual(context.comments, []);
  assert.strictEqual(context.assigneeWorkload, null);
  assert.ok(context.note.includes('not wired yet'));
});

(async () => {
  // asyncTest calls above already ran; give them a tick to finish.
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (process.exitCode) {
    console.error('Some tests failed.');
  } else {
    console.log('All tests passed.');
  }
})();
