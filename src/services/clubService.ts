/**
 * Frontend client for Phase 5 Join the Club & Newsletter registration (`POST /api/club/subscribe`).
 *
 * Never stores raw email addresses in localStorage/sessionStorage or logs them to the console.
 */

import type {
  ClubSignupSource,
  ClubSubscribeRequest,
  ClubSubscribeResponse,
} from '../../worker/club/types';

export type { ClubSignupSource, ClubSubscribeRequest, ClubSubscribeResponse };

export class ClubApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ClubApiError';
  }
}

export async function subscribeToClubApi(
  payload: ClubSubscribeRequest,
  fetchFn: typeof fetch = fetch,
): Promise<ClubSubscribeResponse> {
  let res: Response;
  try {
    res = await fetchFn('/api/club/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new ClubApiError(
      0,
      'network_error',
      'Unable to reach the server right now. Please try again in a moment.',
    );
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON response (e.g., static preview without Worker backend)
  }

  if (!res.ok) {
    const errObj = (data as { error?: { code?: string; message?: string } } | null)?.error;
    const code = errObj?.code ?? (res.status === 429 ? 'rate_limited' : 'subscribe_failed');
    const message =
      errObj?.message ??
      (res.status === 429
        ? 'Too many signup attempts. Please wait a few minutes and try again.'
        : 'Could not complete your signup right now. Please try again.');
    throw new ClubApiError(res.status, code, message);
  }

  return data as ClubSubscribeResponse;
}
