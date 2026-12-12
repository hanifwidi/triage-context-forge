/**
 * Triage Context issue panel (UI Kit 2, @forge/react).
 *
 * The panel shows, for the open issue:
 *   - the triage recommendation (priority, assignee, next steps), each
 *     with its reason, from the deterministic rules in triage.js;
 *   - the risk signals behind the recommendation;
 *   - linked goals and recent comments from the Teamwork Graph
 *     context (live since phase 2).
 *
 * The panel works fully WITHOUT Rovo: the recommendation is computed by
 * the resolver, not by an LLM. Rovo Chat is mentioned only as a hint;
 * there is no supported bridge call to open Rovo Chat from a panel, so
 * no button pretends to do that.
 *
 * ROOT CAUSE OF THE v2.0.0 / v2.1.0 LIVE FAILURE (9 Dec 2026): the
 * manifest declares a UI KIT 2 panel (jira:issuePanel with
 * `resource: main` + `render: native` — both fields mean "modern
 * versions of UI Kit" per the official manifest reference), but this
 * file was written against UI KIT 1 (@forge/ui). UI Kit 1's contract
 * is a `function` module whose exported `run` is executed by the Forge
 * platform; UI Kit 2's contract is the opposite: the frontend bundle
 * runs in a browser iframe and must SELF-BOOTSTRAP by calling
 * ForgeReconciler.render(<App />). The UI Kit 1 bundle only exported
 * `run` and never called it, so the iframe was inert: the panel
 * skeleton never resolved, the resolver was never invoked, and
 * `forge logs` stayed empty (totalLogs 0). The v2.1.0 fix only
 * repaired three UI Kit 1 bugs inside that dead bundle (React pragma
 * import, lazy bridge import, useEffect promise return, Section ->
 * Fragment) and its smoke test used the WORKER bundle config, which
 * does not match the iframe bundle the browser actually loads — so it
 * could not catch this.
 *
 * This file is the UI Kit 2 rewrite: ForgeReconciler.render(<App />)
 * self-bootstraps in the iframe, hooks come from `react`, components
 * and useProductContext come from `@forge/react`, and `invoke` is a
 * static import from `@forge/bridge` (canonical for UI Kit 2; the lazy
 * dynamic import used in v2.1.0 split @forge/bridge into a separate
 * async chunk). Verified with a faithful jsdom test of the real iframe
 * bundle (goal workspace hidden_files/iframe-test-v2.mjs): bundle
 * loads, app mounts, getContext + invoke fire, and the final ForgeDoc
 * sent over the bridge contains the triage content.
 *
 * CONTEXT NOTE: in UI Kit 2, useProductContext() returns undefined on
 * the first render and populates asynchronously via view.getContext().
 * The load effect therefore depends on the context, not on mount. The
 * issue identity lives at context.extension.issue.key / .id (the
 * documented extension data for UI Kit 2 issue panels); the older
 * platformContext shape is kept as a fallback.
 *
 * COMPONENT NOTE: @forge/react has no Table / Row / Cell components
 * (and no Section or Fragment — Fragment comes from `react`). The risk
 * signals are rendered as a list of Text lines instead of a table;
 * the content (label + detail) is unchanged.
 *
 * The live Jira read is wired (phase 2, step 1, 9 Dec 2026): the panel
 * loads the real issue through the resolver and shows the triage for
 * it. The sample preview is gone — the panel no longer offers
 * "Preview with sample issue" and no longer labels anything "Sample
 * data".
 * The live Teamwork Graph read is wired too (phase 2, step 2, 9 Dec
 * 2026): goals show their name, comments show author + text, and a
 * failed graph read is shown plainly (the context `note` plus
 * per-section "could not be read" lines) instead of silently
 * rendering empty lists.
 * TODO(PHASE 2): the sample issue file (src/sample-issue.js) is kept
 * only for the local tests, the iframe test harness, and the
 * Rovo/MCP inline-issue path. Delete it if nothing uses it anymore.
 */

import React, { useCallback, useEffect, useState, Fragment } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Link,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

