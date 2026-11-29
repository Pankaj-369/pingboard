/** A text field's value from a submitted form ('' if missing; a file input is never text). */
export function readText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
