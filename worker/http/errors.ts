/**
 * Centralized API errors. Routes throw `ApiError`; the entry point turns any thrown value into
 * the standard JSON envelope:
 *
 *   { "error": { "code": "not_found", "message": "…", "requestId": "…" } }
 *
 * Unexpected errors become a generic 500 — internal details stay in the (redacted) log.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra public, non-sensitive fields for the client (e.g. names of missing variables). */
    readonly details?: Record<string, unknown>,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const notFound = () => new ApiError(404, 'not_found', 'No API endpoint matches this path.');
export const methodNotAllowed = (allow: string[]) =>
  new ApiError(405, 'method_not_allowed', 'This endpoint does not support that method.', undefined, { Allow: allow.join(', ') });
