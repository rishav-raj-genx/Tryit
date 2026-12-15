import { useEffect, useRef } from 'react';
interface UnsavedDialogProps {
  readonly stay: () => void;
  readonly leave: () => void;
}
export function UnsavedDialog({ stay, leave }: UnsavedDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => { dialog?.close(); }; }, []);
  return <dialog ref={ref} aria-labelledby="leave-project" onCancel={event => { event.preventDefault(); stay(); }}><h2 id="leave-project">Unsaved project changes</h2><p>Keep editing or leave without saving?</p><button autoFocus onClick={stay}>Keep editing</button><button onClick={leave}>Leave without saving</button></dialog>;
}
