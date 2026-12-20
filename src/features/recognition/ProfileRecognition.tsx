import { useEffect, useState } from 'react';
import type { AuthController } from '../auth/controller';
import { tierName, type MakerRecognition, type RecognitionGateway, type TierProgress } from './contracts';
import { AwardCard, TierLabel } from './Labels';
import { formatTime } from '../rankings/time';
interface Props { readonly githubId: string; readonly isOwner: boolean; readonly gateway: RecognitionGateway | null; readonly auth: AuthController }
type Load = { readonly source: string } & ({ readonly kind: 'loading' } | { readonly kind: 'error' } | { readonly kind: 'ready'; readonly value: MakerRecognition | null });
export default function ProfileRecognition({ githubId, isOwner, gateway, auth }: Props) {
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const source = `${githubId}:${String(isOwner)}:${String(page)}`;
  const [result, setResult] = useState<Load>({ kind: 'loading', source });
  const load: Load = result.source === source ? result : { kind: 'loading', source };
  useEffect(() => {
    if (!gateway) return;
    const request = new AbortController();
    const refresh = (): void => { request.abort(); setResult({ kind: 'loading', source }); setAttempt(value => value + 1); };
    const visible = (): void => { if (document.visibilityState === 'visible') refresh(); };
    const unsubscribe = auth.subscribe(refresh);
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', visible);
    async function read(): Promise<void> {
      if (!gateway) return;
      try { const value = await gateway.recognition(githubId, page, request.signal, isOwner); if (!request.signal.aborted) setResult({ kind: 'ready', value, source }); }
      catch { if (!request.signal.aborted) setResult({ kind: 'error', source }); }
    }
    void read();
    return () => { request.abort(); unsubscribe(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [githubId, isOwner, gateway, auth, page, source, attempt]);
  const retry = (): void => { setResult({ kind: 'loading', source }); setAttempt(value => value + 1); };
  return <section className="recognition" aria-label="Maker recognition"><h2>Recognition</h2>
    {!gateway ? <p role="status">Recognition is unavailable in this environment.</p> : load.kind === 'loading' ? <p role="status">Loading recognition…</p> : load.kind === 'error' ? <div role="alert"><p>Recognition could not be loaded.</p><button className="button button-secondary" onClick={retry}>Retry recognition</button></div> : !load.value ? <p role="status">Recognition is unavailable for this profile.</p> : <>
      <p><TierLabel value={load.value.tier}/></p><p>Tryit recognition uses current eligible projects, supporters and feedback. GitHub stars do not affect it.</p>
      <p>Last refreshed <time dateTime={load.value.asOf}>{formatTime(load.value.asOf, true)} IST</time>. Restrictions and reviewed corrections can change tiers and awards.</p>
      {isOwner && load.value.progress && <section aria-label="Your tier progress"><h3>Your tier progress</h3><p>Only you can see this progress. All requirements for a tier must be met.</p>
        <Goal value={load.value.progress.green} days={load.value.progress.days} gold={false}/><Goal value={load.value.progress.gold} days={load.value.progress.days} gold/>
      </section>}
      <h3>Period Winner badges</h3>{!load.value.totalAwards ? <p>No period Winner badges. A board leader earns a badge only after close, with at least five scored projects and 10 weekly, 25 monthly or 50 yearly eligible upvotes.</p> : <><p>{load.value.totalAwards} earned period {load.value.totalAwards === 1 ? 'badge' : 'badges'}.</p>{load.value.awards.map(award => <AwardCard key={award.type + ':' + award.startsAt} award={award}/>)}</>}
      <div className="actions">{page > 0 && <button className="button button-secondary" onClick={() => { setPage(value => value - 1); }}>Previous badges</button>}{load.value.nextPage !== null && <button className="button button-secondary" onClick={() => { if (load.value?.nextPage !== null && load.value?.nextPage !== undefined) setPage(load.value.nextPage); }}>Next badges</button>}<button className="button button-secondary" onClick={retry}>Refresh recognition</button></div>
    </>}
  </section>;
}
function Goal({ value, days, gold }: { readonly value: TierProgress; readonly days: number; readonly gold: boolean }) {
  return <div className="tier-progress"><h4>{tierName(gold ? 'gold' : 'green')}</h4><p>Each qualifying project needs at least {value.votesEach} distinct eligible upvoters and {value.feedbackEach} distinct eligible non-owner feedback authors.</p>
    <dl><div><dt>Elapsed member days</dt><dd>{days} / {value.minimumDays}</dd></div><div><dt>Qualifying projects</dt><dd>{value.projects} / {value.requiredProjects}</dd></div><div><dt>Distinct supporters across qualifying projects</dt><dd>{value.supporters} / {value.requiredSupporters}</dd></div><div><dt>Calendar publication months</dt><dd>{value.months} / {value.requiredMonths}</dd></div></dl></div>;
}
