# Triage Context — Forge app for Codegeist 2026

A Forge app that triages Jira issues using Teamwork Graph context
(goals, people, decisions, linked work). One app targets four prizes:
the **Apps for Software Teams** main prize plus the **Best Rovo /
Assignable Agents**, **Best app with Atlassian MCP** and **Best apps
with Teamwork Graph integration** bonuses.

Category: Apps for Software Teams. Submission deadline: 23 Dec 2026
03:00 WIB (22 Dec 12:00 PT). Internal target: submit 21 Dec 2026.

## How it works

A Jira issue panel shows the triage recommendation for the open issue:
recommended priority, assignee suggestion and next steps, each with its
reason, plus the risk signals behind them. The recommendation comes
from deterministic rules in `src/triage.js`, so the panel works fully
WITHOUT Rovo. The Rovo agent (Rovo Chat) and the MCP tools reuse the
same actions and the same rules, so the panel and the agent can never
disagree. The agent only phrases the result; it never decides it.

No Forge LLM API is used anywhere in this app. The "intelligence" is
the rules plus Rovo, which is the platform AI, not Forge LLM.

## Phase 1 status (9 Dec 2026, code-only)

Built and validated locally without any Atlassian auth. The Forge CLI
cannot authenticate from the build VM (the vault token is not swapped
inside Basic auth), so no deploy, install, tunnel or login was
attempted here. Deployment happens from Hanif's own computer; see
"Deploy from your computer" below.

What works now:

- `manifest.yml` — all four modules in one manifest: `jira:issuePanel`,
  `rovo:agent`, `rovo:skill`, `rovo:mcp`, plus three shared read-only
  actions and four functions. Validated by `test/validate-manifest.py`
  (54 checks).
- `src/triage.js` — deterministic triage rules with tests
  (`npm test`, 9 tests). Pure functions, no Forge imports.
- `src/twg.js` — Teamwork Graph query builders with the exact curated
  field names and arguments from the official reference. The live fetch
  is stubbed (`TWG_LIVE = false`): it returns an empty context with a
  note, and makes no network call.
- `src/index.js` — panel resolver plus the three action handlers. The
  live Jira read is stubbed (`JIRA_LIVE = false`): triage runs on an
  inline issue, or returns a clear not-wired error.
- `src/frontend/index.jsx` — UI Kit issue panel (recommendation,
  signals, goals, decisions, sample preview). All strings English.
- `skills/triage-context/` — Rovo skill (`SKILL.md` + rubric reference).
- `prompts/prompt.md` — Rovo agent prompt.

What is stubbed (phase 2):

- Live Jira issue read (`JIRA_LIVE` in `src/index.js`).
- Live Teamwork Graph reads (`TWG_LIVE` in `src/twg.js`).
- Live workload and goal-update actions (return a not-wired error
  instead of invented numbers).
- The panel shows a labelled "Preview with sample issue" button while
  the live read is not wired. The sample data is fictional and is never
  presented as real Jira data. Remove it once the live read works.

## File structure

```text
triage-context/
├── manifest.yml                 # modules, actions, functions, scopes
├── package.json
├── README.md                    # this file
├── .eslintrc.json
├── src/
│   ├── index.js                 # resolver + action handlers
│   ├── triage.js                # deterministic triage rules
│   ├── twg.js                   # Teamwork Graph client (stubbed live)
│   ├── sample-issue.js          # fictional sample data for preview
│   └── frontend/
│       └── index.jsx            # UI Kit issue panel
├── skills/
│   └── triage-context/
│       ├── SKILL.md
│       └── references/
│           └── triage-rubric.md
├── prompts/
│   └── prompt.md                # Rovo agent prompt
└── test/
    ├── triage.test.js           # triage + twg builder tests
    ├── syntax-check.js          # parses all src files (build equivalent)
    └── validate-manifest.py     # manifest structure checks
```

## Local checks (no auth needed)

```bash
npm install
npm test                          # 9 tests, triage rules + twg builders
node test/syntax-check.js         # parses all src files including JSX
python3 test/validate-manifest.py # 54 manifest structure checks
npm run lint                      # eslint, clean
```

`forge lint` cannot run here: it requires a login and a registered app
id. `forge create` cannot run here either: non-interactive mode needs a
developer-space-id that only a logged-in CLI can list. The app was
therefore hand-scaffolded from the research plan; `forge register` on
the deploy machine assigned the app id on 9 Dec 2026
(`ari:cloud:ecosystem::app/7ed3d17a-6846-47de-80e4-720234866eab`).

## Deploy from your computer

Run these on a computer where you can sign in to Atlassian (Node
22.23.4+ or 24.22.1+ required; the 2012 iMac on Catalina cannot run
Forge CLI 16, use the laptop/PC you run Antigravity on).

```bash
npm install -g @forge/cli
forge login                       # use your own Forge API token
cd triage-context
npm install
forge register                    # assigns the app id to manifest.yml
forge deploy
forge install --demo-site         # or install to your dev site
forge tunnel                      # local dev with hot reload + logs
```

Then, for the judge installation link (phase 2, day 8 of the plan):
deploy to production, open the Developer Console, Distribution,
choose Sharing (not "Sharing within organization"), and copy the link.

> Note: `buffer` was a real dependency while the panel used UI Kit 1
> (@forge/ui), which pulls in `sha.js` → `safe-buffer`, doing
> `require('buffer')` — and Webpack 5 (used by the Forge CLI bundler)
> no longer polyfills Node core modules, so `forge deploy` failed at
> bundling without it. The 9 Dec 2026 UI Kit 2 migration removed
> `@forge/ui` (the manifest declares a UI Kit 2 panel: `resource:
> main` + `render: native`), and nothing else requires `buffer`, so
> the `buffer` dependency was removed with it. If a future dependency
> reintroduces a `require('buffer')` and bundling fails with "Can't
> resolve 'buffer' in '.../node_modules/safe-buffer'", reinstall
> `buffer@6.0.3` — the CLI bundler has no `resolve.fallback` hook and
> no custom-webpack-config support.

## Phase 2 TODO

- Flip `JIRA_LIVE` after one issue read through `requestJira` returns
  real data on the dev site.
- Flip `TWG_LIVE` after the echo query returns data and one curated
  query returns known data. Before flipping, confirm the node subfields
  against the live schema (`GET .../gateway/api/graphql/twg/schema` or
  the Query Builder) and extend the selections in `src/twg.js`.
- Confirm whether the curated `id` argument wants the full issue ARI
  or the numeric Jira issue id.
- Confirm the Teamwork Graph scope names for goals and comments from
  the official Scopes reference, uncomment the correct lines in
  `manifest.yml`, and ask an org admin to grant them. Only
  `read:jira-work`, `read:graph:issue:jira`, `read:graph:user:atlassian`
  and `read:graph:team:atlassian` are verified so far.
- UI Kit 2 confirmed 9 Dec 2026: the manifest (`resource: main` +
  `render: native`) declares a UI Kit 2 panel, so the frontend uses
  `@forge/react` (12.6.1) with `ForgeReconciler.render(<App />)`
  self-bootstrapping in the iframe. The earlier UI Kit 1
  (`@forge/ui`, exported `run`) build never rendered live — see
  src/frontend/index.jsx header comment for the root cause.
- Remove the sample preview from the panel once the live read works.
- Judge-style install test on a clean site, demo video, Devpost
  submission materials (all English).
