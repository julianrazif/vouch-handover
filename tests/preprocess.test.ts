import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HandoverRequestSchema } from '../src/server/schema.js';
import { filterAndSortEvents } from '../src/server/time.js';
import { parseProseLogs } from '../src/server/prose.js';

const eventsFile = JSON.parse(
  fs.readFileSync(path.resolve('data/events.json'), 'utf8'),
);
const proseFile = fs.readFileSync(
  path.resolve('data/night-logs.md'),
  'utf8',
);

describe('Schema & Temporal Filtering', () => {
  it('accepts valid sample payload and rejects invalid dates/offsets', () => {
    const valid = HandoverRequestSchema.safeParse({
      hotel: eventsFile.hotel,
      events: eventsFile.events,
      proseText: proseFile,
      morningDate: '2026-05-30',
    });
    expect(valid.success).toBe(true);

    const badDate = HandoverRequestSchema.safeParse({
      hotel: eventsFile.hotel,
      events: [],
      proseText: '',
      morningDate: '2026-02-30',
    });
    expect(badDate.success).toBe(false);

    const badOffset = HandoverRequestSchema.safeParse({
      hotel: { ...eventsFile.hotel, timezone: 'Asia/Singapore' },
      events: [],
      proseText: '',
      morningDate: '2026-05-30',
    });
    expect(badOffset.success).toBe(false);

    const badTimestamp = HandoverRequestSchema.safeParse({
      hotel: eventsFile.hotel,
      events: [
        {
          id: 'evt_bad',
          timestamp: '2026-05-29 01:00:00',
          type: 'note',
          room: null,
          guest: null,
          description: 'missing iso offset',
          status: 'resolved',
        },
      ],
      proseText: '',
      morningDate: '2026-05-30',
    });
    expect(badTimestamp.success).toBe(false);
  });

  it('filters out-of-order future events strictly after 07:00 on 2026-05-29 while keeping evt_0024', () => {
    const res = filterAndSortEvents(
      eventsFile.events,
      '2026-05-29',
      '+08:00',
    );
    const includedIds = res.included.map((x) => x.event.id);
    const excludedIds = res.excludedFuture.map((x) => x.id);

    // evt_0014 is 2026-05-30T00:45:00+08:00 even though it sits among May 29 events
    expect(excludedIds).toContain('evt_0014');
    expect(excludedIds).toContain('evt_0018');
    expect(excludedIds).toContain('evt_0026');

    // evt_0024 is 2026-05-26T23:25:00+08:00 near the bottom of events.json
    expect(includedIds).toContain('evt_0024');
    expect(includedIds).toContain('evt_0013');
    expect(includedIds).toContain('evt_0017');

    // Chronological sorting preserved
    for (let i = 1; i < res.included.length; i++) {
      expect(res.included[i].epochMs).toBeGreaterThanOrEqual(
        res.included[i - 1].epochMs,
      );
    }

    // Current shift vs prior history classification for 2026-05-29
    const evt12 = res.included.find((x) => x.event.id === 'evt_0012')!;
    const evt24 = res.included.find((x) => x.event.id === 'evt_0024')!;
    expect(evt12.bucket).toBe('current_shift');
    expect(evt24.bucket).toBe('prior_history');
  });

  it('includes events at exact 07:00:00 cutoff and excludes 07:00:01', () => {
    const res = filterAndSortEvents(
      [
        {
          id: 'at_cutoff',
          timestamp: '2026-05-29T07:00:00+08:00',
          type: 'note',
          room: null,
          guest: null,
          description: 'exact cutoff',
          status: 'resolved',
        },
        {
          id: 'after_cutoff',
          timestamp: '2026-05-29T07:00:01+08:00',
          type: 'note',
          room: null,
          guest: null,
          description: 'one second after',
          status: 'resolved',
        },
      ],
      '2026-05-29',
      '+08:00',
    );
    expect(res.included.map((x) => x.event.id)).toEqual(['at_cutoff']);
    expect(res.excludedFuture.map((x) => x.id)).toEqual(['after_cutoff']);
  });
});

describe('Prose Parser', () => {
  it('parses relief night-logs.md into verbatim chunks with inferred shift morning 2026-05-28', () => {
    const parsed = parseProseLogs(proseFile, '2026-05-29');
    expect(parsed.excludedFuture).toHaveLength(0);
    expect(parsed.included.length).toBeGreaterThanOrEqual(8);

    // Every chunk is tagged with shiftMorningDate 2026-05-28 (prior_history relative to 2026-05-29)
    for (const chunk of parsed.included) {
      expect(chunk.shiftMorningDate).toBe('2026-05-28');
      expect(chunk.bucket).toBe('prior_history');
    }

    // Mandarin bullets preserved verbatim
    const mandarinSafe = parsed.included.find((c) => c.text.includes('208 房'));
    expect(mandarinSafe).toBeDefined();
    expect(mandarinSafe!.text).toContain('明天一早要退房赶飞机');

    // Exclude prose if morningDate is before 2026-05-28
    const beforeProse = parseProseLogs(proseFile, '2026-05-27');
    expect(beforeProse.included).toHaveLength(0);
    expect(beforeProse.excludedFuture.length).toBeGreaterThanOrEqual(8);
  });
});
