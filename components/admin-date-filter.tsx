import type { ComponentProps } from 'react';
import { CalendarDays } from 'lucide-react';

export default function AdminDateFilter({ label, ...props }: {
  label: string;
} & Pick<ComponentProps<'input'>, 'value' | 'onChange' | 'min' | 'max'>) {
  return <label className="admin-date-filter">
    {label}
    <span className="admin-date-control">
      <input {...props} type="date" />
      <CalendarDays size={16} aria-hidden="true" />
    </span>
  </label>;
}
