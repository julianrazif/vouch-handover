export interface ProseChunk {
  id: string;
  text: string;
  sectionHeader: string | null;
  shiftMorningDate: string | null;
  bucket: 'current_shift' | 'prior_history' | 'unknown_date';
}

export interface ParsedProseResult {
  included: ProseChunk[];
  excludedFuture: ProseChunk[];
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Extracts the shift morning date from a prose section header, if present.
 * Handles forms such as:
 * - "Night of Wed 27 May → morning Thu 28 May"
 * - "2026-05-28"
 * - "Morning of 28 May 2026"
 * - "May 28, 2026"
 */
export function inferHeaderMorningDate(
  header: string,
  referenceMorningDate: string,
): string | null {
  const refYear = Number(referenceMorningDate.slice(0, 4));

  // Prefer the part after an arrow (→ / ->) if present, since it represents the morning date.
  const arrowParts = header.split(/(?:→|->)/);
  const primary = arrowParts.length > 1 ? arrowParts[arrowParts.length - 1] : header;

  const isoMatches = primary.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatches) {
    return isoMatches[1];
  }

  // "28 May 2026" or "28 May"
  const dmyRe = /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/i;
  const dmyMatch = primary.match(dmyRe);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = MONTHS[dmyMatch[2].toLowerCase()];
    const year = dmyMatch[3] ? Number(dmyMatch[3]) : refYear;
    if (month && day >= 1 && day <= 31) {
      return formatDate(year, month, day);
    }
  }

  // "May 28, 2026" or "May 28"
  const mdyRe = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/i;
  const mdyMatch = primary.match(mdyRe);
  if (mdyMatch) {
    const month = MONTHS[mdyMatch[1].toLowerCase()];
    const day = Number(mdyMatch[2]);
    const year = mdyMatch[3] ? Number(mdyMatch[3]) : refYear;
    if (month && day >= 1 && day <= 31) {
      return formatDate(year, month, day);
    }
  }

  return null;
}

function isBoilerplateLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^-{3,}$/.test(trimmed)) return true;
  if (trimmed.startsWith('>')) return true;
  if (/^#\s+/.test(trimmed)) return true; // Top-level doc title
  return false;
}

/**
 * Splits free-text prose logs into atomic verbatim chunks with stable IDs (log_0001, log_0002, ...).
 * Preserves section header date context so future-dated prose sections can be excluded cleanly.
 */
export function parseProseLogs(
  proseText: string,
  morningDate: string,
): ParsedProseResult {
  const trimmed = proseText.trim();
  if (!trimmed) {
    return { included: [], excludedFuture: [] };
  }

  const lines = proseText.replace(/\r\n/g, '\n').split('\n');
  let currentHeader: string | null = null;
  let currentShiftMorning: string | null = null;

  const rawEntries: Array<{
    text: string;
    sectionHeader: string | null;
    shiftMorningDate: string | null;
  }> = [];

  let buffer: string[] = [];

  const flushBuffer = () => {
    const joined = buffer.join('\n').trim();
    buffer = [];
    if (!joined) return;
    // Skip short purely-transitional lead-in lines like "Few things to pass on:"
    if (/^(?:few things to pass on|things to pass on|notes):?$/i.test(joined)) {
      return;
    }
    rawEntries.push({
      text: joined,
      sectionHeader: currentHeader,
      shiftMorningDate: currentShiftMorning,
    });
  };

  for (const line of lines) {
    const stripped = line.trim();

    // Section heading (## or ###)
    const headingMatch = stripped.match(/^#{2,3}\s+(.+)$/);
    if (headingMatch) {
      flushBuffer();
      currentHeader = headingMatch[1].trim();
      currentShiftMorning = inferHeaderMorningDate(currentHeader, morningDate);
      continue;
    }

    if (isBoilerplateLine(stripped)) {
      flushBuffer();
      continue;
    }

    // Bullet item starts a new atomic entry
    const bulletMatch = stripped.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      flushBuffer();
      buffer.push(bulletMatch[1].trim());
      continue;
    }

    // Continuation line inside a paragraph or bullet
    buffer.push(stripped);
  }
  flushBuffer();

  const included: ProseChunk[] = [];
  const excludedFuture: ProseChunk[] = [];

  rawEntries.forEach((entry, index) => {
    const id = `log_${String(index + 1).padStart(4, '0')}`;
    if (entry.shiftMorningDate && entry.shiftMorningDate > morningDate) {
      excludedFuture.push({
        id,
        text: entry.text,
        sectionHeader: entry.sectionHeader,
        shiftMorningDate: entry.shiftMorningDate,
        bucket: 'current_shift',
      });
      return;
    }

    let bucket: ProseChunk['bucket'] = 'unknown_date';
    if (entry.shiftMorningDate) {
      bucket =
        entry.shiftMorningDate === morningDate
          ? 'current_shift'
          : 'prior_history';
    }

    included.push({
      id,
      text: entry.text,
      sectionHeader: entry.sectionHeader,
      shiftMorningDate: entry.shiftMorningDate,
      bucket,
    });
  });

  return { included, excludedFuture };
}
