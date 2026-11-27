import { useEffect } from 'react';
import { createStore, useStore } from '../lib/createStore';
import { fetchCafeDirectory, type BusinessContactConfig } from '../services/locationService';

/**
 * Single source of truth for business contact details across Contact section, Footer,
 * and Order Confirmation.
 *
 * Defaults to honest, clearly marked non-clickable demonstration placeholders until a real
 * café owner configures verified contact details via `CAFE_CONTACT_JSON` on the Worker.
 */
export const DEFAULT_DEMO_CONTACT: BusinessContactConfig = {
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

const contactStore = createStore<{ contact: BusinessContactConfig; loaded: boolean }>({
  contact: DEFAULT_DEMO_CONTACT,
  loaded: false,
});

let inflight: Promise<void> | null = null;

export function loadBusinessContact(): Promise<void> {
  if (contactStore.get().loaded) return Promise.resolve();
  if (inflight) return inflight;
  inflight = fetchCafeDirectory()
    .then((dir) => {
      if (dir.contact) {
        contactStore.set({ contact: dir.contact, loaded: true });
      } else {
        contactStore.set((s) => ({ ...s, loaded: true }));
      }
    })
    .catch(() => {
      contactStore.set((s) => ({ ...s, loaded: true }));
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useBusinessContact(): BusinessContactConfig {
  const contact = useStore(contactStore, (s) => s.contact);
  useEffect(() => {
    void loadBusinessContact();
  }, []);
  return contact;
}
