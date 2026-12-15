import { useId, type ChangeEvent } from 'react';

interface SearchFieldProps {
  readonly value: string;
  readonly onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

export function SearchField({ value, onChange }: SearchFieldProps) {
  const id = useId();

  return (
    <div className="field">
      <label htmlFor={id}>Project name</label>
      <input id={id} name="q" type="search" placeholder="Search projects…" value={value} onChange={onChange} maxLength={120} />
    </div>
  );
}
