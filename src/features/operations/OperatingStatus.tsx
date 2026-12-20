import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { operatingStatusEvent } from '../../lib/operating-status-event';
import type { OperatingGateway } from './contracts';

interface OperatingProviderProps {
  readonly gateway: OperatingGateway | null;
  readonly children: ReactNode;
}
import { OperatingContext, useOperatingStatus, type OperatingState } from './context';
export function OperatingProvider({gateway,children}: OperatingProviderProps) {
  const [state,setState] = useState<OperatingState>({kind:'loading'});
  const [attempt,setAttempt] = useState<number>(0);
  const retry = useCallback((): void => { setAttempt(value => value+1); },[]);
  useEffect(() => {
    if (!gateway) return;
    let request: AbortController | null = null;
    let disposed = false;
    async function refresh(): Promise<void> {
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        if (!gateway) return;
        const status = await gateway.status(current.signal);
        if (!disposed && !current.signal.aborted) setState({kind:'ready',status});
      } catch {
        if (!disposed && !current.signal.aborted) setState({kind:'unavailable'});
      }
    }
    const update = (): void => { void refresh(); };
    const visible = (): void => { if (document.visibilityState === 'visible') update(); };
    update();
    const interval = window.setInterval(update,60_000);
    window.addEventListener('focus',update);
    window.addEventListener(operatingStatusEvent,update);
    document.addEventListener('visibilitychange',visible);
    return (): void => {
      disposed = true;
      request?.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus',update);
      window.removeEventListener(operatingStatusEvent,update);
      document.removeEventListener('visibilitychange',visible);
    };
  },[gateway,attempt]);
  return <OperatingContext value={{state,configured:gateway !== null,retry}}>{children}</OperatingContext>;
}
export function OperatingBanner() {
  const {state,configured,retry} = useOperatingStatus();
  if (!configured) return null;
  return <section className="operating-status page-container" aria-label="Participation status" aria-live="polite">
    {state.kind === 'ready' ? state.status.participationPaused
      ? <details><summary>New activity is paused.</summary><p>{state.status.message}</p><p>New accounts, public name edits, publishing, screenshots, upvotes and feedback changes are paused. You can browse, sign in to an existing account, remove your data, report safety concerns and use moderation.</p></details>
      : <p>Accepting new activity.</p>
      : state.kind === 'loading' ? <p>Checking participation status…</p>
      : <div className="operating-retry"><p role="alert">Status unavailable.</p><button type="button" className="text-link" onClick={retry}>Retry status</button><span className="sr-only">New activity stays unavailable until service status can be checked. Reading, safety and account removal remain available.</span></div>}
  </section>;
}
