import { createContext, useContext } from 'react';
import type { OperatingStatus } from './contracts';

export type OperatingState = { readonly kind: 'loading' | 'unavailable' } | { readonly kind: 'ready'; readonly status: OperatingStatus };
interface OperatingContextValue {
  readonly state: OperatingState;
  readonly configured: boolean;
  readonly retry: () => void;
}
export const OperatingContext = createContext<OperatingContextValue | null>(null);
export function useOperatingStatus(): OperatingContextValue {
  const context = useContext(OperatingContext);
  if (!context) throw new Error('Operating status requires its provider.');
  return context;
}
export function useParticipationBlocked(): boolean {
  const {state,configured} = useOperatingStatus();
  return configured && (state.kind !== 'ready' || state.status.participationPaused);
}
