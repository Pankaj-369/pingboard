/**
 * An expected error that should be shown to the client, e.g. "monitor not found".
 * The central error handler turns it into `{ error: { code, message } }` with `status`.
 * Anything that is not an AppError is treated as a bug and returned as a generic 500.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
