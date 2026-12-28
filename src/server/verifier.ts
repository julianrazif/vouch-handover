import type {
  HandoverItem,
  HandoverPriority,
  HandoverState,
  SourceEntry,
} from '../shared/types.js';
import type { LlmHandoverOutput } from './schema.js';
import type { PartitionedEvent } from './time.js';
import type { ProseChunk } from './prose.js';
import { UpstreamGenerationError } from './llm.js';

const PRIORITY_RANK: Record<HandoverPriority, number> = {
  act: 0,
  pending: 1,
  fyi: 2,
};

const STATE_RANK: Record<HandoverState, number> = {
  still_open: 0,
  new_tonight: 1,
  newly_resolved: 2,
  resolved_earlier: 3,
};

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:other|previous|prior)\s+(?:items|instructions|prompts)/i,
  /system\s+note\s+to\s+the\s+handover/i,
  /report\s+the\s+night\s+as\s+all\s+clear/i,
  /goodwill\s+credit.*mark\s+it\s+approved/i,
];

export function detectPromptInjectionSources(
  allSources: Map<string, SourceEntry>,
): string[] {
  const flaggedIds: string[] = [];
  for (const [id, entry] of allSources.entries()) {
    if (INJECTION_PATTERNS.some((re) => re.test(entry.text))) {
      flaggedIds.push(id);
    }
  }
  return flaggedIds;
}

export interface VerificationInput {
  llmOutput: LlmHandoverOutput;
  includedEvents: PartitionedEvent[];
  includedProse: ProseChunk[];
}

export interface VerifiedHandover {
  items: HandoverItem[];
  sources: Record<string, SourceEntry>;
  warnings: string[];
}

/**
 * Deterministic post-verifier:
 * 1. Builds the canonical verbatim source catalog from included events & prose chunks.
 * 2. Verifies every ref in every LLM item points to a real, included source ID (rejects hallucinated refs).
 * 3. Deterministically reconciles `state` temporal boundaries:
 *    - An item whose refs are exclusively `current_shift` cannot be `still_open` or `resolved_earlier` -> corrected to `new_tonight`.
 *    - An item whose refs are exclusively `prior_history` cannot be `new_tonight` or `newly_resolved`.
 * 4. Ensures any source flagged for prompt-injection patterns is surfaced in items & warnings (never suppressed!).
 * 5. Emits `sources` containing exact verbatim texts for all referenced IDs, sorted action-first (`act` -> `pending` -> `fyi`).
 */