/**
 * Read the open issue id from the panel context. Primary path is the
 * UI Kit 2 extension data (context.extension.issue.key / .id). The
 * older platformContext shape (JiraContext with issueKey / issueId)
 * and extensionContext.issueId are kept as fallbacks so an unexpected
 * shape degrades to a clear error instead of a crash. The key is
 * preferred because the Jira REST API accepts it directly.
 */
function issueIdFromContext(context) {
  if (!context) return null;
  const extension = context.extension;
  if (extension && extension.issue && extension.issue.key) {
    return extension.issue.key;
  }
  if (extension && extension.issue && extension.issue.id) {
    return String(extension.issue.id);
  }
  const platform = context.platformContext;
  if (platform && platform.issueKey) return platform.issueKey;
  if (platform && platform.issueId) return String(platform.issueId);
  if (context.extensionContext && context.extensionContext.issueId) {
    return String(context.extensionContext.issueId);
  }
  return null;
}

const App = () => {
  const context = useProductContext();
  const issueId = issueIdFromContext(context);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState(null);

  // Comment text can be long; the panel is narrow, so show the first
  // 140 characters. The full text is one click away in Jira.
  const truncate = (text, maxLength) => {
    if (!text) return '';
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
  };

  const load = useCallback(async (payload) => {
    setLoading(true);
    try {
      const response = await invoke('getTriageContext', payload);
      setResult(response);
    } catch (error) {
      setResult({
        ok: false,
        error: 'INVOKE_FAILED',
        message: 'Could not load the triage context. Please try again.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // useProductContext() is async: it is undefined on first render
    // and populates once view.getContext() resolves. Wait for the
    // context, then load once. (In real React 18, useEffect must not
    // return a promise, so load() is called without returning it —
    // the opposite of the UI Kit 1 pattern this file used before.)
    if (!context) {
      return;
    }
    if (issueId) {
      load({ issueId });
    } else {
      setLoading(false);
      setResult({
        ok: false,
        error: 'NO_ISSUE_ID',
        message:
          'Could not determine the open issue. Open this panel from a Jira issue.',
      });
    }
  }, [context, issueId, load]);

  const triage = result && result.ok ? result.triage : null;
  const triageContext = result && result.ok ? result.context : null;
  const sources = (triageContext && triageContext.sources) || {};
  // B01 tri-state evidence: an `unknown` source (failed, skipped or
  // unverified-empty Graph read) is shown as "could not be
  // verified", never as a confirmed absence.
  const states =
    (triage && triage.contextStates) ||
    (triageContext && triageContext.states) ||
    {};

  return (
    <Fragment>
      <Heading size="medium">Triage Context</Heading>

      {loading && <Text>Loading triage context…</Text>}

      {!loading && result && !result.ok && (
        <Fragment>
          <Text>{result.message}</Text>
          {issueId && (
            <Button onClick={() => load({ issueId })}>Try again</Button>
          )}
        </Fragment>
      )}

      {!loading && triage && (
        <Fragment>
          {/* A failed Teamwork Graph read is shown plainly here, so an
              empty goals/comments list below is never mistaken for
              "there is nothing". Null when the graph read worked. */}
          {triageContext && triageContext.note && (
            <Text>{triageContext.note}</Text>
          )}
          <Fragment>
            <Heading size="small">Recommendation</Heading>
            <Text>
              Recommended priority: {triage.recommendedPriority}
              {triage.priorityChanged
                ? ` (currently ${triage.currentPriority})`
                : ` (unchanged from ${triage.currentPriority})`}
            </Text>
            {triage.priorityReasons.map((reason, index) => (
              <Text key={`reason-${index}`}>• {reason}</Text>
            ))}
            {(triage.uncertainties || []).map((uncertainty, index) => (
              <Text key={`uncertainty-${index}`}>• {uncertainty}</Text>
            ))}
            <Text>
              Assignee: {triage.assignee.displayName || 'Unassigned'} —{' '}
              {triage.assignee.action === 'keep'
                ? triage.assignee.displayName
                  ? 'keep the current assignee.'
                  : 'no assignment needed.'
                : triage.assignee.action === 'assign'
                  ? 'assign to the least loaded team member.'
                  : triage.assignee.action === 'reassign'
                    ? 'consider reassigning to the least loaded team member.'
                    : 'ask the project lead to assign this issue.'}{' '}
              {triage.assignee.reason}
            </Text>
            <Heading size="small">Next steps</Heading>
            {triage.nextSteps.map((step, index) => (
              <Text key={`step-${index}`}>
                {index + 1}. {step.text} ({step.reason})
              </Text>
            ))}
          </Fragment>

          <Fragment>
            <Heading size="small">Risk signals</Heading>
            {triage.signals.length === 0 ? (
              <Text>No risk signals found for this issue.</Text>
            ) : (
              triage.signals.map((signal) => (
                <Text key={signal.id}>
                  • {signal.label} — {signal.detail}
                </Text>
              ))
            )}
          </Fragment>

          <Fragment>
            <Heading size="small">Linked goals</Heading>
            {sources.goals === 'error' ? (
              <Text>Goals could not be read from Teamwork Graph.</Text>
            ) : states.goals === 'unknown' ? (
              <Text>
                Linked goals could not be verified from Teamwork Graph, so
                no penalty was applied for a missing goal link.
              </Text>
            ) : triageContext && triageContext.goals.length === 0 ? (
              <Text>No goals linked to this issue.</Text>
            ) : (
              triageContext &&
              triageContext.goals.map((goal, index) => (
                <Text key={`goal-${index}`}>
                  •{' '}
                  {goal.url ? (
                    <Link href={goal.url} openNewTab>
                      {goal.name || goal.id}
                    </Link>
                  ) : (
                    goal.name || goal.id
                  )}
                </Text>
              ))
            )}
          </Fragment>

          <Fragment>
            <Heading size="small">Recent decisions</Heading>
            {sources.comments === 'error' ? (
              <Text>Comments could not be read from Teamwork Graph.</Text>
            ) : states.comments === 'unknown' ? (
              <Text>
                Recent comments could not be verified from Teamwork Graph.
              </Text>
            ) : triageContext && triageContext.comments.length === 0 ? (
              <Text>No recent comments found for this issue.</Text>
            ) : (
              triageContext &&
              triageContext.comments.map((comment, index) => (
                <Text key={`comment-${index}`}>
                  • {comment.authorName ? `${comment.authorName}: ` : ''}
                  {comment.content ? truncate(comment.content, 140) : '(empty comment)'}
                </Text>
              ))
            )}
          </Fragment>

          <Fragment>
            <Heading size="small">Linked work</Heading>
            {sources.pullRequests === 'error' || sources.deployments === 'error' ? (
              <Text>Linked work could not be read from Teamwork Graph.</Text>
            ) : states.pullRequests === 'unknown' &&
              states.deployments === 'unknown' ? (
              <Text>
                Linked pull requests and deployments could not be verified
                from Teamwork Graph, so no penalty was applied for a
                missing deployment.
              </Text>
            ) : !triageContext ||
              (triageContext.pullRequests.length === 0 &&
                triageContext.deployments.length === 0) ? (
              <Text>No linked pull requests or deployments.</Text>
            ) : (
              <Fragment>
                {triageContext.pullRequests.map((pr, index) => (
                  <Text key={`pr-${index}`}>
                    • {pr.title || pr.id} — {pr.state || 'unknown'}
                  </Text>
                ))}
                {triageContext.deployments.map((deployment, index) => (
                  <Text key={`deployment-${index}`}>
                    • {deployment.displayName || deployment.id} —{' '}
                    {deployment.state || 'unknown'}
                  </Text>
                ))}
              </Fragment>
            )}
          </Fragment>

          <Fragment>
            <Text>
              Ask the Triage Context Agent in Rovo Chat for a
              conversational triage of this issue.
            </Text>
          </Fragment>
        </Fragment>
      )}
    </Fragment>
  );
};

// UI Kit 2 bootstrap: the iframe bundle self-mounts. There is no
// exported `run` (that was the UI Kit 1 contract and the cause of the
// live failure).
ForgeReconciler.render(<App />);
