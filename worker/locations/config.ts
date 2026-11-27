/**
 * Unified Café Locations & Official Google Maps Directions Registry (Phase 7).
 *
 * Design & Honesty Rules:
 *   - Never invent physical street addresses, Place IDs, or live operating status.
 *   - Uses official Google Maps URLs (`https://www.google.com/maps/dir/?api=1&...`), which
 *     open native Google Maps on iOS/Android and web directions on desktop with ZERO Maps API
 *     subscription or billing required.
 *   - By default (when `CAFE_LOCATIONS_JSON` is not supplied by the business owner), both concept
 *     locations (`blush`, `greenhouse`) carry `addressApproved: false` and `directionsUrl: null`.
 *   - Once the business owner supplies verified addresses and/or Google Maps Place IDs via
 *     `CAFE_LOCATIONS_JSON`, every surface (Locations page, Order Confirmation page, Pickup Emails,
 *     and Reservation Emails) automatically resolves the exact selected location's directions URL.
 */

import { LOCATIONS } from '../../src/data/content';
import type { AppConfig } from '../env';

export interface CafeLocationHours {
  d: string;
  t: string;
}

export interface CafeLocationConfig {
  id: string;
  no: string;
  name: string;
  kind: string;
  area: string;
  /** True only when the café owner has confirmed this location is open to customers. */
  operational: boolean;
  /** True only when the café owner has verified the physical address / Google Maps Place ID. */
  addressApproved: boolean;
  /** Exact verified street address supplied by the café owner (null when unapproved). */
  address: string | null;
  /** Optional exact Google Maps Place ID (e.g. "ChIJ...") supplied by the café owner. */
  googleMapsPlaceId: string | null;
  /** Official Google Maps Directions URL — non-null ONLY when `addressApproved` is true. */
  directionsUrl: string | null;
  hours: CafeLocationHours[];
  contactEmail: string;
  contactPhone: string | null;
  timezone: string;
}

/**
 * Builds an official Google Maps Directions URL (mobile + desktop, no Maps API key needed).
 *
 * Spec: https://developers.google.com/maps/documentation/urls/get-started#directions-action
 *   - `destination` is required whenever `destination_place_id` is supplied.
 *   - Returns `null` if neither an approved address nor a Place ID is available.
 */
