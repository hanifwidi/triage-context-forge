# Triage rubric

This rubric mirrors the deterministic rules in `src/triage.js`. The
panel, the Rovo agent and the MCP tools all use the same rules, so they
always agree. If this file and the code ever disagree, the code wins
and this file must be updated to match it.

## Priority model

Every signal adds a weight to a risk score. The score maps to a
priority floor, and the recommendation is the HIGHER of the current
priority and that floor. Triage only ever raises a priority, it never
silently lowers one. A Done issue is never re-prioritised.

- Score 0: Low
- Score 1: Medium
- Score 2: High
- Score 3 or more: Highest

## Signals

| Signal | Weight | Meaning |
| --- | --- | --- |
| No linked goal | +1 | No goal is linked to the issue, so the work may lack direction. |
| Stale | +1 | No activity for more than 7 days and the issue is not Done. |
| Awaiting deploy | +1 | Open pull requests exist but no deployment is linked. |
| Bug | +1 | The issue type is Bug. |
| Urgency keywords | +2 | The summary or description mentions a crash, outage, security issue or blocker. |
| Assignee overloaded | +0 | The assignee has more than 5 active work items. This does not change priority; it changes the assignee recommendation. |

Urgency keywords (word-boundary match): crash, outage, down, data
loss, security, breach, blocking, urgent.

## Assignee rule

- Unassigned issue: suggest the team member with the lowest active
  workload. If no team workload data is available, ask the project lead.
- Overloaded assignee (more than 5 active work items): suggest the
  least loaded teammate.
- Otherwise: keep the current assignee.

## Next steps

One step per signal, each with its reason:

- No linked goal: link the issue to a goal.
- Stale: follow up on the issue or move it back to the backlog.
- Awaiting deploy: confirm the deployment status for the open pull
  request(s).
- Overloaded assignee: consider reassigning to the least loaded teammate.
- Unassigned: assign the issue, or ask the project lead to assign it.
- No signals: no action needed.

## Not covered by these rules

Decision conflict (a comment decision that contradicts the current
status) needs language understanding, so it is the Rovo agent's job to
notice it, not these rules. Never fake it.
