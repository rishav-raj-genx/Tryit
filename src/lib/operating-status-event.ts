export const operatingStatusEvent = 'tryit:operating-status-changed';
export function refreshOperatingStatus(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(operatingStatusEvent));
}
