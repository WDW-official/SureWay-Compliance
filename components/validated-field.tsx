'use client';

import { useEffect, useId, useState, type ComponentProps, type SyntheticEvent } from 'react';

type Field = HTMLInputElement | HTMLTextAreaElement;

function messageFor(field: Field) {
  const validity = field.validity;
  if (validity.valid) return '';
  if (validity.badInput) return 'Enter a valid number.';
  if (validity.valueMissing) return field.type === 'file' ? 'Choose a file.' : 'This field is required.';
  if (field.type === 'email') return 'Enter a valid email address.';
  if (field.type === 'tel') return 'Enter 10–15 digits, with an optional leading +.';
  if (validity.tooShort) return `Enter at least ${field.minLength} characters.`;
  if (field instanceof HTMLInputElement) {
    if (validity.rangeUnderflow) return `Enter at least ${field.min}.`;
    if (validity.rangeOverflow) return `Enter no more than ${field.max}.`;
    if (validity.stepMismatch) return field.step === '0.01' ? 'Use up to two decimal places.' : 'Enter a whole number.';
  }
  return field.validationMessage;
}

function useValidation(description?: string) {
  const id = useId();
  const [error, setError] = useState('');
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  useEffect(() => {
    if (!form) return;
    const clear = () => setError('');
    form.addEventListener('reset', clear);
    return () => form.removeEventListener('reset', clear);
  }, [form]);

  function validate(event: SyntheticEvent<Field>) {
    const field = event.currentTarget;
    setForm(field.form);
    setError(messageFor(field));
  }

  return {
    props: {
      'aria-invalid': error ? true : undefined,
      'aria-describedby': [description, error && id].filter(Boolean).join(' ') || undefined,
      onBlur: validate,
      onInput: error ? validate : undefined,
      onInvalid(event: SyntheticEvent<Field>) {
        event.preventDefault();
        validate(event);
        const field = event.currentTarget;
        if (field.form?.querySelector(':invalid') === field) field.focus();
      }
    },
    message: error && <span className="field-error" role="alert" id={id}>{error}</span>
  };
}

export function ValidatedInput(props: ComponentProps<'input'>) {
  const validation = useValidation(props['aria-describedby']);
  return <><input {...props} {...validation.props} />{validation.message}</>;
}

export function ValidatedTextarea(props: ComponentProps<'textarea'>) {
  const validation = useValidation(props['aria-describedby']);
  return <><textarea {...props} {...validation.props} />{validation.message}</>;
}
