'use client';

import { Select } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { Children, isValidElement, useEffect, useId, useRef, useState, type ReactNode } from 'react';

type DropdownProps = {
  children: ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
};

type Option = { value: string; disabled?: boolean; children: ReactNode };

export default function Dropdown({ children, value, defaultValue, onValueChange, name, required, disabled, 'aria-label': label }: DropdownProps) {
  const items = Children.toArray(children).flatMap(child => {
    if (!isValidElement<Option>(child) || child.type !== 'option') return [];
    const { value, children: label, disabled } = child.props;
    return [{ value, label, disabled }];
  });
  const initial = defaultValue ?? items.find(item => !item.disabled)?.value ?? '';
  const [selection, setSelection] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = useRef(false);
  const [portal, setPortal] = useState<HTMLDialogElement | null>(null);
  useEffect(() => { setPortal(trigger.current?.closest('dialog') ?? null); }, []);
  const errorId = useId();
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    const field = input.current;
    if (!field) return;
    const form = field.form;
    function invalid(event: Event) {
      event.preventDefault();
      setTouched(true);
      if (form?.querySelector(':invalid') === field) trigger.current?.focus();
    }
    function reset() {
      setTouched(false);
      setSelection(initial);
    }
    field.addEventListener('invalid', invalid);
    form?.addEventListener('reset', reset);
    return () => {
      field.removeEventListener('invalid', invalid);
      form?.removeEventListener('reset', reset);
    };
  }, [initial]);

  // Match native select fallback when filtering removes the selected option.
  const current = value ?? selection;
  const selected = items.some(item => item.value === current) ? current : items.find(item => !item.disabled)?.value ?? '';
  const invalid = touched && required && !disabled && !selected;
  return (
    <Select.Root<string> items={items} name={name} inputRef={input} required={required} disabled={disabled}
      value={selected} modal={false} onOpenChange={next => {
        open.current = next;
        if (!next) setTouched(true);
      }} onValueChange={next => {
        if (next === null) return;
        if (value === undefined) setSelection(next);
        onValueChange?.(next);
      }}>
      <Select.Trigger ref={trigger} className="sw-dropdown" aria-label={label}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
        onBlur={() => { if (!open.current) setTouched(true); }}>
        <Select.Value className="sw-dropdown-value" />
        <Select.Icon className="sw-dropdown-icon"><ChevronDown size={17} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      {invalid && <span className="field-error" role="alert" id={errorId}>Choose an option.</span>}
      <Select.Portal container={portal ?? undefined}>
        <Select.Positioner className="sw-dropdown-position" align="start" sideOffset={6} alignItemWithTrigger={false} collisionPadding={10}>
          <Select.Popup className="sw-dropdown-popup">
            <Select.List className="sw-dropdown-list">
              {items.map(item => (
                <Select.Item key={item.value} value={item.value} disabled={item.disabled} className="sw-dropdown-item">
                  <Select.ItemText>{item.label}</Select.ItemText>
                  <Select.ItemIndicator><Check size={16} strokeWidth={2.6} aria-hidden="true" /></Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
