import { useParticipationBlocked } from '../operations/context';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ProjectGateway } from '../projects/queries';
import type { RepositoryView } from './contracts';
interface RepositoryPanelProps {
  readonly projectId: string;
  readonly gateway: ProjectGateway;
  readonly active: boolean;
  readonly revalidation: number;
  readonly withheld: boolean;
}
export function RepositoryPanel({projectId,gateway,active,revalidation,withheld}:RepositoryPanelProps){
  const participationBlocked=useParticipationBlocked();
  const [view,setView]=useState<RepositoryView|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [attempt,setAttempt]=useState(0);
  const [pendingExpired,setPendingExpired]=useState(false);
  const [loadedVersion,setLoadedVersion]=useState(-1);
  const automatic=useRef(false);
  const pendingReads=useRef(0);
  const sequence=useRef(0);
  const currentVersion=useRef(revalidation);
  const refreshJob=useRef<AbortController|null>(null);
  const pendingPoll=useRef<number|null>(null);
  useEffect(()=>()=>{refreshJob.current?.abort();if(pendingPoll.current!==null)window.clearTimeout(pendingPoll.current);},[projectId,gateway]);
  useEffect(()=>{
    currentVersion.current=revalidation;
    const controller=new AbortController();
    const read=++sequence.current;
    function followPending(value:RepositoryView|null):void{
      if(pendingPoll.current!==null){window.clearTimeout(pendingPoll.current);pendingPoll.current=null;}
      setPendingExpired(value?.refreshPending===true&&pendingReads.current>=6);
      if(value?.refreshPending&&pendingReads.current<6){pendingPoll.current=window.setTimeout(()=>{pendingPoll.current=null;pendingReads.current+=1;setAttempt(value=>value+1);},2000);}
    }
    async function load():Promise<void>{
      try{
        const value=await gateway.repository(projectId,controller.signal);
        controller.signal.throwIfAborted();
        if(read!==sequence.current)return;
        setView(value);setLoadedVersion(revalidation);setLoading(false);setFailed(false);
        followPending(value);
        if(active&&!participationBlocked&&value?.refreshAllowed&&!automatic.current&&!refreshJob.current){
          const job=new AbortController();refreshJob.current=job;automatic.current=true;setBusy(true);
          // A visibility/auth read must not cancel the provider result and retain a stale link.
          async function refresh():Promise<void>{
            try{
              try{await gateway.verifyRepository({projectId,purpose:'refresh'},job.signal);}catch{if(!job.signal.aborted)setFailed(true);}
              job.signal.throwIfAborted();
              const latest=++sequence.current;const version=currentVersion.current;
              const updated=await gateway.repository(projectId,job.signal);job.signal.throwIfAborted();
              if(latest===sequence.current){setView(updated);setLoadedVersion(version);followPending(updated);if(updated?.status==='verified'||updated?.status==='inaccessible'||updated?.status==='identity_mismatch')setFailed(false);}
            }catch{if(!job.signal.aborted)setFailed(true);}
            finally{if(refreshJob.current===job)refreshJob.current=null;if(!job.signal.aborted)setBusy(false);}
          }
          void refresh();
        }
      }catch{if(!controller.signal.aborted&&read===sequence.current)setFailed(true);}
      finally{if(!controller.signal.aborted&&read===sequence.current)setLoading(false);}
    }
    void load();return()=>{controller.abort();};
  },[projectId,gateway,active,attempt,revalidation,participationBlocked]);
  const snapshot=withheld&&loadedVersion!==revalidation?null:view?.snapshot??null;
  const stale=failed||pendingExpired||view?.status==='stale';
  const unconfirmed=pendingExpired||(failed&&view?.refreshPending===true);
  return <section className="repository-panel" aria-labelledby="repository-heading"><h2 id="repository-heading">Repository</h2>
    {loading&&!view?<p role="status">Loading repository metadata…</p>:view?.status==='identity_mismatch'?<p role="alert">Repository identity changed. Review is required; the repository link and metadata are withheld. <Link to="/help">Request review</Link>.</p>:view?.status==='inaccessible'?<p role="status">Repository unavailable. Its link and metadata are withheld.</p>:snapshot?<>
      {stale&&<p role="status">Stale metadata. These are the last known public values.</p>}
      <p className="repository-name">{snapshot.fullName}</p><p>{snapshot.fork&&<span className="repository-label">Fork</span>} {snapshot.archived&&<span className="repository-label">Archived</span>}</p>
      {snapshot.description!==null&&<p>{snapshot.description}</p>}
      <dl><dt>Primary language</dt><dd>{snapshot.language??'Not available'}</dd><dt>GitHub stars</dt><dd>{snapshot.stars.toLocaleString()}</dd><dt>Last push</dt><dd>{snapshot.pushedAt?<time dateTime={snapshot.pushedAt}>{new Date(snapshot.pushedAt).toLocaleString()}</time>:'Not available'}</dd></dl>
      {view?.checkedAt&&<p>Last checked <time dateTime={view.checkedAt}>{new Date(view.checkedAt).toLocaleString()}</time></p>}
      <a className="button button-secondary" href={snapshot.canonicalUrl} target="_blank" rel="noopener noreferrer">View on GitHub</a>
      <a className="text-link" href={snapshot.canonicalUrl} target="_blank" rel="noopener noreferrer">★ {snapshot.stars.toLocaleString()} GitHub {snapshot.stars === 1 ? 'star' : 'stars'} · Star on GitHub <span aria-hidden="true">↗</span></a>
      <p>Public metadata does not establish authorship. You can star the repository on GitHub yourself.</p>
    </>:<p role="status">Repository metadata is unavailable. No star count is assumed.</p>}
    {(busy||(view?.refreshPending&&!unconfirmed))&&<p role="status">Checking GitHub…</p>}
    {unconfirmed&&<p role="status">Refresh could not be confirmed. Retry metadata to check the saved result.</p>}
    {failed&&!snapshot&&(!view||view.status==='unavailable')&&<p role="alert">Repository metadata could not be loaded.</p>}
    {(failed||pendingExpired)&&<button type="button" className="button button-secondary" disabled={busy||loading} onClick={()=>{automatic.current=true;setLoading(true);setFailed(false);setAttempt(value=>value+1);}}>Retry metadata</button>}
    {active&&view?.refreshAllowed&&<button type="button" className="button button-secondary" disabled={busy||participationBlocked} onClick={()=>{automatic.current=false;setLoading(true);setFailed(false);setAttempt(value=>value+1);}}>Refresh repository</button>}
    {!active&&view?.refreshAllowed&&<p>Sign in to request a bounded refresh.</p>}
    {view?.nextRefreshAt&&!view.refreshAllowed&&view.status!=='identity_mismatch'&&<p>Refresh available after <time dateTime={view.nextRefreshAt}>{new Date(view.nextRefreshAt).toLocaleString()}</time>.</p>}
  </section>;
}
