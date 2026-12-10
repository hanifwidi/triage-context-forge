/**
 * Deterministic triage rules for Triage Context.
 *
 * This module is the single source of truth for triage recommendations.
 * The Jira issue panel, the Rovo agent actions and the MCP tools all call
 * this same function, so the panel and the agent can never disagree.
 *
 * The rules are deterministic and explainable on purpose: the Rovo agent
 * (an LLM) only phrases the result, it never decides the recommendation.
 * No Forge LLM API is used anywhere in this app.
 *
 * Priority model
 * --------------
 * Every signal adds a weight to a risk score. The score maps to a priority
 * floor, and the recommendation is the HIGHER of the current priority and
 * that floor. Triage only ever raises a priority, it never silently
 * lowers one. A Done issue is never re-prioritised.
 *
 *   score 0        -> Low
 *   score 1        -> Medium
 *   score 2        -> High
 *   score 3 or more -> Highest
 *
 * Signals (weights)
 * -----------------
 *   no-goal-link      +1  No goal is linked to the issue, so the work may
 *                         lack direction.
 *   stale             +1  No activity for more than 7 days and the issue
 *                         is not Done.
 *   awaiting-deploy   +1  Open pull requests exist but no deployment is
 *                         linked, so the change may be waiting to ship.
 *   bug               +1  The issue type is Bug.
 *   urgency-keywords  +2  The summary or description contains an urgency
 *                         keyword: crash, outage, down, data loss,
 *                         security, breach, blocking, urgent.
 *   overloaded        +0  The assignee has more than 5 active work items.
 *                         This does not change priority; it changes the
 *                         assignee recommendation instead.
 *
 * Deliberately NOT evaluated here: "decision conflict" (a comment decision
 * that contradicts the current status). Detecting a contradiction needs
 * language understanding, so that check belongs to the Rovo agent in
 * phase 2, not to these deterministic rules. It is never faked.
 */

const PRIORITY_RANKS = {
  Lowest: 0,
  Low: 1,
  Medium: 2,
  High: 3,
  Highest: 4,
};

const CANONICAL_PRIORITIES = {
  lowest: 'Lowest',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  highest: 'Highest',
};

// Common custom Jira priority names mapped onto the 0..4 rank scale so
// custom schemes preserve their real label and never get downgraded
// (e.g. Blocker -> High) or misreported as "(currently Medium)".
const PRIORITY_ALIASES = {
  trivial: 0,
  p4: 0,
  minor: 1,
  p3: 1,
  normal: 2,
  p2: 2,
  major: 3,
  p1: 3,
  blocker: 4,
  critical: 4,
  p0: 4,
};

const STALE_AFTER_DAYS = 7;
const OVERLOAD_THRESHOLD = 5;

// Word-boundary match so "download" does not trigger on "down" and
// "metadata loss" does not trigger on "data loss", while common
// inflections ("crashes", "outages", "breaches", "blocker") and
// split-node ADF whitespace ("data  loss") still match.
const URGENCY_PATTERN =
  /\b(crash(es|ed|ing)?|outages?|down|security|breach(es|ed)?|block(ing|er|ers|ed)|urgent|data\s+loss(es)?)\b/i;

function resolvePriority(priority) {
  const raw = typeof priority === 'string' ? priority.trim() : '';
  if (!raw) return { name: 'Medium', rank: PRIORITY_RANKS.Medium };
  const key = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CANONICAL_PRIORITIES, key)) {
    const canonical = CANONICAL_PRIORITIES[key];
    return { name: canonical, rank: PRIORITY_RANKS[canonical] };
  }
  if (Object.prototype.hasOwnProperty.call(PRIORITY_ALIASES, key)) {
    return { name: raw, rank: PRIORITY_ALIASES[key] };
  }
  return { name: raw, rank: PRIORITY_RANKS.Medium };
}

function daysSince(dateString, nowMs) {
  if (!dateString) return null;
  const ms = Date.parse(dateString);
  if (Number.isNaN(ms)) return null;
  return (nowMs - ms) / (1000 * 60 * 60 * 24);
}

function leastLoadedMember(teamWorkloads, excludeAccountId) {
  const candidates = (teamWorkloads || []).filter(
    (member) => member && member.accountId && member.accountId !== excludeAccountId
  );
  if (candidates.length === 0) return null;
  // Known workloads first (ascending), unknown (null) last: an
  // unknown workload must never win by sorting as 0.
  candidates.sort((a, b) => {
    if ((a.activeCount === null) !== (b.activeCount === null)) {
      return a.activeCount === null ? 1 : -1;
    }
    return (a.activeCount || 0) - (b.activeCount || 0);
  });
  return candidates[0];
}

