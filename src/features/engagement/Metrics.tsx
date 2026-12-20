import { Link, useLocation } from 'react-router';
import { useParticipationBlocked } from '../operations/context';
import { useEffect, useRef, useState } from 'react';
import { VoteController, type VoteState } from './controller';
import { engagementEvent, type EngagementGateway } from './contracts';
interface MetricsProps { readonly projectId: string; readonly gateway: EngagementGateway; readonly member: boolean; readonly owner: boolean }
function dateTime(value: string): string { return new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }); }
export function Metrics({ projectId, gateway, member, owner }: MetricsProps) {
  const location = useLocation();
  const participationBlocked = useParticipationBlocked();
  const control = useRef<VoteController | null>(null);
  const [state, setState] = useState<VoteState>({ data: null, on: false, votes: null, busy: false, issue: 'none' });
  useEffect(() => {
    const controller = new VoteController({ projectId, gateway, member, requestId: () => crypto.randomUUID() });
    control.current = controller;
    const unsubscribe = controller.subscribe(() => { setState(controller.snapshot()); });
    const refresh = (): void => { void controller.refresh(); };
    const visible = (): void => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh); window.addEventListener(engagementEvent(projectId), refresh); document.addEventListener('visibilitychange', visible);
    refresh();
    return () => { controller.dispose(); unsubscribe(); window.removeEventListener('focus', refresh); window.removeEventListener(engagementEvent(projectId), refresh); document.removeEventListener('visibilitychange', visible); };
  }, [projectId, gateway, member]);
  const issue = state.issue === 'paused' ? 'New upvotes are temporarily paused. You can still undo an existing upvote.' : state.issue === 'uncertain' ? 'The vote response could not be confirmed. Retry the same request to reconcile.'
    : state.issue === 'conflict' ? 'Your vote changed in another tab. The current state is shown; review before voting again.'
    : state.issue === 'denied' ? 'Voting is unavailable for this account or project.'
    : state.issue === 'load' ? 'Engagement could not be loaded.' : '';
  const clicks = state.data?.clicks;
  return <section className="engagement" aria-label="Project engagement">
    <h2>Community evidence</h2>
    {state.votes !== null ? <p><strong>{state.votes} {state.votes === 1 ? 'upvote' : 'upvotes'}</strong>{state.busy && ' · pending'}</p> : <p role="status">{issue ? 'Count unavailable.' : 'Loading engagement…'}</p>}
    {state.data && <p><strong>{state.data.feedbackContributors} distinct feedback {state.data.feedbackContributors === 1 ? 'contributor' : 'contributors'}</strong></p>}
    <p className="metric-definition">Feedback contributors are active non-owner authors of visible, undeleted feedback or replies with visible parents. Each account counts once. Click and feedback audiences are separate.</p>
    <button type="button" className="button button-secondary" aria-pressed={state.on} disabled={!member || owner || (participationBlocked && !state.on) || state.data?.ownVote === null || !state.data || state.issue === 'uncertain' || state.issue === 'denied'} onClick={() => { control.current?.toggle(); }}>{state.on ? 'Undo upvote' : 'Upvote'}</button>
    {!member && <p><Link to={`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`}>Sign in with GitHub</Link> to upvote. Try live is available to everyone.</p>}
    {owner && <p>You cannot upvote your own project.</p>}
    <p className="metric-definition">Upvotes count distinct active non-owner accounts with a current, valid vote on this visible project.</p>
    {state.data && <p className="metric-definition">Since first publication <time dateTime={state.data.publishedAt}>{dateTime(state.data.publishedAt)}</time>. Updated <time dateTime={state.data.asOf}>{dateTime(state.data.asOf)}</time> IST. Counts can change after removal or account restrictions.</p>}
    <p role="status" aria-live="polite" aria-atomic="true">{state.busy ? 'Saving your upvote…' : !issue && state.data ? `${String(state.data.votes)} ${state.data.votes === 1 ? 'upvote' : 'upvotes'}. ${state.data.ownVote ? `Your vote is ${state.data.ownVote.on ? 'on' : 'off'}.` : 'Votes are current.'} ${String(state.data.feedbackContributors)} distinct feedback ${state.data.feedbackContributors === 1 ? 'contributor' : 'contributors'}.` : ''}</p>
    {issue && <p role="alert">{issue}</p>}
    {(state.issue === 'load' || state.issue === 'uncertain') && <button className="button button-secondary" onClick={() => { void control.current?.retry(); }} disabled={state.busy}>{state.issue === 'uncertain' ? 'Retry same vote' : 'Retry engagement'}</button>}
    {clicks && <div className="maker-metrics"><h3>Maker-only Try live evidence</h3><p><strong>{clicks.accounts} {clicks.accounts === 1 ? 'account that' : 'accounts that'} clicked Try live</strong></p><p>One first intentional click per active non-owner account for this project's lifetime. Guests, your tests and invalid or removed accounts add zero. A click proves neither an external visit nor a signup. Do not add this audience to feedback contributors.</p>
      {clicks.firstDate && <p>First eligible click date: {clicks.firstDate}. Latest eligible first-click date: {clicks.lastDate}. Dates use Asia/Kolkata.</p>}
      {clicks.dates.length > 0 && <details><summary>First-click dates · latest 31 dates</summary><ul>{clicks.dates.map(day => <li key={day.date}><time dateTime={day.date}>{day.date}</time>: {day.accounts} {day.accounts === 1 ? 'account' : 'accounts'}</li>)}</ul>{clicks.moreDates && <p>Earlier dates are included in the lifetime total.</p>}</details>}
    </div>}
  </section>;
}
