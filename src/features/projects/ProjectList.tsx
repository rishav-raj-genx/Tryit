import { TryLive } from '../engagement/TryLive';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router';
import type { AuthController } from '../auth/controller';
import { SignedImage } from './ProjectContent';
import { recallFeed, rememberFeed } from './navigation';
import type { Cursor, ListedProject, ProjectGateway } from './queries';
interface ListProps {
  readonly gateway: ProjectGateway | null;
  readonly auth: AuthController;
  readonly maker?: string;
  readonly q?: string;
  readonly tag?: string;
}
interface ReturnPosition { readonly scroll: number; readonly focus: string | null }
type Load = {
  readonly kind: 'loading';
} | {
  readonly kind: 'error';
} | {
  readonly kind: 'ready';
  readonly rows: readonly ListedProject[];
  readonly next: Cursor | null;
  readonly snapshot: Cursor | null;
};
export function ProjectList({ gateway, auth, maker, q = '', tag = '' }: ListProps) {
  const account = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const location = useLocation();
  const key = location.pathname + location.search;
  const initial = recallFeed(key);
  const [pages, setPages] = useState(initial?.pages ?? 1);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const refreshing = useRef(false);
  const position = useRef<ReturnPosition | null>(null);
  useLayoutEffect(() => {
    if (load.kind !== 'ready' || !position.current) return;
    const saved = position.current;
    position.current = null;
    window.scrollTo(0, saved.scroll);
    refreshing.current = false;
    if (saved.focus) document.getElementById(saved.focus)?.focus({ preventScroll: true });
  }, [load]);
  useEffect(() => {
    if (!gateway)
      return;
    const api: ProjectGateway = gateway;
    const controller = new AbortController();
    const previous = recallFeed(key);
    refreshing.current = true;
    async function fetchPages(): Promise<void> {
      try {
        let cursor: Cursor | null = null;
        let snapshot = previous?.snapshot ?? null;
        const rows: ListedProject[] = [];
        for (let page = 0; page < pages; page += 1) {
          const result = await api.search({ q, tag, makerGithubId: maker ?? null, cursor, snapshot, limit: 10 }, controller.signal);
          snapshot = result.snapshot;
          rows.push(...result.projects);
          cursor = result.nextCursor;
          if (!cursor)
            break;
        }
        if (controller.signal.aborted)
          return;
        const unique = [...new Map(rows.map(row => [row.projectId, row])).values()];
        const saved = recallFeed(key);
        position.current = { scroll: saved?.scroll ?? 0, focus: saved?.focus ?? null };
        rememberFeed(key, { pages, snapshot, scroll: saved?.scroll ?? 0, focus: saved?.focus ?? null });
        setLoad({ kind: 'ready', rows: unique, next: cursor, snapshot });
        setBusy(false);
      }
      catch {
        if (!controller.signal.aborted) {
          refreshing.current = false;
          setLoad({ kind: 'error' });
          setBusy(false);
        }
      }
    }
    const refresh = (): void => { const saved = recallFeed(key); if(!refreshing.current)rememberFeed(key, { pages, snapshot: saved?.snapshot ?? null, scroll: window.scrollY, focus: saved?.focus ?? null });
      refreshing.current = true; setLoad({ kind: 'loading' }); setBusy(true); setAttempt(v => v + 1); };
    const visible = (): void => {
      if (document.visibilityState === 'visible')
        refresh();
    };
    const unsubscribe = auth.subscribe(refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    void fetchPages();
    return () => { controller.abort(); unsubscribe(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [gateway, auth, key, maker, q, tag, pages, attempt]);
  if (!gateway)
    return <p role="status">Project data is unavailable in this environment.</p>;
  if (load.kind === 'loading')
    return <p role="status">Loading projects…</p>;
  if (load.kind === 'error')
    return <div role="alert"><p>Projects could not be loaded.</p><button className="button button-secondary" onClick={() => { setBusy(true); setAttempt(v => v + 1); }}>Try again</button></div>;
  const remember = (focus: string): void => { rememberFeed(key, { pages, snapshot: load.snapshot, scroll: window.scrollY, focus }); };
  if (!load.rows.length)
    return <div className="empty-state" role="status"><h3>{q || tag ? 'No matching projects' : maker ? 'No published projects' : 'No projects yet'}</h3><p>{q || tag ? 'Try another title or tech tag.' : 'Projects will appear as makers share them.'}</p></div>;
  return <><button className="text-link" onClick={() => { rememberFeed(key, { pages: 1, snapshot: null, scroll: 0, focus: null }); setPages(1); setBusy(true); setLoad({ kind: 'loading' }); setAttempt(v => v + 1); }}>Refresh recent projects</button><ol className="project-feed">{load.rows.map(project => <li key={project.projectId}><article className="project-card">
    {project.images[0] && <SignedImage gateway={gateway} image={project.images[0]} variant="thumbnail"/>}<div className="project-card-copy"><h3><Link id={`project-${project.projectId}`} to={`/p/${project.projectId}`} state={{ fromFeed: key }} onClick={() => { remember(`project-${project.projectId}`); }}>{project.title}</Link></h3><p>{project.tagline}</p><p className="project-maker"><Link to={`/u/${project.makerGithubId}`}>{project.makerDisplayName}</Link> <span>@{project.makerGithubUsername}</span></p><ul className="tech-tags" aria-label={`${project.title} tech tags`}>{project.tags.map(value => <li key={value}>{value}</li>)}</ul>{project.repositoryUrl && <div className="card-repository"><a href={project.repositorySummary?.canonicalUrl ?? project.repositoryUrl} target="_blank" rel="noopener noreferrer">{project.repositorySummary ? `★ ${project.repositorySummary.stars.toLocaleString()} GitHub ${project.repositorySummary.stars === 1 ? 'star' : 'stars'} · Star on GitHub` : 'View on GitHub · Stars unavailable'} <span aria-hidden="true">↗</span></a>{project.repositorySummary && <span>{project.repositorySummary.stale ? 'Stale' : 'Cached'} · checked <time dateTime={project.repositorySummary.checkedAt}>{new Date(project.repositorySummary.checkedAt).toLocaleDateString('en-IN')}</time></span>}</div>}</div>
    <TryLive id={`demo-${project.projectId}`} className="button button-secondary card-demo" href={project.liveUrl} projectId={project.projectId} gateway={gateway} eligible={account.kind==='account'&&account.account.status==='active'&&account.account.profile.githubId!==project.makerGithubId} onActivate={() => { remember(`demo-${project.projectId}`); }}/></article></li>)}</ol>
  {load.next && <button className="button button-secondary" disabled={busy} onClick={() => { remember('load-more-projects'); setBusy(true); setPages(v => v + 1); }} id="load-more-projects">{busy ? 'Loading…' : 'Load more projects'}</button>}</>;
}
