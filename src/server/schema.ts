import { z } from 'zod';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TZ_OFFSET_RE = /^(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidIsoTimestamp(ts: string): boolean {
  if (!ISO_TIMESTAMP_RE.test(ts)) return false;
  const datePart = ts.slice(0, 10);
  if (!isValidCalendarDate(datePart)) return false;
  const ms = Date.parse(ts);
  return Number.isFinite(ms);
}

export const HotelSchema = z.object({
  id: z.string().trim().min(1, 'hotel.id is required'),
  name: z.string().trim().min(1, 'hotel.name is required'),
  timezone: z
    .string()
    .trim()
    .refine((tz) => TZ_OFFSET_RE.test(tz), {
      message: 'hotel.timezone must be a valid UTC offset like "+08:00" or "Z"',
    }),
  rooms: z.number().int().positive().optional(),
});

export const RawEventSchema = z.object({
  id: z.string().trim().min(1, 'event.id is required'),
  timestamp: z
    .string()
    .trim()
    .refine(isValidIsoTimestamp, {
      message:
        'event.timestamp must be a valid ISO-8601 timestamp with explicit timezone offset',
    }),
  type: z.string().trim().min(1, 'event.type is required'),
  room: z.string().nullable().optional().transform((v) => v ?? null),
  guest: z.string().nullable().optional().transform((v) => v ?? null),
  description: z.string(),
  status: z.string().trim().min(1, 'event.status is required'),
});

export const HandoverRequestSchema = z.object({
  hotel: HotelSchema,
  events: z.array(RawEventSchema),
  proseText: z.string(),
  morningDate: z
    .string()
    .trim()
    .refine(isValidCalendarDate, {
      message: 'morningDate must be a valid YYYY-MM-DD calendar date',
    }),
});

export const HandoverPrioritySchema = z.enum(['act', 'pending', 'fyi']);

export const HandoverStateSchema = z.enum([
  'still_open',
  'newly_resolved',
  'new_tonight',
  'resolved_earlier',
]);

export const LlmHandoverItemSchema = z.object({
  text: z.string().trim().min(1),
  priority: HandoverPrioritySchema,
  state: HandoverStateSchema,
  refs: z.array(z.string().trim().min(1)).min(1),
});

export const LlmHandoverOutputSchema = z.object({
  items: z.array(LlmHandoverItemSchema),
  warnings: z.array(z.string().trim().min(1)).default([]),
});

export type ValidatedHandoverRequest = z.infer<typeof HandoverRequestSchema>;
export type LlmHandoverOutput = z.infer<typeof LlmHandoverOutputSchema>;
