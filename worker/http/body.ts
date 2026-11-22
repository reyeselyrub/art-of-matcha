import { ApiError } from './errors';

/** Reads a JSON request body with a size limit. Throws ApiError 400/413/415. */
export async function readJson<T = unknown>(request: Request, maxBytes = 32 * 1024): Promise<T> {
  const type = request.headers.get('Content-Type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) throw new ApiError(415, 'unsupported_media_type', 'Send JSON with Content-Type: application/json.');
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > maxBytes) throw new ApiError(413, 'payload_too_large', 'Request body is too large.');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new ApiError(413, 'payload_too_large', 'Request body is too large.');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body is not valid JSON.');
  }
}
