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
    id: 'blush', no: 'No. 01', name: 'The Blush House', kind: 'Simulated flagship café', area: 'Fictional Blossom District, Dallas, TX', short: 'Mon–Fri 7–6',
    desc: 'Our flagship sits on a quiet corner of the Fictional Blossom District in Dallas, where blush-pink interiors, warm wood, and floral details set the pace for slow mornings and handcrafted cups.',
    hours: [{ d: 'Monday–Friday', t: '7:00 AM–6:00 PM' }, { d: 'Saturday–Sunday', t: '8:00 AM–7:00 PM' }],
    tint: '#F5DDDE', tint2: '#E8B7BC', label: 'lifestyle · the blush house counter', note: 'pink awnings & slow mornings',
  },
  {
    id: 'greenhouse', no: 'No. 02', name: 'The Greenhouse', kind: 'Simulated botanical café', area: 'Fictional Garden District, Dallas, TX', short: 'Mon–Fri 7:30–5:30',
    desc: 'Tucked among the greenery of the Fictional Garden District in Dallas, a botanical café of natural materials and soft green light made for long afternoons and a second cup you definitely deserve.',
    hours: [{ d: 'Monday–Friday', t: '7:30 AM–5:30 PM' }, { d: 'Saturday–Sunday', t: '8:00 AM–6:00 PM' }],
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

/** Pickup café used by the demo checkout (hours match The Blush House simulation). */
export const PICKUP_CAFE = {
  name: 'Art of Matcha · Simulated Café',
  /** [openHour, closeHour] in 24h local time; index 0 = Sunday */
  hours: [[8, 19], [7, 18], [7, 18], [7, 18], [7, 18], [7, 18], [8, 19]] as ReadonlyArray<readonly [number, number]>,
};
