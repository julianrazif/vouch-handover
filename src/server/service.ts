import type { FastifyBaseLogger } from 'fastify';
import type { HandoverResponse } from '../shared/types.js';
import type { ValidatedHandoverRequest } from './schema.js';
import { filterAndSortEvents } from './time.js';
import { parseProseLogs } from './prose.js';
import type { Reconciler } from './llm.js';
import { verifyAndFinalizeHandover } from './verifier.js';

export async function generateHandover(
  req: ValidatedHandoverRequest,
  reconciler: Reconciler,
  logger: FastifyBaseLogger,
): Promise<HandoverResponse> {
  const startedAt = Date.now();

  const eventFilter = filterAndSortEvents(
    req.events,
    req.morningDate,
    req.hotel.timezone,
  );
  const proseFilter = parseProseLogs(req.proseText, req.morningDate);

  const totalRawInputs = req.events.length + (req.proseText.trim() ? 1 : 0);
  const totalIncludedInputs =
    eventFilter.included.length + proseFilter.included.length;

  // Empty feed handling: never claim "all clear"; emit explicit feed warning
  if (totalRawInputs === 0 || totalIncludedInputs === 0) {
    const durationMs = Date.now() - startedAt;
    const warningMsg =
      totalRawInputs === 0
        ? 'No input received; verify the feed.'
        : `No events or log entries found at or before ${eventFilter.window.shiftCutoffIso} (${eventFilter.excludedFuture.length} future event(s) and ${proseFilter.excludedFuture.length} future prose entry(s) excluded); verify the feed and selected morningDate.`;

    logger.warn(
      {
        event: 'handover.empty_feed',
        hotelId: req.hotel.id,
        hotelName: req.hotel.name,
        morningDate: req.morningDate,
        timezone: eventFilter.window.timezone,
        shiftCutoff: eventFilter.window.shiftCutoffIso,
        rawEventCount: req.events.length,
        includedEvents: eventFilter.included.length,
        excludedFutureEvents: eventFilter.excludedFuture.length,
        proseChunks: proseFilter.included.length,
        excludedFutureProseChunks: proseFilter.excludedFuture.length,
        durationMs,
      },
      'Handover request contained no eligible entries for requested morning window',
    );

    return {
      morningDate: req.morningDate,
      items: [],
      sources: {},
      warnings: [warningMsg],
      meta: {
        hotelId: req.hotel.id,
        hotelName: req.hotel.name,
        timezone: eventFilter.window.timezone,
        shiftCutoff: eventFilter.window.shiftCutoffIso,
        includedEvents: 0,
        excludedFutureEvents: eventFilter.excludedFuture.length,
        proseChunks: 0,
        excludedFutureProseChunks: proseFilter.excludedFuture.length,
        durationMs,
      },
    };
  }

  logger.info(
    {
      event: 'handover.preprocess_completed',
      hotelId: req.hotel.id,
      hotelName: req.hotel.name,
      morningDate: req.morningDate,
      timezone: eventFilter.window.timezone,
      shiftStart: eventFilter.window.shiftStartIso,
      shiftCutoff: eventFilter.window.shiftCutoffIso,
      includedEvents: eventFilter.included.length,
      excludedFutureEvents: eventFilter.excludedFuture.length,
      excludedFutureEventIds: eventFilter.excludedFuture.map((e) => e.id),
      proseChunks: proseFilter.included.length,
      excludedFutureProseChunks: proseFilter.excludedFuture.length,
      model: reconciler.modelName,
    },
    'Normalized events and prose chunks for handover reconciliation',
  );

  const llmOutput = await reconciler.reconcile({
    hotel: req.hotel,
    morningDate: req.morningDate,
    shiftStartIso: eventFilter.window.shiftStartIso,
    shiftCutoffIso: eventFilter.window.shiftCutoffIso,
    events: eventFilter.included,
    proseChunks: proseFilter.included,
  });

  const verified = verifyAndFinalizeHandover({
    llmOutput,
    includedEvents: eventFilter.included,
    includedProse: proseFilter.included,
  });

  const durationMs = Date.now() - startedAt;

  const priorityBreakdown = {
    act: verified.items.filter((i) => i.priority === 'act').length,
    pending: verified.items.filter((i) => i.priority === 'pending').length,
    fyi: verified.items.filter((i) => i.priority === 'fyi').length,
  };

  logger.info(
    {
      event: 'handover.generated',
      hotelId: req.hotel.id,
      hotelName: req.hotel.name,
      morningDate: req.morningDate,
      timezone: eventFilter.window.timezone,
      shiftCutoff: eventFilter.window.shiftCutoffIso,
      includedEvents: eventFilter.included.length,
      excludedFutureEvents: eventFilter.excludedFuture.length,
      proseChunks: proseFilter.included.length,
      itemCount: verified.items.length,
      priorityBreakdown,
      sourceCount: Object.keys(verified.sources).length,
      warningCount: verified.warnings.length,
      warnings: verified.warnings,
      model: reconciler.modelName,
      durationMs,
    },
    'Successfully generated and verified morning handover',
  );

  return {
    morningDate: req.morningDate,
    items: verified.items,
    sources: verified.sources,
    warnings: verified.warnings,
    meta: {
      hotelId: req.hotel.id,
      hotelName: req.hotel.name,
      timezone: eventFilter.window.timezone,
      shiftCutoff: eventFilter.window.shiftCutoffIso,
      includedEvents: eventFilter.included.length,
      excludedFutureEvents: eventFilter.excludedFuture.length,
      proseChunks: proseFilter.included.length,
      excludedFutureProseChunks: proseFilter.excludedFuture.length,
      model: reconciler.modelName,
      durationMs,
    },
  };
}
