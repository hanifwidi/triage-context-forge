# Triage Context — Forge app for Codegeist 2026

## ▶️ Install Triage Context on Jira (live production app)

**[Install Triage Context — production v2.3.0](https://developer.atlassian.com/console/install/7ed3d17a-6846-47de-80e4-720234866eab?signature=AYABeHxR8GXvI4xmgGAN0jrqmNgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBgLKNZWO78QeuKACoHO6VzwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDOJUyXp3%2FXlhjTxn%2BQIBEIA7%2FducjgNASlserfmpeHQrdW2ECE6tGLccW%2FP8E%2BPGshzZpDnYZMvw9RcQW3vlScQqYK25%2BpBBxwjhzwoAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgF9FGGc90rL4%2FP3bj%2FkCamdAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkjdbRw%2FajryRQKfvAgEQgDuetIUhAplB4sau3XaC%2FRM1eM%2FKsXE1yoKkdvuknBJzSE5HRb3vtnhbHYvA6KpcGueJw4Wo%2FzndnE1G1AAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAd1bXPglL5vk9HG3brm4U0YAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAy3eaPGfnfpfGYPLwACARCAO47a%2FwlXJ83fD%2FrYmRSWygea3SQs5lsldGnn%2Fhp3BKD5z0WX6hOsS%2BPEsgUvLaJ5tyn7jJzNr4cfkwvEAgAAAAAMAAAQAAAAAAAAAAAAAAAAAH4bjcX9KE7sdoH9ljU%2FN%2Bf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIPcrqvPbs5dvpF302ymj13IwGA4AW1bkYkBxU4TZz5tKYMJ%2BwEjMU%2F8vZKYYkn1s0uBtSwd8su%2Bz%2Bs56x1qhAoRxA%3D&product=jira)**

One click installs the app on your Jira site. No configuration needed — open any
issue and the Triage Context panel appears with a live recommendation. To try the
Rovo agent, open Rovo Chat on the same site and pick "Triage Context Agent".

🎥 **Demo video (67 seconds):** https://www.youtube.com/watch?v=9h4WB6wVbSA

---

Triage Context is a Forge app that answers the three questions every triage
meeting starts with: is this issue important, who should own it, and is it
still alive? It triages Jira issues using live Teamwork Graph context — goals,
people, decisions, and linked work.

**Category:** Apps for Software Teams.
**Bonus prize selected:** Best apps with Teamwork Graph integration. (Devpost's
bonus field is single-choice, so only one could be selected. The Rovo agent and
MCP actions below are shipped capabilities of the same app, not separate entries.)

## One app, three surfaces, one scoring core

The Jira panel and the `get-triage-context` action run the same
deterministic triage engine (`src/triage.js`), so their priority and
assignee recommendations come from identical rules. The two other
actions return focused workload and goal summaries; they do not run
the scoring engine. The Rovo agent phrases the deterministic result
and adds the semantic checks below — it does not override the rules,
but as an LLM surface it is not guaranteed to phrase every result
identically.

| Surface | What it does |
|---------|--------------|
| **Jira issue panel** | Shows the live triage recommendation on any open issue: recommended priority, assignee suggestion, next steps, risk signals, clickable linked goals, recent comment decisions, and linked pull requests & deployments. Works fully without Rovo. |
| **Rovo agent — "Triage Context Agent"** | Gives the same recommendation conversationally in Rovo Chat. Ask "Triage this issue" and it answers from the same live context, plus goal progress when a linked goal matters. |
| **MCP actions** | `get-triage-context`, `get-assignee-workload`, and `get-goal-progress` expose the same live reads to other agents and tools. |

Beyond phrasing the deterministic score, the Rovo agent handles the two checks that genuinely require language understanding and deeper graph traversal: flagging **decision conflicts** when a recent comment contradicts the issue's current workflow status, and pulling live `AtlassianGoalUpdate` progress (`ON_TRACK` / `AT_RISK`, score, and latest update summary) for linked goals via `get-goal-progress`. Arithmetic scoring stays deterministic in the panel and
`get-triage-context`—with no Forge LLM API calls anywhere in the
app—while Rovo adds semantic contradiction detection on top of the
deterministic result.

## How the recommendation works

Every signal adds a weight to a risk score. The score maps to a priority floor,
and the recommendation is the HIGHER of the current priority and that floor.
Triage only ever raises a priority — it never silently lowers one. A Done issue
is never re-prioritised.

| Score | Priority floor |
|-------|----------------|
| 0 | Low |
| 1 | Medium |
| 2 | High |
| 3 or more | Highest |

| Signal | Weight | Meaning |
|--------|--------|---------|
| No linked goal | +1 | Only on confirmed absence (see fail-closed note below); an unverified empty Graph result adds no points. |
| Stale | +1 | No activity for more than 7 days and the issue is not Done. |
| Awaiting deploy | +1 | Open pull requests exist and deployment absence is confirmed; unverified deployment reads add no points. |
| Bug | +1 | The issue type is Bug. |
| Urgency keywords | +2 | The summary or description mentions a crash, outage, security issue, or blocker (word-boundary matched, so "download" never triggers on "down"). |
| Assignee overloaded | +0 | The assignee has more than 5 active work items. This changes the assignee recommendation, not the priority. |

The assignee is kept when their open work items stay within the limit of 5;
otherwise the least-loaded teammate **within the limit** is suggested —
an over-limit or unverified teammate is never recommended. Workload
reads paginate beyond the Graph's 25-row page cap and classify items
by Jira status category, so custom statuses count correctly; an item
whose status cannot be read makes the count unverified instead of
silently counting as zero load.

**Fail-closed Graph evidence:** a live Graph read that returns zero
rows cannot distinguish "nothing linked" from "scope not granted"
(missing scopes silently omit rows), so the no-goal and
awaiting-deploy penalties fire only on *confirmed absence* and stay
suppressed — with the uncertainty shown in the panel — on unverified
empty results. Nothing is invented: when Teamwork Graph cannot be
read, the app says so instead of making up a number.

## Live, not a stub

Everything the app shows is a live read from Jira and Teamwork Graph:

- **Live Jira read** — the panel loads the real issue through the Jira REST API.
- **Live Teamwork Graph read** — goals, recent comments, linked pull requests,
  deployments, assignee workload, and team workloads come from curated
  Teamwork Graph queries (named operations, variables, inline fragments).
- **Live actions** — `get-assignee-workload` and `get-goal-progress` return
  real values from the graph; on failure they return an explicit error with
  no invented count.

**Verified live (9 Dec 2026):** panel on KAN-1 ("Create your first tasks")
shows Recommended priority High, "Kuil Haia has 3 active work items, within
the limit of 5", and 1 next step. Panel and Rovo agent on demo issue CLSD-2
agree: Recommended priority High (from Medium), stale 1,365 days, no linked
goal, assignee Mitch Davis with 0 active work items.

**No direct AI or storage cost in the app itself:** no Forge LLM
calls, no Forge Storage, no database, no cookies, no tracking, no
data stored. Standard Forge platform usage charges may still apply
depending on volume. The app only reads live Jira and Teamwork Graph
data. See [PRIVACY.md](PRIVACY.md) and [TERMS.md](TERMS.md).

## Local checks (no auth needed)

```bash
npm install
npm test                          # 43 tests, triage rules + Teamwork Graph client
node test/syntax-check.js         # parses all src files including JSX
python3 test/validate-manifest.py # 59 manifest structure checks
npm run lint                      # eslint, clean
forge lint                        # 0 issues (requires login + registered app id)
```

## File structure

```text
triage-context/
├── manifest.yml                 # modules, actions, functions, 11 scopes
├── package.json
├── README.md                    # this file
├── PRIVACY.md / TERMS.md        # no personal data stored, no tracking
├── .eslintrc.json
├── src/
│   ├── index.js                 # resolver + action handlers (live Jira + TWG)
│   ├── triage.js                # deterministic triage rules (single source of truth)
│   ├── twg.js                   # Teamwork Graph client (curated queries)
│   ├── sample-issue.js          # fictional sample data, local tests only
│   └── frontend/
│       └── index.jsx            # UI Kit 2 issue panel (@forge/react)
├── skills/
│   └── triage-context/
│       ├── SKILL.md             # Rovo skill (3 tools)
│       └── references/
│           └── triage-rubric.md # rubric mirroring the deterministic rules
├── prompts/
│   └── prompt.md                # Rovo agent prompt
└── test/
    ├── triage.test.js           # 43 tests
    ├── syntax-check.js
    └── validate-manifest.py
```

## Versions

- **Production:** v2.3.0 (Sharing distribution — the install link above; B01 tri-state fix, 13 Dec 2026).
- **Development:** v3.5.0.
- **App ID:** `ari:cloud:ecosystem::app/7ed3d17a-6846-47de-80e4-720234866eab`
- **Scopes (11):** `read:jira-work`, `read:graph:issue:jira`,
  `read:graph:user:atlassian`, `read:graph:team:atlassian`,
  `read:graph:goal:atlassian`, `read:graph:issue-comment:jira`,
  `read:graph:pull-request:external`, `read:graph:deployment:external`,
  `read:graph:issue-status:jira`, `read:graph:goal-update:atlassian`,
  `read:graph:project:atlassian`.
- **Runtime:** Node.js 24, UI Kit 2 (`@forge/react` 12.6.1, React 18.2.0).

## Deploy from your computer

Run these on a computer where you can sign in to Atlassian (Node 22.23.4+ or
24.x required).

```bash
npm install -g @forge/cli
forge login                       # use your own Forge API token
cd triage-context
npm install
forge deploy
forge install --demo-site         # or install to your dev site
```

For a Sharing install link like the one at the top: deploy to production,
open the Developer Console, Distribution, choose Sharing (not "Sharing within
organization"), and copy the link.
