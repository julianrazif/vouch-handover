import React, { useCallback, useEffect, useState } from 'react';
import type {
  HandoverItem,
  HandoverPriority,
  HandoverResponse,
  HandoverState,
  HotelInfo,
  RawEvent,
  SourceEntry,
} from '../shared/types';

interface SampleResponse {
  hotel: HotelInfo;
  events: RawEvent[];
  proseText: string;
  availableMornings: string[];
}

const STATE_LABELS: Record<HandoverState, string> = {
  still_open: 'Still Open',
  new_tonight: 'New Tonight',
  newly_resolved: 'Newly Resolved',
  resolved_earlier: 'Resolved Earlier',
};

const PRIORITY_META: Array<{
  key: HandoverPriority;
  title: string;
  description: string;
}> = [
  {
    key: 'act',
    title: 'Act Immediately',
    description: 'Urgent guest, financial, compliance, or discrepancy items',
  },
  {
    key: 'pending',
    title: 'Pending Follow-Up',
    description: 'Scheduled repairs, unverified reports, and open check-ins',
  },
  {
    key: 'fyi',
    title: 'FYI & Resolved',
    description: 'Resolved items and routine shift notes',
  },
];

function EvidenceItemCard({
  item,
  sources,
}: {
  item: HandoverItem;
  sources: Record<string, SourceEntry>;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <article className={`item-card priority-${item.priority}`}>
      <div className="item-top">
        <div className="badges">
          <span className={`badge-priority ${item.priority}`}>
            {item.priority}
          </span>
          <span className="badge-state">{STATE_LABELS[item.state]}</span>
        </div>
        <button
          type="button"
          className={`ref-chip ${expanded ? 'active' : ''}`}
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
        >
          {expanded
            ? 'Hide evidence'
            : `Inspect ${item.refs.length} source${item.refs.length === 1 ? '' : 's'}`}
        </button>
      </div>

      {/* Rendered as plain React text node — auto-escaped against HTML/XSS */}
      <p className="item-text">{item.text}</p>

      <div className="refs-bar">
        <span className="refs-label">Refs:</span>
        {item.refs.map((refId) => (
          <button
            key={refId}
            type="button"
            className={`ref-chip ${expanded ? 'active' : ''}`}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {refId}
          </button>
        ))}
      </div>

      {expanded && (
        <div className="evidence-drawer">
          {item.refs.map((refId) => {
            const src = sources[refId];
            return (
              <div key={refId} className="evidence-entry">
                <div className="evidence-meta">
                  <strong>{refId}</strong>
                  {src?.kind && <span>kind: {src.kind}</span>}
                  {src?.timestamp && <span>ts: {src.timestamp}</span>}
                  {src?.shiftMorning && (
                    <span>shift morning: {src.shiftMorning}</span>
                  )}
                  {src?.room && <span>room: {src.room}</span>}
                  {src?.guest && <span>guest: {src.guest}</span>}
                </div>
                {/* Verbatim untrusted source rendered strictly as escaped text */}
                <pre className="evidence-verbatim">
                  {src ? src.text : '(Source excerpt unavailable)'}
                </pre>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

export function App() {
  const [sample, setSample] = useState<SampleResponse | null>(null);
  const [morningDate, setMorningDate] = useState('2026-05-30');
  const [eventsJsonText, setEventsJsonText] = useState('');
  const [proseText, setProseText] = useState('');
  const [showEditor, setShowEditor] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<HandoverResponse | null>(null);

  const runHandover = useCallback(
    async (
      targetMorning: string,
      hotel: HotelInfo,
      rawEventsJson: string,
      rawProse: string,
    ) => {
      setLoading(true);
      setError(null);

      let parsedEvents: RawEvent[];
      try {
        parsedEvents = JSON.parse(rawEventsJson);
      } catch (e) {
        setLoading(false);
        setError(
          `Invalid Events JSON in editor: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }

      try {
        const resp = await fetch('/handover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hotel,
            events: parsedEvents,
            proseText: rawProse,
            morningDate: targetMorning,
          }),
        });

        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          const msg =
            data?.message ||
            data?.error ||
            `Request failed with HTTP ${resp.status}`;
          throw new Error(`HTTP ${resp.status}: ${msg}`);
        }

        setResult(data as HandoverResponse);
      } catch (err) {
        setResult(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Load bundled sample data on mount and immediately generate morning 2026-05-30
  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch('/api/sample');
        if (!res.ok) {
          throw new Error(`Failed to load sample dataset (HTTP ${res.status})`);
        }
        const data = (await res.json()) as SampleResponse;
        if (!active) return;
        const formattedEvents = JSON.stringify(data.events, null, 2);
        setSample(data);
        setEventsJsonText(formattedEvents);
        setProseText(data.proseText);
        await runHandover(
          '2026-05-30',
          data.hotel,
          formattedEvents,
          data.proseText,
        );
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [runHandover]);

  const handleGenerate = () => {
    if (!sample) return;
    void runHandover(morningDate, sample.hotel, eventsJsonText, proseText);
  };

  const handleQuickMorning = (date: string) => {
    setMorningDate(date);
    if (!sample) return;
    void runHandover(date, sample.hotel, eventsJsonText, proseText);
  };

  const handleResetSample = () => {
    if (!sample) return;
    const formatted = JSON.stringify(sample.events, null, 2);
    setEventsJsonText(formatted);
    setProseText(sample.proseText);
  };

  return (
    <div className="container">
      <header className="header">
        <div>
          <h1>Night-Shift Handover</h1>
          <p className="subtitle">
            {sample
              ? `${sample.hotel.name} (${sample.hotel.id}) · Cutoff 07:00 ${sample.hotel.timezone}`
              : 'Loading hotel configuration…'}
          </p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => setShowEditor((prev) => !prev)}
        >
          {showEditor ? 'Hide Payload Editor' : 'Inspect / Edit Input Payload'}
        </button>
      </header>

      <section className="controls-card">
        <div className="controls-row">
          <div className="field">
            <label htmlFor="morningDate">Handover Morning</label>
            <input
              id="morningDate"
              type="date"
              value={morningDate}
              onChange={(e) => setMorningDate(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Quick Select</label>
            <div className="preset-group">
              {(sample?.availableMornings ?? ['2026-05-29', '2026-05-30']).map(
                (d) => (
                  <button
                    key={d}
                    type="button"
                    className={`btn ${morningDate === d ? 'btn-active' : ''}`}
                    disabled={loading}
                    onClick={() => handleQuickMorning(d)}
                  >
                    {d}
                  </button>
                ),
              )}
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            disabled={loading || !sample}
            onClick={handleGenerate}
          >
            {loading ? 'Generating…' : 'Generate Handover'}
          </button>
        </div>

        {showEditor && (
          <div className="editor-panel">
            <div className="field">
              <label htmlFor="eventsEditor">Structured Events (JSON array)</label>
              <textarea
                id="eventsEditor"
                value={eventsJsonText}
                onChange={(e) => setEventsJsonText(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="proseEditor">
                Relief Staff Free-Text Logs (proseText)
              </label>
              <textarea
                id="proseEditor"
                value={proseText}
                onChange={(e) => setProseText(e.target.value)}
              />
            </div>
            <div>
              <button type="button" className="btn" onClick={handleResetSample}>
                Reset to Sample Data
              </button>
            </div>
          </div>
        )}
      </section>

      {loading && (
        <div className="status-banner loading-banner" role="status">
          <span>
            Reconciling structured events and relief logs for{' '}
            <strong>{morningDate}</strong> (07:00 cutoff)…
          </span>
        </div>
      )}

      {error && (
        <div className="status-banner error-banner" role="alert">
          <div>
            <strong>Handover generation failed:</strong> {error}
          </div>
          <button
            type="button"
            className="btn"
            disabled={loading}
            onClick={handleGenerate}
          >
            Retry
          </button>
        </div>
      )}

      {!loading && result && (
        <>
          {result.meta && (
            <div className="meta-bar">
              <span className="meta-pill">
                Morning: {result.morningDate}
              </span>
              <span className="meta-pill">
                Cutoff: {result.meta.shiftCutoff}
              </span>
              <span className="meta-pill">
                Events: {result.meta.includedEvents} included /{' '}
                {result.meta.excludedFutureEvents} future excluded
              </span>
              <span className="meta-pill">
                Prose chunks: {result.meta.proseChunks}
              </span>
              <span className="meta-pill">
                Latency: {(result.meta.durationMs / 1000).toFixed(1)}s
              </span>
            </div>
          )}

          {result.warnings.length > 0 && (
            <section className="warnings-box" aria-label="Handover warnings">
              <h3>Operational & Data Warnings ({result.warnings.length})</h3>
              <ul>
                {result.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </section>
          )}

          {result.items.length === 0 ? (
            <div className="empty-state">
              <p>
                No handover items generated for{' '}
                <strong>{result.morningDate}</strong>. Check warnings above
                before assuming all clear.
              </p>
            </div>
          ) : (
            PRIORITY_META.map((group) => {
              const items = result.items.filter(
                (i) => i.priority === group.key,
              );
              if (items.length === 0) return null;
              return (
                <section key={group.key} className="section-group">
                  <div className="section-header">
                    <h2>{group.title}</h2>
                    <span className="count-pill">{items.length}</span>
                  </div>
                  {items.map((item, idx) => (
                    <EvidenceItemCard
                      key={`${group.key}-${idx}`}
                      item={item}
                      sources={result.sources}
                    />
                  ))}
                </section>
              );
            })
          )}
        </>
      )}
    </div>
  );
}
