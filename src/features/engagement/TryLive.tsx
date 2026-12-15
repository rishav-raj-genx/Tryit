import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { engagementEvent, type EngagementGateway } from './contracts';
interface TryLiveProps {
  readonly projectId: string;
  readonly href: string;
  readonly gateway: EngagementGateway;
  readonly eligible: boolean;
  readonly className: string;
  readonly id?: string;
  readonly onActivate?: () => void;
}
export function TryLive({ projectId, href, gateway, eligible, className, id, onActivate }: TryLiveProps) {
  const request = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); request.current = controller;
    return () => { controller.abort(); };
  }, [projectId, eligible]);
  const activate = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!event.nativeEvent.isTrusted || event.type === 'auxclick' && event.button !== 1 || event.type === 'click' && event.button !== 0) return;
    onActivate?.();
    const controller = request.current;
    if (!eligible || !controller || controller.signal.aborted) return;
    void gateway.recordClick(projectId, controller.signal).then(() => {
      if (!controller.signal.aborted) { setFailed(false); window.dispatchEvent(new Event(engagementEvent(projectId))); }
    }, () => { if (!controller.signal.aborted) setFailed(true); });
  };
  return <><a id={id} className={className} href={href} target="_blank" rel="noopener noreferrer" onClick={activate} onAuxClick={activate}>Try live <span className="destination">{new URL(href).hostname}</span></a>{failed && <span className="click-measurement" role="status">Click count could not be confirmed. The demo link still opens.</span>}</>;
}
