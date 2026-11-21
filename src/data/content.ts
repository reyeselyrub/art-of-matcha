/** Editorial content from the approved design. */

export interface OpeningHours {
  d: string;
  t: string;
}

export interface Location {
  id: 'blush' | 'greenhouse';
  no: string;
  name: string;
  kind: string;
  area: string;
  short: string;
  desc: string;
  hours: OpeningHours[];
  tint: string;
  tint2: string;
  /** placeholder caption shown until a photo is added */
  label: string;
  note: string;
}

export const LOCATIONS: readonly Location[] = [
  {
    id: 'blush', no: 'No. 01', name: 'The Blush House', kind: 'Fictional flagship café', area: 'Blossom District', short: 'Mon–Fri 7–7',
    desc: 'Our flagship sits on a quiet corner of the Blossom District, where pink awnings and soft morning light set the pace for slow, sweet mornings and very photogenic cups.',
    hours: [{ d: 'Monday–Friday', t: '7 AM–7 PM' }, { d: 'Saturday–Sunday', t: '8 AM–8 PM' }],
    tint: '#F5DDDE', tint2: '#E8B7BC', label: 'lifestyle · the blush house counter', note: 'pink awnings & slow mornings',
  },
  {
    id: 'greenhouse', no: 'No. 02', name: 'The Greenhouse', kind: 'Fictional garden-inspired café', area: 'Matcha Gardens', short: 'Mon–Fri 8–6',
    desc: 'Tucked among the potted ferns of Matcha Gardens, a glass-roofed café made for long afternoons, good books, and a second cup you definitely deserve.',
    hours: [{ d: 'Monday–Friday', t: '8 AM–6 PM' }, { d: 'Saturday–Sunday', t: '9 AM–7 PM' }],
    tint: '#DDE5C9', tint2: '#F5DDDE', label: 'lifestyle · greenhouse glass roof', note: 'ferns, glass & second cups',
  },
];

export const REVIEWS: readonly string[] = [
  'The Strawberry Cloud tastes like a little pink dream.',
  'My new favorite matcha spot. Everything looks as good as it tastes.',
  "Finally, a matcha latte that's both beautiful and delicious.",
];

export const REWARDS: readonly { big: string; text: string }[] = [
  { big: '1 leaf', text: 'Earned for every $1 you spend.' },
  { big: '100 leaves', text: 'Collect them for a $5 reward.' },
  { big: 'First sip', text: 'Early access to seasonal drinks.' },
  { big: 'Birthday', text: 'A special little surprise, on us.' },
];

/** Handwritten captions beside the hero cup, one per preparation stage. */
export const HERO_CAPTIONS: readonly string[] = ['', 'creamy milk', 'ice, lots of it', 'ceremonial-style matcha', 'strawberry cloud', ''];

export const HERO_STAGES: readonly string[] = ['Empty cup', 'Creamy milk', 'Ice', 'Matcha', 'Strawberry cold foam', 'Obsession'];

/** Pickup café used by the demo checkout (hours match the footer). */
export const PICKUP_CAFE = {
  name: 'Art of Matcha · Demo Café',
  /** [openHour, closeHour] in 24h local time; index 0 = Sunday */
  hours: [[8, 20], [7, 19], [7, 19], [7, 19], [7, 19], [7, 19], [8, 20]] as ReadonlyArray<readonly [number, number]>,
};
