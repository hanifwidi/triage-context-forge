/**
 * Sample issue and sample Teamwork Graph context.
 *
 * Purpose: let the panel and the local tests exercise the full triage
 * path before the live Jira and Teamwork Graph reads are wired (phase 2).
 * The panel offers a clearly labelled "Preview with sample issue" button
 * only while the live read reports that it is not wired yet.
 *
 * This data is fictional and is NEVER presented as real Jira data. The
 * panel labels it "Sample data" whenever it is shown.
 *
 * TODO(PHASE 2): remove the sample preview from the panel once the live
 * Jira read works, and delete this file if nothing else uses it. The
 * local triage tests use their own inline fixtures, so they do not
 * depend on this file.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.now();

const SAMPLE_ISSUE = {
  key: 'TRIAGE-42',
  summary: 'Checkout crashes when payment is submitted',
  description:
    'Users report the checkout page crashes on submit. This is blocking the release.',
  issueType: 'Bug',
  status: 'In Progress',
  priority: 'Medium',
  assignee: { accountId: 'sample-anna', displayName: 'Anna' },
  updated: new Date(now - 12 * DAY_MS).toISOString(),
  created: new Date(now - 20 * DAY_MS).toISOString(),
};

const SAMPLE_CONTEXT = {
  live: false,
  goals: [],
  comments: [
    {
      id: 'sample-comment-1',
      created: new Date(now - 12 * DAY_MS).toISOString(),
    },
  ],
  pullRequests: [{ id: 'sample-pr-1', state: 'OPEN' }],
  deployments: [],
  assigneeWorkload: { activeCount: 7 },
  teamWorkloads: [
    { accountId: 'sample-anna', displayName: 'Anna', activeCount: 7 },
    { accountId: 'sample-ben', displayName: 'Ben', activeCount: 2 },
    { accountId: 'sample-cara', displayName: 'Cara', activeCount: 4 },
  ],
  note: 'Sample data for preview only. It is not real Jira data.',
};

module.exports = {
  SAMPLE_ISSUE,
  SAMPLE_CONTEXT,
};
