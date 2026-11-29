import { ApiError } from './api-client';

export interface FormErrors {
  /** A message for the whole form, e.g. "Email or password is incorrect". */
  form?: string;
  /** Messages per field, from the API's validation issues. */
  fields: Record<string, string>;
}

/**
 * Turns an error from a form submission into messages to show. Validation errors are
 * put next to their fields; anything else becomes one message above the form.
 */
export function toFormErrors(error: unknown): FormErrors {
  if (!(error instanceof ApiError))
    return { form: 'Something went wrong. Please try again.', fields: {} };

  const fields: Record<string, string> = {};
  for (const issue of error.issues ?? []) {
    const field = issue.path[0];
    if (typeof field === 'string' && !fields[field]) fields[field] = capitalise(issue.message);
  }

  const isValidation = error.code === 'VALIDATION_ERROR' && Object.keys(fields).length > 0;
  return { form: isValidation ? undefined : error.message, fields };
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
