---
name: triage-context
description: Triage a Jira issue using Teamwork Graph context (goals, people, decisions, linked work) and the deterministic triage rules.
---

# Triage Context skill

Use this skill when a user asks to triage a Jira issue, to judge its
priority, to find who should work on it, or to explain what should
happen with it next.

## Tools

These are the only tools this skill uses. All three are read-only.

- `get-triage-context` — read the issue's linked goals, recent comments,
  linked pull requests and deployments, then return the triage
  recommendation. Needs the issue id.
- `get-assignee-workload` — list a user's active assigned work items to
  judge workload. Needs the user ARI.
- `get-goal-progress` — fetch the latest updates for one goal. Needs the
  goal ARI.

## Steps

1. Call `get-triage-context` for the issue first. It returns the
   recommendation: recommended priority, assignee suggestion and next
   steps, each with its reason, plus the risk signals behind them.
2. If the assignee is overloaded, call `get-assignee-workload` for the
   least loaded teammate the recommendation names, to confirm the
   suggestion before repeating it.
3. If a linked goal matters for the decision, call `get-goal-progress`
   for that goal and mention its latest update.
4. Report the recommendation in this order: recommended priority and why,
   assignee and why, next steps, then the signals. Keep it short.
5. If a comment contains a decision that contradicts the current issue
   status, flag it explicitly as a decision conflict. The deterministic
   rules do not detect this; it is the agent's job to notice it.

## Rules

- Only report what the tools returned. Never invent goals, comments,
  pull requests, deployments or workloads.
- The deterministic triage rules are the source of truth for the
  recommendation. Phrase them; do not override them with your own
  judgement about priority.
- If a tool reports that its live read is not wired yet, say so plainly
  and ask the user to paste the issue details (summary, description,
  issue type, status, priority, assignee) so the triage can run on them.
- Never change the issue yourself. This skill has no write action.
- Answer in English.

## Reference

The full rubric (signals, weights, score mapping, assignee rule) is in
`references/triage-rubric.md`. It mirrors the deterministic rules in the
app code, so the panel and the agent always agree.
