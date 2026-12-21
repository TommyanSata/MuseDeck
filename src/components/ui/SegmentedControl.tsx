import React from 'react';
import { GlideHighlight } from './GlideHighlight';

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="md-segments">
      <GlideHighlight hover={false} />
      {options.map(([id, title]) => (
        <button type="button" key={id} data-glide aria-pressed={value === id} onClick={() => onChange(id)}>
          {title}
        </button>
      ))}
    </div>
  );
}
