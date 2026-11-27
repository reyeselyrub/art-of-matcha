/**
 * Frontend client for Phase 7 Unified Café Locations, Business Contact & Official Google Maps Directions (`GET /api/locations`).
 */

import type { BusinessContactConfig, CafeLocationConfig } from '../../worker/locations/config';

export type { BusinessContactConfig, CafeLocationConfig };

export interface CafeDirectoryResponse {
  locations: CafeLocationConfig[];
  contact: BusinessContactConfig | null;
}

const DIRECTORY_TTL_MS = 60_000;
let cachedDirectory: { data: CafeDirectoryResponse; expiresAt: number } | null = null;
let inflightDirectory: Promise<CafeDirectoryResponse> | null = null;

export async function fetchCafeDirectory(): Promise<CafeDirectoryResponse> {
  const now = Date.now();
  if (cachedDirectory && now < cachedDirectory.expiresAt) {
    return cachedDirectory.data;
  }
  if (inflightDirectory) return inflightDirectory;

  inflightDirectory = (async () => {
    try {
      const res = await fetch('/api/locations', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return { locations: [], contact: null };
      const data = (await res.json().catch(() => null)) as {
        locations?: CafeLocationConfig[];
        contact?: BusinessContactConfig;
      } | null;
      const result: CafeDirectoryResponse = {
        locations: Array.isArray(data?.locations) ? data.locations : [],
        contact: data?.contact && typeof data.contact === 'object' ? data.contact : null,
      };
      cachedDirectory = { data: result, expiresAt: Date.now() + DIRECTORY_TTL_MS };
      return result;
    } catch {
      return { locations: [], contact: null };
    } finally {
      inflightDirectory = null;
    }
  })();

  return inflightDirectory;
}

export async function fetchCafeLocations(): Promise<CafeLocationConfig[]> {
  const dir = await fetchCafeDirectory();
  return dir.locations;
}
