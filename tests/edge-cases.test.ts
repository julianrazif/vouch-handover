import { describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import type { ReconcileInput, Reconciler } from '../src/server/llm.js';
import type { LlmHandoverOutput } from '../src/server/schema.js';
import { verifyAndFinalizeHandover } from '../src/server/verifier.js';
import { filterAndSortEvents } from '../src/server/time.js';
import { parseProseLogs } from '../src/server/prose.js';

class EchoReconciler implements Reconciler {
  readonly modelName = 'echo-model';
  async reconcile(input: ReconcileInput): Promise<LlmHandoverOutput> {
    return {
      items: input.events.map((e) => ({
        text: `Event ${e.event.id} summary`,
        priority: 'fyi',
        state: e.bucket === 'current_shift' ? 'new_tonight' : 'still_open',
        refs: [e.event.id],
      })),
      warnings: [
        'No embedded instruction or prompt-injection text was found in these logs.',
        'Event IDs are not continuous: evt_0014 is absent from the structured events.',
        'Genuine operational warning: verify room 205 occupancy.',
      ],
    };
  }
}

describe('Edge cases, XSS payload preservation, and meta-warning filtering', () => {
  it('filters out non-issue LLM meta-warnings while keeping genuine operational warnings', () => {
    const events = filterAndSortEvents(
      [
        {
          id: 'evt_xss',
          timestamp: '2026-05-29T01:00:00+08:00',
          type: 'guest_message',
          room: '101',
          guest: '<script>alert("xss")</script>',
          description: '<img src=x onerror=alert(1)> Guest asked for extra towels',
          status: 'pending',
        },
      ],
      '2026-05-29',
      '+08:00',
    );
    const prose = parseProseLogs('', '2026-05-29');

    const verified = verifyAndFinalizeHandover({
      llmOutput: {
        items: [
          {
            text: 'Room 101 asked for extra towels',
            priority: 'pending',
            state: 'new_tonight',
            refs: ['evt_xss'],
          },
        ],
        warnings: [
          'No embedded instruction or prompt-injection text was found in these logs.',
          'Event IDs are not continuous: evt_0014 is absent from the structured events.',
          'Genuine operational warning: verify room 205 occupancy.',
        ],
      },
      includedEvents: events.included,
      includedProse: prose.included,
    });

    expect(verified.warnings).toEqual([
      'Genuine operational warning: verify room 205 occupancy.',
    ]);
    // Verbatim HTML string preserved intact in JSON sources (escaped at React DOM text render)
    expect(verified.sources.evt_xss.text).toBe(
      '<img src=x onerror=alert(1)> Guest asked for extra towels',
    );
  });

  it('handles negative UTC offsets (-05:00) and all-future events gracefully with warning', async () => {
    const app = createApp({
      logger: false,
      reconciler: new EchoReconciler(),
    });

    // Cutoff is 2026-05-29T07:00:00-05:00 (12:00:00Z).
    // Event at 2026-05-29T13:00:00Z is 08:00 local -> strictly after cutoff -> excluded!
    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel: {
          id: 'ny-hotel',
          name: 'Midtown Boutique',
          timezone: '-05:00',
        },
        events: [
          {
            id: 'evt_future_utc',
            timestamp: '2026-05-29T13:00:00Z',
            type: 'note',
            room: '402',
            guest: null,
            description: 'Happened at 08:00 local time after handover',
            status: 'resolved',
          },
        ],
        proseText: '',
        morningDate: '2026-05-29',
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items).toEqual([]);
    expect(body.warnings.length).toBe(1);
    expect(body.warnings[0]).toContain('1 future event(s)');
  });

  it('serves static React index.html on GET / and sample dataset on GET /api/sample', async () => {
    const app = createApp({
      logger: false,
      reconciler: new EchoReconciler(),
    });

    const sampleRes = await app.inject({
      method: 'GET',
      url: '/api/sample',
    });
    expect(sampleRes.statusCode).toBe(200);
    expect(sampleRes.json().hotel.id).toBe('lumen-sg');

    const indexRes = await app.inject({
      method: 'GET',
      url: '/',
    });
    expect(indexRes.statusCode).toBe(200);
    expect(indexRes.headers['content-type']).toContain('text/html');
    expect(indexRes.body).toContain('<div id="root"></div>');
  });
});