// Human-readable workload for a team member. A null count means the
// workload could not be read — say so instead of claiming 0 items.
function workloadText(member) {
  if (!member) return 'workload unknown';
  if (member.activeCount === null || member.activeCount === undefined) {
    return 'workload unknown';
  }
  return `${member.activeCount} active work items`;
}

/**
 * Extract plain text from a Jira description in Atlassian Document
 * Format (ADF). The urgency-keyword scan needs text, and Jira Cloud
 * stores descriptions as ADF, not as a plain string. Null-safe and
 * recursive: null -> '', a plain string -> itself, an array -> the
 * joined children, a node with .text -> that text, a node with
 * .content -> the recursion. Kept here (not in index.js) so the plain
 * Node test harness can require it; index.js imports it from here.
 */
function adfToTextRaw(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map((child) => adfToTextRaw(child)).join(' ');
  }
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.content)) {
    return node.content.map((child) => adfToTextRaw(child)).join(' ');
  }
  return '';
}

function adfToText(node) {
  return adfToTextRaw(node).replace(/\s+/g, ' ').trim();
}

/**
 * Normalise an issue identifier from the panel, Rovo or an MCP caller
 * into a Jira issue key (e.g. "KAN-1") or numeric issue ID ("10000").
 * Accepts bare keys/IDs, Jira issue ARIs, browse URLs, and board URLs
 * with ?selectedIssue=KEY.
 */
function normaliseIssueId(raw) {
  if (raw === null || raw === undefined) return null;
  const value = String(raw).trim();
  if (!value) return null;
  const ariMatch = /^ari:cloud:jira:[^:]+:issue\/(\d+)$/i.exec(value);
  if (ariMatch) return ariMatch[1];
  const browseMatch = /\/browse\/([A-Z][A-Z0-9_]*-\d+)\b/i.exec(value);
  if (browseMatch) return browseMatch[1].toUpperCase();
  const selectedMatch = /[?&]selectedIssue=([A-Z][A-Z0-9_]*-\d+)\b/i.exec(value);
  if (selectedMatch) return selectedMatch[1].toUpperCase();
  return value;
}

/**
 * Triage one Jira issue.
 *
 * @param {object} issue - { key, summary, description, issueType, status,
 *   statusCategory, priority, assignee: { accountId, displayName } | null,
 *   updated, created }. `statusCategory` is the Jira status category
 *   key ("done" for Done/Closed/Resolved); when absent, the status
 *   name is matched against done/closed/resolved instead.
 * @param {object} context - { goals, comments, pullRequests, deployments,
 *   assigneeWorkload: { activeCount },
 *   teamWorkloads: [{ accountId, displayName, activeCount }] }
 *   Every context field is optional and defaults to empty.
 * @param {number} [nowMs] - Reference time in ms (defaults to Date.now()).
 *   Exposed so tests can freeze time.
 * @returns {object} The triage result: signals, score, recommended
 *   priority with reasons, assignee recommendation and next steps.
 */
