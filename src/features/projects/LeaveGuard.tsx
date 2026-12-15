import { useMemo, useState, type ReactNode } from 'react';
import { leaveContext, type LeaveGuard } from './leave-context';
export function LeaveGuardProvider({ children }: {
  readonly children: ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const value = useMemo<LeaveGuard>(() => ({ dirty, setDirty, confirm: () => !dirty || window.confirm('Discard your unsaved project changes?') }), [dirty]);
  return <leaveContext.Provider value={value}>{children}</leaveContext.Provider>;
}
