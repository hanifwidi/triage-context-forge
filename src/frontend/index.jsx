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
 * Phase 1: the live Jira read is not wired yet, so the panel first
 * reports that and offers a clearly labelled sample preview. The sample
 * data is fictional and is never presented as real Jira data.
 * TODO(PHASE 2): remove the sample preview once the live read works.
 */

import ForgeUI, {
  render,
  Fragment,
  Text,
  Section,
  Button,
  Heading,
  Table,
  Row,
  Cell,
  useState,
  useEffect,
  useProductContext,
} from '@forge/ui';
import { invoke } from '@forge/bridge';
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
  }, []);

  const triage = result && result.ok ? result.triage : null;
  const triageContext = result && result.ok ? result.context : null;

  return (
    <Fragment>
      <Heading size="medium">Triage Context</Heading>

      {loading && <Text>Loading triage context…</Text>}

      {!loading && result && !result.ok && (
        <Fragment>
          <Section>
            <Text>{result.message}</Text>
          </Section>
          {result.error === 'LIVE_JIRA_READ_NOT_WIRED' && (
            <Section>
              <Text>
                Live data is not connected yet. You can preview the panel
                with sample data in the meantime.
              </Text>
              <Button
                text="Preview with sample issue"
                onClick={async () => load({ issue: SAMPLE_ISSUE }, true)}
              />
            </Section>
          )}
        </Fragment>
      )}

      {!loading && triage && (
        <Fragment>
          {isSample && (
            <Section>
              <Text>
                Sample data — this is not real Jira data. The live Jira
                read is not connected yet.
              </Text>
            </Section>
          )}

          <Section>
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
          </Section>

          <Section>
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
          </Section>

          <Section>
            <Heading size="small">Linked goals</Heading>
            {triageContext && triageContext.goals.length === 0 ? (
              <Text>No goals linked to this issue.</Text>
            ) : (
              triageContext &&
              triageContext.goals.map((goal, index) => (
                <Text key={`goal-${index}`}>• {goal.id}</Text>
              ))
            )}
          </Section>

          <Section>
            <Heading size="small">Recent decisions</Heading>
            {triageContext && triageContext.comments.length === 0 ? (
              <Text>No recent comments found for this issue.</Text>
            ) : (
              triageContext &&
              triageContext.comments.map((comment, index) => (
                <Text key={`comment-${index}`}>• {comment.id}</Text>
              ))
            )}
          </Section>

          <Section>
            <Text>
              Ask the Triage Context Agent in Rovo Chat for a
              conversational triage of this issue.
            </Text>
          </Section>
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
