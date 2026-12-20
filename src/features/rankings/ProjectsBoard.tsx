import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { AuthController } from '../auth/controller';
import { formatTime } from './time';
import { AwardCard, TierLabel } from '../recognition/Labels';
import type { MakerBoard } from './makers';
import { rankingPeriod, type ProjectBoard, type RankingInput, type RankingPeriod, type RankingsGateway } from './contracts';

interface BoardProps {
  readonly gateway: RankingsGateway | null;
  readonly auth: AuthController;
  readonly embedded?: boolean;
}
type Load = { readonly source: string } & ({ readonly kind: 'loading' } | { readonly kind: 'error' } | { readonly kind: 'ready'; readonly board: ProjectBoard | MakerBoard });
function numberParam(value: string | null, maximum: number): number | null {
  if (value === null) return 0;
  if (!/^\d{1,4}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed <= maximum ? parsed : null;
}
export default function ProjectsBoard({ gateway, auth, embedded = false }: BoardProps) {
  const [params] = useSearchParams();
  const period = params.get('period') ?? 'week';
  const makers = !embedded && params.get('board') === 'makers';
  const offset = numberParam(params.get('ago'), 1200);
  const page = numberParam(params.get('page'), 4999);
  if (!rankingPeriod(period) || offset === null || page === null) return <div role="alert"><p>This ranking period or page is invalid.</p><Link to={embedded ? '/?sort=top' : '/leaderboard'}>View this week</Link></div>;
  return <BoardView gateway={gateway} auth={auth} embedded={embedded} makers={makers} input={{ period, offset, page }}/>;
}
interface ViewProps extends BoardProps { readonly input: RankingInput; readonly makers: boolean }
function BoardView({ gateway, auth, embedded, input, makers }: ViewProps) {
  const { period, offset, page } = input;
  const source = `${String(makers)}:${period}:${String(offset)}:${String(page)}`;
  const [result, setLoad] = useState<Load>({ kind: 'loading', source });
  const load: Load = result.source === source ? result : { kind: 'loading', source };
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!gateway) return;
    const controller = new AbortController();
    const refresh = (): void => { controller.abort(); setLoad({ kind: 'loading', source }); setAttempt(value => value + 1); };
    const visible = (): void => { if (document.visibilityState === 'visible') refresh(); };
    const unsubscribe = auth.subscribe(refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    async function fetchBoard(): Promise<void> {
      if (!gateway) return;
      try {
        const board = await (makers ? gateway.makers({ period, offset, page }, controller.signal) : gateway.rankings({ period, offset, page }, controller.signal));
        if (!controller.signal.aborted) setLoad({ kind: 'ready', board, source });
      } catch {
        if (!controller.signal.aborted) setLoad({ kind: 'error', source });
      }
    }
    void fetchBoard();
    return () => { controller.abort(); unsubscribe(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [gateway, auth, period, offset, page, attempt, source, makers]);
  function destination(kind: RankingPeriod, ago: number, targetPage = 0): string {
    const query = new URLSearchParams(embedded ? { sort: 'top' } : {});
    query.set('period', kind);
    if (makers) query.set('board', 'makers');
    if (ago) query.set('ago', String(ago));
    if (targetPage) query.set('page', String(targetPage));
    return `${embedded ? '/' : '/leaderboard'}?${query.toString()}`;
  }
  const retry = (): void => { setLoad({ kind: 'loading', source }); setAttempt(value => value + 1); };
  return <section className="rankings" aria-labelledby="rankings-title">
    {embedded ? <h2 id="rankings-title">Top projects</h2> : <><p className="eyebrow">Projects, supported by people</p><h1 id="rankings-title">{makers ? 'Maker rankings' : 'Project rankings'}</h1></>}
    {!embedded && <nav className="ranking-tabs" aria-label="Ranking boards"><Link to="/leaderboard" aria-current={!makers ? 'page' : undefined}>Projects</Link><Link to="/leaderboard?board=makers" aria-current={makers ? 'page' : undefined}>Makers</Link></nav>}
    <p>{makers ? 'The five highest-ranked eligible projects for each maker contribute their union of distinct supporters. Each person counts once, even across several projects.' : 'A project competes in the week, month and year of its first publication. Distinct eligible non-owner upvotes decide the order.'}</p>
    <nav className="ranking-tabs" aria-label="Ranking periods">{(['week', 'month', 'year'] as const).map(kind => <Link key={kind} to={destination(kind, 0)} aria-current={period === kind ? 'page' : undefined}>{kind === 'week' ? 'Week' : kind === 'month' ? 'Month' : 'Year'}</Link>)}</nav>
    {!gateway ? <p role="status">Rankings are unavailable in this environment.</p> : load.kind === 'loading' ? <p role="status">Loading project rankings…</p> : load.kind === 'error' ? <div role="alert"><p>Rankings could not be loaded. Try again for current results.</p><button className="button button-secondary" onClick={retry}>Try again</button></div> : <>
      <div className="ranking-period"><p><strong>{load.board.period.closed ? 'Closed period' : 'Provisional · current period'}</strong></p>
        <p><time dateTime={load.board.period.startsAt}>{formatTime(load.board.period.startsAt)}</time> to <time dateTime={load.board.period.endsAt}>{formatTime(load.board.period.endsAt)}</time><br/>Asia/Kolkata (IST) · start included, end excluded</p>
        <p>Last refreshed <time dateTime={load.board.asOf}>{formatTime(load.board.asOf, true)} IST</time></p>
        <div className="actions">{load.board.period.previous !== null && <Link className="button button-secondary" to={destination(period, load.board.period.previous)}>Previous {period}</Link>}
          {load.board.period.next !== null && <><Link className="button button-secondary" to={destination(period, load.board.period.next)}>Next {period}</Link><Link className="button button-secondary" to={destination(period, 0)}>Current {period}</Link></>}
          <button className="button button-secondary" onClick={retry}>Refresh rankings</button></div>
      </div>
      <p className="ranking-note">Scoring v1. Results are re-evaluated after withdrawals, account restrictions and moderation corrections, including closed periods. GitHub stars do not affect ranks.</p>
      {!('makers' in load.board) && period === 'year' && load.board.winner && <div className="year-winner"><h2>{load.board.period.closed ? 'Year winner' : 'Year leader · provisional'}</h2><p><Link to={`/p/${load.board.winner.projectId}`}>{load.board.winner.title}</Link> · {load.board.winner.votes} eligible upvotes. A board win does not by itself earn a Winner badge.</p></div>}
      {'makers' in load.board ? <>
      <p role="status">{load.board.total} scored makers</p><h2 className="sr-only">Ranked makers</h2>
      {!load.board.total ? <div className="empty-state"><h3>No scored makers in this period</h3><p>Only makers with eligible supporters on projects first published in these dates can rank.</p></div> : <ol className="ranking-list" start={load.board.makers[0]?.rank}>{load.board.makers.map(maker => <li key={maker.makerGithubId} value={maker.rank}><article className="ranking-row"><div><h3><Link to={`/u/${maker.makerGithubId}`}>{maker.makerDisplayName}</Link> <span>@{maker.makerGithubUsername}</span></h3><TierLabel value={maker.tier}/><p>{maker.supporters} distinct supporters across {maker.projects.length} selected projects; {maker.fiveSupportProjects} have at least five supporters. Shared supporters count once.</p><ol aria-label={maker.makerDisplayName + ' selected projects'}>{maker.projects.map(project => <li key={project.projectId}><Link to={`/p/${project.projectId}`}>{project.title}</Link> · {project.votes} eligible upvotes</li>)}</ol></div></article></li>)}</ol>}
      </> : <>
      <p role="status">{load.board.total} scored {load.board.total === 1 ? 'project' : 'projects'}</p>
      <h2 className="sr-only">Ranked projects</h2>
      {load.board.award && <AwardCard award={load.board.award}/>}
      {!load.board.total ? <div className="empty-state"><h3>No scored projects in this period</h3><p>Projects must first be published in these dates and have at least one eligible upvote. There is no winner for an empty board.</p></div> : !load.board.projects.length ? <div className="empty-state"><h3>No projects on this page</h3><Link to={destination(period, offset)}>Back to the first page</Link></div> : <ol className="ranking-list" start={load.board.projects[0]?.rank}>{load.board.projects.map(row => <li key={row.projectId} value={row.rank}><article className="ranking-row"><div><h3><Link to={`/p/${row.projectId}`}>{row.title}</Link></h3><p>{row.tagline}</p><p className="project-maker"><Link to={`/u/${row.makerGithubId}`}>{row.makerDisplayName}</Link> <span>@{row.makerGithubUsername}</span></p><p>First published <time dateTime={row.firstPublishedAt}>{formatTime(row.firstPublishedAt)} IST</time></p></div><p className="ranking-votes"><strong>{row.votes}</strong> eligible {row.votes === 1 ? 'upvote' : 'upvotes'}</p></article></li>)}</ol>}
      </>}
      <div className="actions">{page > 0 && <Link className="button button-secondary" to={destination(period, offset, page - 1)}>Previous page</Link>}{load.board.nextPage !== null && <Link className="button button-secondary" to={destination(period, offset, load.board.nextPage)}>Next page</Link>}</div>
    </>}
  </section>;
}
