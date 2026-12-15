import {ReportAction} from '../reports/Reports';
import { Comments } from '../comments/Comments';
import { Metrics } from '../engagement/Metrics';
import { TryLive } from '../engagement/TryLive';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import type { AuthController } from '../auth/controller';
import { RepositoryPanel } from '../repositories/RepositoryPanel';
import { ProjectContent } from './ProjectContent';
import { feedDestination } from './navigation';
import type { ListedProject, ProjectGateway } from './queries';
interface DetailProps {
  readonly auth: AuthController;
  readonly gateway: ProjectGateway | null;
}
type DetailLoad = {
  readonly kind: 'loading';
} | {
  readonly kind: 'error';
} | {
  readonly kind: 'missing';
} | {
  readonly kind: 'ready';
  readonly project: ListedProject;
};
export function ProjectDetail({ auth, gateway }: DetailProps) {
  const { id = '' } = useParams();
  const location = useLocation();
  const account = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const [load, setLoad] = useState<DetailLoad>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [checking,setChecking]=useState(false);
  const [metadataVersion,setMetadataVersion]=useState(0);
  useEffect(() => {
    if (!gateway)
      return;
    const controller = new AbortController();
    void gateway.detail(id, controller.signal).then(project => {
      if (!controller.signal.aborted){setLoad(project ? { kind: 'ready', project } : { kind: 'missing' });setChecking(false);setMetadataVersion(value=>value+1);}
    }, () => {
      if (!controller.signal.aborted){setLoad({ kind: 'error' });setChecking(false);}
    });
    const refresh = (): void => { setChecking(true); setAttempt(v => v + 1); };
    const visible = (): void => {
      if (document.visibilityState === 'visible')
        refresh();
    };
    const unsub = auth.subscribe(refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => { controller.abort(); unsub(); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [gateway, id, auth, attempt]);
  const back = <Link className="text-link" to={feedDestination(location.state)}>← Back to projects</Link>;
  if (!gateway)
    return <div>{back}<h1>Project unavailable</h1><p>Project data is unavailable in this environment.</p></div>;
  if (load.kind === 'loading')
    return <div>{back}<p role="status">Loading project…</p></div>;
  if (load.kind === 'error')
    return <div>{back}<h1>Project unavailable</h1><p role="alert">The project could not be loaded.</p><button className="button button-secondary" onClick={() => { setAttempt(v => v + 1); }}>Try again</button></div>;
  if (load.kind === 'missing')
    return <div>{back}<h1>Project unavailable</h1><p>This project is private or no longer available.</p><Link className="text-link" to="/submit">View my saved projects</Link></div>;
  if(load.project.projectId!==id)return <div>{back}<p role="status">Loading project…</p></div>;
  const member = account.kind === 'account' && account.account.status === 'active';
  const owner = account.kind === 'account' && account.account.status === 'active' && account.account.profile.githubId === load.project.makerGithubId;
  const actorKey = account.kind === 'account' ? account.account.status + (account.account.status === 'active' ? account.account.profile.githubId : '') : account.kind;
  return <div>{back}{checking&&<p role="status">Rechecking project…</p>}<div hidden={checking}><ProjectContent project={load.project} gateway={gateway} tryLive={<TryLive key={id+actorKey} projectId={id} href={load.project.liveUrl} gateway={gateway} eligible={member&&!owner} className="button button-primary"/>} repository={<RepositoryPanel key={id} projectId={id} gateway={gateway} revalidation={metadataVersion} withheld={load.project.repositoryUrl===''} active={account.kind==='account'&&account.account.status==='active'}/>}/><ReportAction key={id+actorKey} type="project" id={id}/><Metrics key={`metrics-${id}-${actorKey}`} projectId={id} gateway={gateway} member={member} owner={owner}/><Comments key={`comments-${id}-${actorKey}-${location.search}`} threadId={new URLSearchParams(location.search).get('thread')} projectId={id} gateway={gateway} member={member} makerUsername={load.project.makerGithubUsername}/>{account.kind === 'account' && account.account.status === 'active' && account.account.profile.githubId === load.project.makerGithubId && <Link className="button button-secondary" to={`/p/${id}/edit`}>Edit project</Link>}</div></div>;
}