function triageIssue(issue, context, nowMs) {
  const now = nowMs || Date.now();
  const ctx = context || {};
  const goals = ctx.goals || [];
  const comments = ctx.comments || [];
  const pullRequests = ctx.pullRequests || [];
  const deployments = ctx.deployments || [];
  const teamWorkloads = ctx.teamWorkloads || [];
  const assigneeWorkload = ctx.assigneeWorkload || null;
  // Per-source read status from twg.js (only present on a LIVE graph
  // read). A source that ERRORED must not be treated as "no data":
  // its signals are suppressed below, so a failed read never
  // masquerades as an absent goal, an absent pull request, or a quiet
  // issue. When `sources` is absent (stub context, tests, sample
  // data), everything behaves as before.
  const sources = ctx.sources || {};
  const graphFailed = (name) => ctx.live === true && sources[name] === 'error';

  const resolvedPriority = resolvePriority(issue && issue.priority);
  const currentPriority = resolvedPriority.name;
  const currentPriorityRank = resolvedPriority.rank;
  const status = (issue && issue.status) || 'To Do';
  // Done means the Jira status category is "done" (e.g. Done, Closed,
  // Resolved) OR the status name itself is done/closed/resolved
  // (full-name match, not substring — "Undone" is not Done). The
  // category comes from toIssueShape; inline issues (Rovo/MCP, tests)
  // that carry no category still work through the name fallback.
  const statusCategory = (issue && issue.statusCategory) || '';
  const isDone = /^done$/i.test(statusCategory) || /^(done|closed|resolved)$/i.test(status);
  const signals = [];
  const nextSteps = [];
  let score = 0;

  // Signal: no linked goal. Suppressed when the goals query itself
  // failed — an unreadable goal list is not proof there is no goal.
  if (!isDone && goals.length === 0 && !graphFailed('goals')) {
    signals.push({
      id: 'no-goal-link',
      label: 'No linked goal',
      detail: 'No goal is linked to this issue, so the work may lack direction.',
      weight: 1,
    });
    score += 1;
    nextSteps.push({
      text: 'Link this issue to a goal so its purpose is visible to the team.',
      reason: 'No goal is currently linked.',
    });
  }

  // Signal: stale (no activity for more than 7 days, not Done).
  // Comment dates count only when the comments were actually read;
  // a failed comments read must not make a commented-on issue look
  // stale (nor a stale issue look fresh — the issue dates still count).
  const commentDates = graphFailed('comments')
    ? []
    : comments.map((comment) => comment && comment.created);
  const latestActivity = [issue && issue.updated, issue && issue.created]
    .concat(commentDates)
    .filter(Boolean)
    .map((dateString) => Date.parse(dateString))
    .filter((ms) => !Number.isNaN(ms));
  const latestMs = latestActivity.length > 0 ? Math.max.apply(null, latestActivity) : null;
  const ageDays = latestMs === null ? daysSince(issue && issue.created, now) : (now - latestMs) / (1000 * 60 * 60 * 24);
  if (!isDone && ageDays !== null && ageDays > STALE_AFTER_DAYS) {
    signals.push({
      id: 'stale',
      label: 'Stale',
      detail: `No activity for ${Math.floor(ageDays)} days.`,
      weight: 1,
    });
    score += 1;
    nextSteps.push({
      text: 'Follow up on this issue or move it back to the backlog.',
      reason: `No activity for ${Math.floor(ageDays)} days.`,
    });
  }

  // Signal: open pull requests with no linked deployment.
  // Suppressed when either the pull-request or the deployment query
  // failed — an unreadable list is not proof there is no PR/deploy.
  const openPullRequests = pullRequests.filter(
    (pr) => pr && typeof pr.state === 'string' && /open/i.test(pr.state)
  );
  if (!isDone && openPullRequests.length > 0 && deployments.length === 0 && !graphFailed('pullRequests') && !graphFailed('deployments')) {
    signals.push({
      id: 'awaiting-deploy',
      label: 'Awaiting deploy',
      detail: `${openPullRequests.length} open pull request(s) with no linked deployment.`,
      weight: 1,
    });
    score += 1;
    nextSteps.push({
      text: 'Confirm the deployment status for the open pull request(s).',
      reason: 'Open pull requests exist but no deployment is linked.',
    });
  }

  // Signal: bug, plus urgency keywords in the summary or description.
  const issueType = (issue && issue.issueType) || '';
  const text = `${(issue && issue.summary) || ''} ${(issue && issue.description) || ''}`;
  if (/bug/i.test(issueType)) {
    signals.push({
      id: 'bug',
      label: 'Bug',
      detail: 'The issue type is Bug.',
      weight: 1,
    });
    score += 1;
  }
  if (URGENCY_PATTERN.test(text)) {
    signals.push({
      id: 'urgency-keywords',
      label: 'Urgency keywords',
      detail: 'The summary or description mentions a crash, outage, security issue or blocker.',
      weight: 2,
    });
    score += 2;
  }

  // Signal: assignee overloaded. Weight 0 by design, it only affects the
  // assignee recommendation below.
  const assignee = (issue && issue.assignee) || null;
  const assigneeActive = assigneeWorkload ? assigneeWorkload.activeCount : null;
  const overloaded = !isDone && assignee && assigneeActive !== null && assigneeActive > OVERLOAD_THRESHOLD;
  if (overloaded) {
    signals.push({
      id: 'overloaded',
      label: 'Assignee overloaded',
      detail: `${assignee.displayName || assignee.accountId} has ${assigneeActive} active work items.`,
      weight: 0,
    });
  }

  // Recommended priority: the higher of the current priority and the
  // score floor. Done issues are never re-prioritised.
  const scoreFloor = score >= 3 ? 'Highest' : score === 2 ? 'High' : score === 1 ? 'Medium' : 'Low';
  let recommendedPriority = currentPriority;
  const priorityReasons = [];
  if (isDone) {
    priorityReasons.push('Issue is Done, so triage does not change its priority.');
  } else if (score > 0 && PRIORITY_RANKS[scoreFloor] > currentPriorityRank) {
    recommendedPriority = scoreFloor;
    signals
      .filter((signal) => signal.weight > 0)
      .forEach((signal) => {
        priorityReasons.push(`${signal.label} (+${signal.weight}): ${signal.detail}`);
      });
  } else {
    priorityReasons.push(
      signals.length === 0
        ? 'No risk signals found, so the current priority stands.'
        : 'Risk signals are present but do not raise the priority above its current value.'
    );
  }

  // Assignee recommendation.
  let assigneeRecommendation;
  if (isDone) {
    assigneeRecommendation = {
      action: 'keep',
      accountId: assignee ? assignee.accountId : null,
      displayName: assignee ? assignee.displayName : null,
      reason: 'Issue is Done, so no assignment change is needed.',
    };
  } else if (!assignee) {
    const suggestion = leastLoadedMember(teamWorkloads, null);
    assigneeRecommendation = suggestion
      ? {
          action: 'assign',
          accountId: suggestion.accountId,
          displayName: suggestion.displayName,
          reason: `${suggestion.displayName} has the lowest workload on the team (${workloadText(suggestion)}).`,
        }
      : {
          action: 'ask-lead',
          accountId: null,
          displayName: null,
          reason: 'The issue is unassigned and no team workload data is available, so ask the project lead who should take it.',
        };
    nextSteps.push({
      text: assigneeRecommendation.action === 'assign'
        ? `Assign this issue to ${assigneeRecommendation.displayName}.`
        : 'Ask the project lead to assign this issue.',
      reason: assigneeRecommendation.reason,
    });
  } else if (overloaded) {
    const suggestion = leastLoadedMember(teamWorkloads, assignee.accountId);
    assigneeRecommendation = suggestion
      ? {
          action: 'reassign',
          accountId: suggestion.accountId,
          displayName: suggestion.displayName,
          reason: `${assignee.displayName || assignee.accountId} has ${assigneeActive} active work items (over the limit of ${OVERLOAD_THRESHOLD}); ${suggestion.displayName} has the lowest workload on the team (${workloadText(suggestion)}).`,
        }
      : {
          action: 'keep',
          accountId: assignee.accountId,
          displayName: assignee.displayName,
          reason: `${assignee.displayName || assignee.accountId} is overloaded but no teammate workload data is available to suggest an alternative.`,
        };
    if (assigneeRecommendation.action === 'reassign') {
      nextSteps.push({
        text: `Consider reassigning this issue to ${assigneeRecommendation.displayName}.`,
        reason: assigneeRecommendation.reason,
      });
    }
  } else {
    assigneeRecommendation = {
      action: 'keep',
      accountId: assignee.accountId,
      displayName: assignee.displayName,
      reason: assigneeActive === null
        ? 'No workload data is available, so the current assignee stands.'
        : `${assignee.displayName || assignee.accountId} has ${assigneeActive} active work items, within the limit of ${OVERLOAD_THRESHOLD}.`,
    };
  }

  if (nextSteps.length === 0) {
    nextSteps.push(
      isDone
        ? {
            text: 'No action needed. This issue is already Done.',
            reason: 'Completed issues do not need triage action.',
          }
        : {
            text: 'No action needed. Keep the issue moving as planned.',
            reason:
              signals.length === 0
                ? 'No risk signals were found.'
                : 'Current priority and assignment already cover the active signals.',
          }
    );
  }

  return {
    issueKey: (issue && issue.key) || null,
    signals,
    score,
    currentPriority,
    recommendedPriority,
    priorityChanged: recommendedPriority !== currentPriority,
    priorityReasons,
    assignee: assigneeRecommendation,
    nextSteps,
    evaluatedAt: new Date(now).toISOString(),
  };
}

module.exports = {
  triageIssue,
  adfToText,
  normaliseIssueId,
  PRIORITY_RANKS,
  STALE_AFTER_DAYS,
  OVERLOAD_THRESHOLD,
};
