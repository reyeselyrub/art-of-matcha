/**
 * Pickup-time options for the demo checkout, based on the café's opening hours.
 * While open: the design's original options. While closed: slots at the next opening.
 */
export interface PickupOption {
  value: string;
  label: string;
}

export type WeeklyHours = ReadonlyArray<readonly [open: number, close: number]>;

const OPEN_OPTIONS: PickupOption[] = [
  { value: 'As soon as possible', label: 'As soon as possible (~10 min)' },
  { value: 'In 20 minutes', label: 'In 20 minutes' },
  { value: 'In 40 minutes', label: 'In 40 minutes' },
  { value: 'In 1 hour', label: 'In 1 hour' },
];

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const clock = (h: number, m: number) => {
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export function pickupOptions(now: Date, hours: WeeklyHours): PickupOption[] {
  const [open, close] = hours[now.getDay()];
  const mins = now.getHours() * 60 + now.getMinutes();
  // open, with at least an hour before closing for the "In 1 hour" option to make sense
  if (mins >= open * 60 && mins + 60 <= close * 60) return OPEN_OPTIONS;
  if (mins >= open * 60 && mins + 10 <= close * 60) {
    return OPEN_OPTIONS.filter((o) => {
      const add = o.value === 'In 20 minutes' ? 20 : o.value === 'In 40 minutes' ? 40 : o.value === 'In 1 hour' ? 60 : 10;
      return mins + add <= close * 60;
    });
  }
  // closed: next opening day (today if before opening)
  const next = new Date(now);
  if (mins >= open * 60) next.setDate(next.getDate() + 1);
  const [nOpen] = hours[next.getDay()];
  const dayLabel = next.getDate() === now.getDate() ? 'Today' : next.getDate() === new Date(now.getTime() + 864e5).getDate() ? 'Tomorrow' : DAYS[next.getDay()];
  return [0, 30, 60, 90].map((add) => {
    const h = nOpen + Math.floor(add / 60);
    const m = add % 60;
    const v = `${dayLabel} at ${clock(h, m)}`;
    return { value: v, label: v };
  });
}
