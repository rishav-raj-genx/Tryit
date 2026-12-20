import { lazy, Suspense, type SyntheticEvent, useRef, useState } from 'react';
import { useLocation, useSearchParams, Link } from 'react-router';
import { SearchField } from '../components/SearchField';
import { ProjectList } from '../features/projects/ProjectList';
import type { AuthController } from '../features/auth/controller';
import type { ProjectGateway } from '../features/projects/queries';
interface SearchDraft {
  readonly source: string;
  readonly q: string;
  readonly tag: string;
}
const ProjectsBoard = lazy(() => import('../features/rankings/ProjectsBoard'));
export function FeedPage({ auth, gateway }: {
  readonly auth: AuthController;
  readonly gateway: ProjectGateway | null;
}) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const top = params.get('sort') === 'top';
  const q = Array.from((params.get('q') ?? '').trim()).slice(0, 120).join('');
  const tag = Array.from((params.get('tag') ?? '').trim().toLowerCase()).slice(0, 24).join('');
  const source = q + '\n' + tag;
  const [draft, setDraft] = useState<SearchDraft>({ source, q, tag });
  const search = useRef<HTMLFormElement>(null);
  if (draft.source !== source)
    setDraft({ source, q, tag });
  function submit(event: SyntheticEvent<HTMLFormElement>): void { event.preventDefault(); setParams({ ...draft.q.trim() ? { q: draft.q.trim() } : {}, ...draft.tag.trim() ? { tag: draft.tag.trim().toLowerCase() } : {} }); }
  return <><div className="page-heading"><p className="eyebrow">Find something to try</p><h1>Projects</h1><p>Explore what people are making. Try a project, then share what could be better.</p><Link className="button button-primary publish-link" to="/submit">Publish a project</Link></div>
  <nav className="ranking-tabs" aria-label="Project order"><Link to="/" aria-current={!top ? 'page' : undefined}>Recent</Link><Link to="/?sort=top" aria-current={top ? 'page' : undefined}>Top</Link></nav>
  {top ? <Suspense fallback={<p role="status">Loading rankings…</p>}><ProjectsBoard auth={auth} gateway={gateway} embedded/></Suspense> : <>
  <form className="search-form" aria-label="Find projects" role="search" onSubmit={submit} ref={search}><SearchField value={draft.q} onChange={event => { setDraft({ ...draft, q: event.currentTarget.value }); }}/><div className="field"><label htmlFor="project-tag">Tech tag</label><input id="project-tag" value={draft.tag} onChange={event => { setDraft({ ...draft, tag: event.currentTarget.value }); }} placeholder="e.g. typescript"/></div><button className="button button-primary" type="submit">Search</button></form>
  {(q || tag) && <button className="button button-secondary" onClick={() => { setParams({}); search.current?.querySelector('input')?.focus(); }}>Clear search</button>}
  <section className="feed-section" aria-labelledby="feed-title"><div className="section-heading"><h2 id="feed-title">{q || tag ? 'Search results' : 'Recent projects'}</h2><span className="section-note">New · newest first</span></div><ProjectList key={location.search} auth={auth} gateway={gateway} q={q} tag={tag}/></section>
  </>}
  </>;
}
