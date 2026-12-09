/**
 * Triage Context issue panel (UI Kit, rendered natively in Jira).
 *
 * The panel shows, for the open issue:
 *   - the triage recommendation (priority, assignee, next steps), each
 *     with its reason, from the deterministic rules in triage.js;
 *   - the risk signals behind the recommendation;
 *   - linked goals, assignee workload and recent decisions from the
 *     Teamwork Graph context (empty in phase 1, live in phase 2).
 *
 * The panel works fully WITHOUT Rovo: the recommendation is computed by
 * the resolver, not by an LLM. Rovo Chat is mentioned only as a hint;
 * there is no supported bridge call to open Rovo Chat from a panel, so
 * no button pretends to do that.
 *
 * The default import MUST be named `React`: the Forge bundler compiles
 * JSX with the pragma `React.createElement`, and @forge/ui's default
 * export is `{ createElement }`. Naming it anything else (e.g. ForgeUI)
 * leaves `React` undefined and the panel never renders.
 *
 * There is NO `Section` component in @forge/ui 1.11.4 (only
 * `SectionMessage`, which is a styled message, not a container). Do NOT
 * re-add a `Section` import: it resolves to `undefined`, so every
 * `<Section>` becomes an element with `type: undefined` and the
 * reconciler throws "Unexpected child type: object" the first time the
 * panel renders triage content. Grouping uses `Fragment` instead.
 * (The newer UI Kit, @forge/react, does have a `Section` component —
 * that is a migration, not a one-line import fix.)
 *
 * Phase 1: the live Jira read is not wired yet, so the panel first
 * reports that and offers a clearly labelled sample preview. The sample
 * data is fictional and is never presented as real Jira data.
 * TODO(PHASE 2): remove the sample preview once the live read works.
 */

import React, {
  render,
  Fragment,
  Text,
  Button,
  Heading,
  Table,
  Row,
  Cell,
  useState,
  useEffect,
  useProductContext,
} from '@forge/ui';
import sampleIssue from '../sample-issue';

const { SAMPLE_ISSUE } = sampleIssue;

/**
 * Read the open issue id from the panel context. Verified shape from the
 * installed @forge/ui 1.11.4 types: the issue lives in
 * `context.platformContext` as a JiraContext, with `issueKey` (string)
 * and `issueId` (number). The key is preferred because the Jira REST API
 * accepts it directly. A fallback for `extensionContext.issueId` is kept
 * so an unexpected shape degrades to a clear error instead of a crash.
 */
function issueIdFromContext(context) {
  if (!context) return null;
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

  const load = async (payload, sample) => {
    setLoading(true);
    try {
      // @forge/bridge is imported lazily on purpose: its invoke module
      // calls getCallBridge() at import time and throws
      // ("Unable to establish a connection with the Custom UI bridge")
      // if the bridge has not been injected yet. A top-level static
      // import therefore kills the whole panel before it can render
      // (Jira shows only skeleton bars and the resolver is never called).
      // Importing it here, after the worker is running, defers that
      // check to call time.
      const { invoke } = await import('@forge/bridge');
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
    }
    setLoading(false);
  };

  useEffect(() => {
    if (issueId) {
      // Return load()'s promise on purpose: the UI Kit runtime awaits
      // the effect callback (see @forge/ui backend-runtime, changeEffect
      // case), which keeps the side-effects queue enabled for the whole
      // async load. Without the return, load() runs fire-and-forget:
      // the synchronous setLoading(true) at its start enqueues an
      // action effect whose resolution DISABLES the queue, and the later
      // async setResult()/setLoading(false) then throw
      // "dispatch must be called inside of an event handler...".
      // (The Button onClick below already returns load()'s promise for
      // the same reason.)
      return load({ issueId }, false);
    } else {
      setLoading(false);
      setResult({
        ok: false,
        error: 'NO_ISSUE_ID',
        message:
          'Could not determine the open issue. Open this panel from a Jira issue.',
      });
    }
  }, []);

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
                text="Preview with sample issue"
                onClick={async () => load({ issue: SAMPLE_ISSUE }, true)}
              />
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
              <Table>
                <Row>
                  <Cell>
                    <Text>Signal</Text>
                  </Cell>
                  <Cell>
                    <Text>Detail</Text>
                  </Cell>
                </Row>
                {triage.signals.map((signal) => (
                  <Row key={signal.id}>
                    <Cell>
                      <Text>{signal.label}</Text>
                    </Cell>
                    <Cell>
                      <Text>{signal.detail}</Text>
                    </Cell>
                  </Row>
                ))}
              </Table>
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

export const run = render(
  <Fragment>
    <App />
  </Fragment>
);