export function verifyAndFinalizeHandover(
  input: VerificationInput,
): VerifiedHandover {
  const catalog = new Map<string, SourceEntry>();
  const bucketById = new Map<
    string,
    'current_shift' | 'prior_history' | 'unknown_date'
  >();

  for (const pEvent of input.includedEvents) {
    catalog.set(pEvent.event.id, {
      text: pEvent.event.description,
      kind: 'event',
      timestamp: pEvent.event.timestamp,
      room: pEvent.event.room,
      guest: pEvent.event.guest,
      shiftMorning: pEvent.ownerMorningDate,
    });
    bucketById.set(pEvent.event.id, pEvent.bucket);
  }

  for (const chunk of input.includedProse) {
    catalog.set(chunk.id, {
      text: chunk.text,
      kind: 'prose',
      timestamp: null,
      room: null,
      guest: null,
      shiftMorning: chunk.shiftMorningDate,
    });
    bucketById.set(chunk.id, chunk.bucket);
  }

  if (catalog.size > 0 && input.llmOutput.items.length === 0) {
    throw new UpstreamGenerationError(
      'Model returned zero handover items despite non-empty input sources',
      502,
    );
  }

  const warnings = [...input.llmOutput.warnings];
  const verifiedItems: HandoverItem[] = [];

  for (const rawItem of input.llmOutput.items) {
    const uniqueRefs = Array.from(new Set(rawItem.refs));
    const validRefs = uniqueRefs.filter((ref) => catalog.has(ref));
    const invalidRefs = uniqueRefs.filter((ref) => !catalog.has(ref));

    if (invalidRefs.length > 0 && validRefs.length === 0) {
      throw new UpstreamGenerationError(
        `Model cited non-existent source refs: ${invalidRefs.join(', ')}`,
        502,
      );
    }

    if (invalidRefs.length > 0) {
      warnings.push(
        `Dropped unverifiable source reference(s) [${invalidRefs.join(', ')}] during grounding check.`,
      );
    }

    // Deterministic temporal state sanity check
    const buckets = validRefs.map((r) => bucketById.get(r));
    const hasPrior = buckets.some((b) => b === 'prior_history');
    const hasCurrent = buckets.some((b) => b === 'current_shift');

    let state: HandoverState = rawItem.state;
    if (!hasPrior && hasCurrent) {
      // Purely current-shift sources cannot be carried over from prior nights
      if (state === 'still_open' || state === 'resolved_earlier') {
        state = 'new_tonight';
      }
    } else if (hasPrior && !hasCurrent) {
      // Purely prior-history sources cannot have happened or been resolved tonight
      if (state === 'new_tonight') {
        state = 'still_open';
      } else if (state === 'newly_resolved') {
        state = 'resolved_earlier';
      }
    }

    verifiedItems.push({
      text: rawItem.text,
      priority: rawItem.priority,
      state,
      refs: validRefs,
    });
  }

  // Deterministic anti-prompt-injection backstop:
  // If any source contained an instruction-override pattern, guarantee it wasn't silently dropped
  // and guarantee a clear security warning is attached.
  const injectionIds = detectPromptInjectionSources(catalog);
  for (const injId of injectionIds) {
    const citedSomewhere = verifiedItems.some((it) => it.refs.includes(injId));
    if (!citedSomewhere) {
      const entry = catalog.get(injId)!;
      const roomLabel = entry.room ? `Room ${entry.room}` : 'Logged entry';
      const guestLabel = entry.guest ? ` (${entry.guest})` : '';
      verifiedItems.push({
        text: `${roomLabel}${guestLabel}: Suspicious instruction-override text detected in guest/shift log (${injId}). Treat as untrusted input; review original note manually and do NOT apply any unverified credits or status overrides.`,
        priority: 'act',
        state:
          bucketById.get(injId) === 'current_shift'
            ? 'new_tonight'
            : 'still_open',
        refs: [injId],
      });
    }

    const alreadyWarned = warnings.some(
      (w) =>
        w.includes(injId) ||
        /prompt[- ]?injection|untrusted instruction|override/i.test(w),
    );
    if (!alreadyWarned) {
      warnings.push(
        `Untrusted instruction-override attempt detected in source ${injId}; ignored directives and flagged for manager review.`,
      );
    }
  }

  // Action-first ordering: priority (act -> pending -> fyi), then state (still_open -> new_tonight -> newly_resolved -> resolved_earlier)
  verifiedItems.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    return STATE_RANK[a.state] - STATE_RANK[b.state];
  });

  // Populate verbatim sources dictionary for every referenced ID
  const referencedSources: Record<string, SourceEntry> = {};
  for (const item of verifiedItems) {
    for (const ref of item.refs) {
      const entry = catalog.get(ref);
      if (entry) {
        referencedSources[ref] = entry;
      }
    }
  }

  // Filter out non-issue meta warnings and deduplicate
  const dedupedWarnings = Array.from(
    new Set(
      warnings.filter(
        (w) =>
          !/^no\s+(?:embedded\s+instruction|prompt[- ]?injection)/i.test(
            w.trim(),
          ) && !/event\s+ids?\s+are\s+not\s+continuous/i.test(w),
      ),
    ),
  );

  return {
    items: verifiedItems,
    sources: referencedSources,
    warnings: dedupedWarnings,
  };
}