export function buildGoogleMapsDirectionsUrl(opts: {
  address?: string | null;
  googleMapsPlaceId?: string | null;
  fallbackName?: string;
}): string | null {
  const address = opts.address?.trim() || '';
  const placeId = opts.googleMapsPlaceId?.trim() || '';
  if (!address && !placeId) return null;

  const destination = address || opts.fallbackName?.trim() || '';
  if (!destination) return null;

  const params = new URLSearchParams();
  params.set('api', '1');
  params.set('destination', destination);
  if (placeId) {
    params.set('destination_place_id', placeId);
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export function buildDefaultPlaceholderLocations(contactEmail = 'hello@artofmatcha.example'): CafeLocationConfig[] {
  return LOCATIONS.map((loc) => ({
    id: loc.id,
    no: loc.no,
    name: loc.name,
    kind: loc.kind,
    area: loc.area,
    operational: false,
    addressApproved: false,
    address: null,
    googleMapsPlaceId: null,
    directionsUrl: null,
    hours: [...loc.hours],
    contactEmail,
    contactPhone: null,
    timezone: 'America/Chicago',
  }));
}

/**
 * Loads café locations from owner-supplied `CAFE_LOCATIONS_JSON` (if present), merged cleanly
 * with site metadata, or falls back to honest unapproved placeholder records.
 */
export function loadCafeLocations(config: AppConfig): CafeLocationConfig[] {
  const defaults = buildDefaultPlaceholderLocations(config.email.replyTo);
  const raw = config.locationsJson;
  if (!raw) return defaults;

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return defaults;

    return parsed.map((entry: Record<string, unknown>, idx: number) => {
      const id = String(entry.id ?? `loc-${idx + 1}`).trim();
      const base = defaults.find((d) => d.id === id);
      const name = String(entry.name ?? base?.name ?? id).trim();
      const address =
        typeof entry.address === 'string' && entry.address.trim()
          ? entry.address.trim()
          : null;
      const googleMapsPlaceId =
        typeof entry.googleMapsPlaceId === 'string' && entry.googleMapsPlaceId.trim()
          ? entry.googleMapsPlaceId.trim()
          : null;
      const addressApproved =
        entry.addressApproved === true && Boolean(address || googleMapsPlaceId);
      const operational = entry.operational === true && addressApproved;
      const directionsUrl = addressApproved
        ? buildGoogleMapsDirectionsUrl({ address, googleMapsPlaceId, fallbackName: name })
        : null;

      const hours: CafeLocationHours[] = Array.isArray(entry.hours)
        ? entry.hours
            .filter(
              (h: unknown): h is { d: string; t: string } =>
                typeof h === 'object' &&
                h !== null &&
                typeof (h as { d?: unknown }).d === 'string' &&
                typeof (h as { t?: unknown }).t === 'string',
            )
            .map((h) => ({ d: h.d.trim(), t: h.t.trim() }))
        : (base?.hours ?? []);

      return {
        id,
        no: String(entry.no ?? base?.no ?? `No. 0${idx + 1}`),
        name,
        kind: String(entry.kind ?? (operational ? 'Art of Matcha Café' : base?.kind ?? 'Café')),
        area: String(entry.area ?? base?.area ?? ''),
        operational,
        addressApproved,
        address,
        googleMapsPlaceId,
        directionsUrl,
        hours,
        contactEmail:
          typeof entry.contactEmail === 'string' && entry.contactEmail.trim()
            ? entry.contactEmail.trim()
            : config.email.replyTo,
        contactPhone:
          typeof entry.contactPhone === 'string' && entry.contactPhone.trim()
            ? entry.contactPhone.trim()
            : null,
        timezone:
          typeof entry.timezone === 'string' && entry.timezone.trim()
            ? entry.timezone.trim()
            : (base?.timezone ?? 'America/Chicago'),
      };
    });
  } catch {
    return defaults;
  }
}

export interface SocialChannelConfig {
  platform: 'instagram' | 'tiktok' | 'facebook';
  label: string;
  handle: string;
  url: string | null;
  verified: boolean;
}

export interface BusinessContactConfig {
  isDemoPlaceholder: boolean;
  supportEmail: string;
  supportEmailVerified: boolean;
  phoneDisplay: string;
  phoneHref: string | null;
  phoneVerified: boolean;
  supportNote: string;
  socials: SocialChannelConfig[];
}

function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function buildDefaultPlaceholderContact(): BusinessContactConfig {
  return {
    isDemoPlaceholder: true,
    supportEmail: 'support@artofmatcha.example',
    supportEmailVerified: false,
    phoneDisplay: 'Pending café launch (demo placeholder)',
    phoneHref: null,
    phoneVerified: false,
    supportNote:
      'Art of Matcha is a fictional café concept. Verified customer service email, phone number, and social profiles activate automatically once configured by a real café owner.',
    socials: [
      { platform: 'instagram', label: 'Instagram', handle: '@artofmatcha.demo', url: null, verified: false },
      { platform: 'tiktok', label: 'TikTok', handle: '@artofmatcha.demo', url: null, verified: false },
      { platform: 'facebook', label: 'Facebook', handle: 'Art of Matcha Café (Demo)', url: null, verified: false },
    ],
  };
}

/**
 * Loads owner-configured business contact details from `CAFE_CONTACT_JSON`, falling back
 * cleanly to clearly marked non-clickable demonstration placeholders when unconfigured.
 */
export function loadBusinessContact(config: AppConfig): BusinessContactConfig {
  const fallback = buildDefaultPlaceholderContact();
  if (config.publicDemoMode || !config.contactJson) return fallback;

  try {
    const parsed = JSON.parse(config.contactJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return fallback;

    const supportEmail =
      typeof parsed.supportEmail === 'string' && parsed.supportEmail.includes('@')
        ? parsed.supportEmail.trim()
        : fallback.supportEmail;
    const supportEmailVerified =
      parsed.supportEmailVerified === true && !supportEmail.endsWith('.example');

    const rawPhone = typeof parsed.phone === 'string' ? parsed.phone.trim() : '';
    const phoneDigits = rawPhone.replace(/[^\d+]/g, '');
    const phoneVerified = parsed.phoneVerified === true && phoneDigits.length >= 7;

    const buildSocial = (
      platform: 'instagram' | 'tiktok' | 'facebook',
      label: string,
      defaultHandle: string,
    ): SocialChannelConfig => {
      const entry = (parsed.socials as Record<string, Record<string, unknown>> | undefined)?.[platform];
      const url = safeHttpsUrl(entry?.url);
      const handle =
        typeof entry?.handle === 'string' && entry.handle.trim()
          ? entry.handle.trim()
          : defaultHandle;
      const verified = entry?.verified === true && Boolean(url);
      return { platform, label, handle, url: verified ? url : null, verified };
    };

    const socials: SocialChannelConfig[] = [
      buildSocial('instagram', 'Instagram', '@artofmatcha.demo'),
      buildSocial('tiktok', 'TikTok', '@artofmatcha.demo'),
      buildSocial('facebook', 'Facebook', 'Art of Matcha Café (Demo)'),
    ];

    const anyVerified = supportEmailVerified || phoneVerified || socials.some((s) => s.verified);
    return {
      isDemoPlaceholder: !anyVerified,
      supportEmail,
      supportEmailVerified,
      phoneDisplay: phoneVerified ? rawPhone : fallback.phoneDisplay,
      phoneHref: phoneVerified ? `tel:${phoneDigits}` : null,
      phoneVerified,
      supportNote:
        typeof parsed.supportNote === 'string' && parsed.supportNote.trim()
          ? parsed.supportNote.trim()
          : anyVerified
            ? 'Questions about an online pickup order, allergens, or table reservations? Reach our café team directly.'
            : fallback.supportNote,
      socials,
    };
  } catch {
    return fallback;
  }
}

export function resolveCafeLocation(
  config: AppConfig,
  siteLocationId: string,
): CafeLocationConfig {
  const all = loadCafeLocations(config);
  const hit = all.find((l) => l.id === siteLocationId);
  if (hit) return hit;
  return {
    id: siteLocationId,
    no: 'No. 01',
    name: siteLocationId,
    kind: 'Café',
    area: '',
    operational: false,
    addressApproved: false,
    address: null,
    googleMapsPlaceId: null,
    directionsUrl: null,
    hours: [],
    contactEmail: config.email.replyTo,
    contactPhone: null,
    timezone: 'America/Chicago',
  };
}
