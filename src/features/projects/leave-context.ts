import { createContext, useContext } from 'react';
export interface LeaveGuard {
  readonly dirty: boolean;
  readonly setDirty: (value: boolean) => void;
  readonly confirm: () => boolean;
}
export const leaveContext = createContext<LeaveGuard>({ dirty: false, setDirty: () => undefined, confirm: () => true });
export function useLeaveGuard(): LeaveGuard { return useContext(leaveContext); }
