/**
 * Public Café Locations & Official Google Maps Directions Endpoint (Phase 7).
 *
 *   GET /api/locations → returns configured locations with verified addresses, hours,
 *                        contact details, operational flags, and official Google Maps
 *                        Directions URLs (null until business-owner approved).
 */

import { enforceRateLimit, type RateLimitPolicy } from '../http/rateLimit';
import { json } from '../http/respond';
import type { RequestContext } from '../http/router';
import { loadBusinessContact, loadCafeLocations } from '../locations/config';

const LOCATIONS_READ_RATE_LIMIT: RateLimitPolicy = {
  bucket: 'locations_read',
  maxRequests: 120,
  windowMs: 60_000,
};

export function cafeLocations(ctx: RequestContext): Response {
  const rlHeaders = enforceRateLimit(ctx.request, LOCATIONS_READ_RATE_LIMIT);
  const locations = loadCafeLocations(ctx.config);
  const contact = loadBusinessContact(ctx.config);
  return json(
    {
      ok: true,
      locations,
      contact,
    },
    200,
    {
      ...rlHeaders,
      'Cache-Control': 'no-store',
    },
  );
}
