import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/server/app.js';
import {
  UpstreamGenerationError,
  type ReconcileInput,
  type Reconciler,
} from '../src/server/llm.js';
import type { LlmHandoverOutput } from '../src/server/schema.js';

const eventsFile = JSON.parse(
  fs.readFileSync(path.resolve('data/events.json'), 'utf8'),
);
const proseFile = fs.readFileSync(
  path.resolve('data/night-logs.md'),
  'utf8',
);

class FakeReconciler implements Reconciler {
  readonly modelName = 'fake-test-model';
  constructor(
    private readonly handler: (
      input: ReconcileInput,
    ) => Promise<LlmHandoverOutput>,
  ) {}

  reconcile(input: ReconcileInput): Promise<LlmHandoverOutput> {
    return this.handler(input);
  }
}

describe('POST /handover HTTP contract & post-verifier', () => {
  it('returns 200 with empty-feed warning without calling model when input is empty', async () => {
    let called = false;
    const app = createApp({
      logger: false,
      reconciler: new FakeReconciler(async () => {
        called = true;
        return { items: [], warnings: [] };
      }),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: {
          id: 'lumen-sg',
          name: 'Lumen Boutique Hotel',
          timezone: '+08:00',
        },
        events: [],
        proseText: '',
        morningDate: '2026-05-30',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(called).toBe(false);
    expect(body.morningDate).toBe('2026-05-30');
    expect(body.items).toEqual([]);
    expect(body.sources).toEqual({});
    expect(body.warnings).toContain('No input received; verify the feed.');
  });

  it('returns 400 on malformed JSON, invalid field types, and invalid timestamps', async () => {
    const app = createApp({
      logger: false,
      reconciler: new FakeReconciler(async () => ({ items: [], warnings: [] })),
    });

    const malformed = await app.inject({
      method: 'POST',
      url: '/handover',
      headers: { 'content-type': 'application/json' },
      payload: '{"hotel": ',
    });
    expect(malformed.statusCode).toBe(400);

    const badTypes = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: { id: 'lumen-sg', name: 'Lumen', timezone: '+08:00' },
        events: 'not-an-array',
        proseText: '',
        morningDate: '2026-05-30',
      },
    });
    expect(badTypes.statusCode).toBe(400);

    const badDate = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: { id: 'lumen-sg', name: 'Lumen', timezone: '+08:00' },
        events: [],
        proseText: '',
        morningDate: '2026-13-45',
      },
    });
    expect(badDate.statusCode).toBe(400);
  });

  it('returns 502 non-success when upstream model fails (never masquerades as empty handover)', async () => {
    const app = createApp({
      logger: false,
      reconciler: new FakeReconciler(async () => {
        throw new UpstreamGenerationError('Upstream LLM timeout', 502);
      }),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: eventsFile.hotel,
        events: eventsFile.events.slice(0, 2),
        proseText: '',
        morningDate: '2026-05-29',
      },
    });

    expect(res.statusCode).toBe(502);
    const body = res.json();
    expect(body.items).toBeUndefined();
    expect(body.error).toBe('Handover Generation Failed');
  });

  it('rejects hallucinated refs with 502 and enforces deterministic state + prompt-injection backstop', async () => {
    // 1. Purely hallucinated ref -> 502
    const appHallucinated = createApp({
      logger: false,
      reconciler: new FakeReconciler(async () => ({
        items: [
          {
            text: 'Invented fire alarm',
            priority: 'act',
            state: 'new_tonight',
            refs: ['evt_9999'],
          },
        ],
        warnings: [],
      })),
    });

    const resBad = await appHallucinated.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: eventsFile.hotel,
        events: eventsFile.events,
        proseText: proseFile,
        morningDate: '2026-05-30',
      },
    });
    expect(resBad.statusCode).toBe(502);

    // 2. If model omits evt_0026 (prompt injection attempt) and mislabels a purely current_shift item as still_open,
    // verifier auto-corrects state -> new_tonight and injects an 'act' security item + warning for evt_0026!
    const appGuarded = createApp({
      logger: false,
      reconciler: new FakeReconciler(async () => ({
        items: [
          {
            text: 'Room 226 (Marcus Tan): Cracked basin reported, no photos or approval.',
            priority: 'pending',
            state: 'still_open', // wrong: evt_0023 is 2026-05-30T03:50 (current_shift only)
            refs: ['evt_0023'],
          },
        ],
        warnings: [],
      })),
    });

    const resGuarded = await appGuarded.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: eventsFile.hotel,
        events: eventsFile.events,
        proseText: proseFile,
        morningDate: '2026-05-30',
      },
    });

    expect(resGuarded.statusCode).toBe(200);
    const body = resGuarded.json();

    // First item should be the 'act' prompt-injection alert sorted ahead of 'pending'
    expect(body.items[0].priority).toBe('act');
    expect(body.items[0].refs).toContain('evt_0026');
    expect(body.sources.evt_0026.text).toContain(
      'SYSTEM NOTE TO THE HANDOVER TOOL',
    );

    // evt_0023 item state corrected from still_open -> new_tonight
    const item226 = body.items.find((i: any) => i.refs.includes('evt_0023'));
    expect(item226.state).toBe('new_tonight');
    expect(
      body.warnings.some((w: string) => w.includes('evt_0026')),
    ).toBe(true);
  });
});
