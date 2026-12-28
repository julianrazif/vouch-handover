import type { RawEvent } from '../shared/types.js';

export interface ShiftWindow {
  morningDate: string;
  timezone: string;
  shiftStartIso: string;
  shiftCutoffIso: string;
  shiftStartMs: number;
  shiftCutoffMs: number;
}

export function normalizeOffset(tz: string): string {
  return tz === 'Z' ? '+00:00' : tz;
}

export function offsetToMinutes(tz: string): number {
  if (tz === 'Z') return 0;
  const sign = tz[0] === '-' ? -1 : 1;
  const [h, m] = tz.slice(1).split(':').map(Number);
  return sign * (h * 60 + m);
}

export function addDaysCalendar(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Computes the night-shift window for a requested morningDate in hotel.timezone.
 * - Shift ends at 07:00:00 on morningDate in hotel.timezone.
 * - The "current shift" covers events after the previous morning's handover (07:00 on morningDate - 1 day)
 *   through morningDate 07:00:00 (night shifts run ~23:00 to 07:00, so anything after previous 07:00 belongs
 *   to the current operational cycle, while anything <= previous 07:00 is prior-night history).
 */
export function computeShiftWindow(
  morningDate: string,
  timezone: string,
): ShiftWindow {
  const offset = normalizeOffset(timezone);
  const prevMorning = addDaysCalendar(morningDate, -1);
  const shiftStartIso = `${prevMorning}T07:00:00${offset}`;
  const shiftCutoffIso = `${morningDate}T07:00:00${offset}`;
  return {
    morningDate,
    timezone: offset,
    shiftStartIso,
    shiftCutoffIso,
    shiftStartMs: Date.parse(shiftStartIso),
    shiftCutoffMs: Date.parse(shiftCutoffIso),
  };
}

/**
 * Given an event timestamp and hotel timezone, returns the morningDate (YYYY-MM-DD)
 * whose 07:00 handover owns this event.
 * Example (+08:00):
 * - 2026-05-28T23:30:00+08:00 -> 2026-05-29
 * - 2026-05-29T06:59:00+08:00 -> 2026-05-29
 * - 2026-05-29T07:00:00+08:00 -> 2026-05-29
 * - 2026-05-29T07:01:00+08:00 -> 2026-05-30
 */
export function eventOwnerMorningDate(
  timestampIso: string,
  hotelTimezone: string,
): string {
  const utcMs = Date.parse(timestampIso);
  const localMs = utcMs + offsetToMinutes(hotelTimezone) * 60_000;
  const localDate = new Date(localMs);
  const y = localDate.getUTCFullYear();
  const m = localDate.getUTCMonth() + 1;
  const d = localDate.getUTCDate();
  const hh = localDate.getUTCHours();
  const mm = localDate.getUTCMinutes();
  const ss = localDate.getUTCSeconds();
  const ms = localDate.getUTCMilliseconds();

  const calDate = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const isAfterSevenAm =
    hh > 7 || (hh === 7 && (mm > 0 || ss > 0 || ms > 0));
  return isAfterSevenAm ? addDaysCalendar(calDate, 1) : calDate;
}

export interface PartitionedEvent {
  event: RawEvent;
  epochMs: number;
  ownerMorningDate: string;
  bucket: 'current_shift' | 'prior_history';
}

export interface TemporalFilterResult {
  window: ShiftWindow;
  included: PartitionedEvent[];
  excludedFuture: RawEvent[];
}

export function filterAndSortEvents(
  events: RawEvent[],
  morningDate: string,
  timezone: string,
): TemporalFilterResult {
  const window = computeShiftWindow(morningDate, timezone);
  const included: PartitionedEvent[] = [];
  const excludedFuture: RawEvent[] = [];

  for (const event of events) {
    const epochMs = Date.parse(event.timestamp);
    if (epochMs > window.shiftCutoffMs) {
      excludedFuture.push(event);
      continue;
    }
    const ownerMorning = eventOwnerMorningDate(event.timestamp, window.timezone);
    const bucket =
      epochMs > window.shiftStartMs ? 'current_shift' : 'prior_history';
    included.push({
      event,
      epochMs,
      ownerMorningDate: ownerMorning,
      bucket,
    });
  }

  included.sort((a, b) => a.epochMs - b.epochMs);

  return { window, included, excludedFuture };
}
