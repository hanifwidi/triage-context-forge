/**
 * Triage Context issue panel (UI Kit 2, @forge/react).
 *
 * The panel shows, for the open issue:
 *   - the triage recommendation (priority, assignee, next steps), each
 *     with its reason, from the deterministic rules in triage.js;
 *   - the risk signals behind the recommendation;
 *   - linked goals and recent comments from the Teamwork Graph
 *     context (empty in phase 1, live in phase 2).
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
 * Phase 1: the live Jira read is not wired yet, so the panel first
 * reports that and offers a clearly labelled sample preview. The sample
 * data is fictional and is never presented as real Jira data.
 * TODO(PHASE 2): remove the sample preview once the live read works.
 */

import React, { useCallback, useEffect, useState, Fragment } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import sampleIssue from '../sample-issue';

const { SAMPLE_ISSUE } = sampleIssue;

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
  const [isSample, setIsSample] = useState(false);

  const load = useCallback(async (payload, sample) => {
    setLoading(true);
    try {
      const response = await invoke('getTriageContext', payload);
      setResult(response);
      setIsSample(Boolean(sample));
    } catch (error) {
      setResult({
        ok: false,
        error: 'INVOKE_FAILED',
        message: 'Could not load the triage context. Please try again.',
      });
      setIsSample(false);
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
      load({ issueId }, false);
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

  return (
    <Fragment>
      <Heading size="medium">Triage Context</Heading>

      {loading && <Text>Loading triage context…</Text>}

      {!loading && result && !result.ok && (
        <Fragment>
          <Fragment>
            <Text>{result.message}</Text>
          </Fragment>
          {result.error === 'LIVE_JIRA_READ_NOT_WIRED' && (
            <Fragment>
              <Text>
                Live data is not connected yet. You can preview the panel
                with sample data in the meantime.
              </Text>
              <Button
                onClick={async () => load({ issue: SAMPLE_ISSUE }, true)}
              >
                Preview with sample issue
              </Button>
            </Fragment>
          )}
        </Fragment>
      )}

      {!loading && triage && (
        <Fragment>
          {isSample && (
            <Fragment>
              <Text>
                Sample data — this is not real Jira data. The live Jira
                read is not connected yet.
              </Text>
            </Fragment>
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
            <Text>
              Assignee: {triage.assignee.displayName || 'Unassigned'} —{' '}
              {triage.assignee.action === 'keep'
                ? 'keep the current assignee.'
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
            {triageContext && triageContext.goals.length === 0 ? (
              <Text>No goals linked to this issue.</Text>
            ) : (
              triageContext &&
              triageContext.goals.map((goal, index) => (
                <Text key={`goal-${index}`}>• {goal.id}</Text>
              ))
            )}
          </Fragment>

          <Fragment>
            <Heading size="small">Recent decisions</Heading>
            {triageContext && triageContext.comments.length === 0 ? (
              <Text>No recent comments found for this issue.</Text>
            ) : (
              triageContext &&
              triageContext.comments.map((comment, index) => (
                <Text key={`comment-${index}`}>• {comment.id}</Text>
              ))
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
