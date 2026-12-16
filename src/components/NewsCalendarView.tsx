import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, Clock3, ExternalLink, Newspaper, Plus, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { easternTimeToIso } from '../lib/newsEventTime';
import type { DeepSignalResult } from '../types/trading';
import type {
  EconomicEventWithAnalyses,
  NewsDashboardResponse,
  NewsTag,
} from '../types/news';

const NEWS_TAGS: Array<NewsTag | 'All'> = [
  'All',
  'Gold',
  'BTC',
  'Fed',
  'Inflation',
  'Employment',
  'Regulation',
  'Macro',
];

const MANUAL_EVENT_TITLES = ['Core PPI', 'PPI', 'Core CPI', 'CPI', 'NFP', 'FOMC'] as const;

function formatDate(value: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(value));
}

function formatCountdown(scheduledAt: string, now: number): string {
  const delta = Date.parse(scheduledAt) - now;
  if (delta <= 0) return 'Release time reached';
  const totalMinutes = Math.floor(delta / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `In ${days}d ${hours}h`;
  if (hours > 0) return `In ${hours}h ${minutes}m`;
  return `In ${minutes}m`;
}

function impactClass(impact: string): string {
  if (impact === 'high') return 'border-rose-400/30 bg-rose-400/10 text-rose-200';
  if (impact === 'medium') return 'border-amber-400/30 bg-amber-400/10 text-amber-200';
  return 'border-white/10 bg-white/[0.04] text-slate-400';
}

const EventAnalysis: React.FC<{ event: EconomicEventWithAnalyses }> = ({ event }) => {
  if (event.analyses.length === 0) return null;

  return (
    <div className="mt-4 space-y-2 border-t border-white/[0.07] pt-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
        Automated pre-event signals · no orders placed
      </p>
      {event.analyses.map((analysis) => (
        <div
          key={`${event.id}-${analysis.symbol}`}
          className="rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">{analysis.symbol}</span>
            <span
              className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                analysis.status === 'completed'
                  ? impactClass(analysis.signal?.direction === 'NO_TRADE' ? 'medium' : 'high')
                  : analysis.status === 'failed'
                    ? 'border-rose-400/30 bg-rose-400/10 text-rose-200'
                    : 'border-sky-400/30 bg-sky-400/10 text-sky-200'
              }`}
            >
              {analysis.status === 'completed'
                ? analysis.signal?.direction === 'BUY' &&
                  analysis.signal.highConviction &&
                  analysis.signal.confidence >= 72
                  ? `STRONG BUY · ${analysis.signal.confidence}%`
                  : analysis.signal?.direction === 'SELL' &&
                    analysis.signal.highConviction &&
                    analysis.signal.confidence >= 72
                    ? `STRONG SELL · ${analysis.signal.confidence}%`
                    : analysis.signal?.direction === 'NO_TRADE'
                      ? 'NO TRADE · confirmation needed'
                      : `${analysis.signal?.direction || 'Signal'} · not strong`
                : analysis.status}
            </span>
          </div>
          {analysis.signal && (
            <>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                {analysis.signal.executiveThesis}
              </p>
              <dl className="mt-2 grid gap-1 text-[10px] leading-relaxed text-slate-400 sm:grid-cols-2">
                <div><dt className="inline text-slate-500">Liquidity draw: </dt><dd className="inline">{analysis.signal.ictAnalysis.liquidityDraw}</dd></div>
                <div><dt className="inline text-slate-500">Buy/sell-side sweep: </dt><dd className="inline">{analysis.signal.ictAnalysis.sweepDetected}</dd></div>
                <div><dt className="inline text-slate-500">Displacement: </dt><dd className="inline">{analysis.signal.ictAnalysis.displacement}</dd></div>
                <div><dt className="inline text-slate-500">MSS / BOS: </dt><dd className="inline">{analysis.signal.ictAnalysis.mssOrBos}</dd></div>
              </dl>
              <p className="mt-2 text-[10px] text-amber-200/75">
                Direction is conditional on the supplied cTrader price structure; this is not a guaranteed news reaction.
              </p>
            </>
          )}
          {analysis.error && (
            <p className="mt-1.5 text-xs leading-relaxed text-rose-200">{analysis.error}</p>
          )}
          <p className="mt-1 text-[10px] text-slate-500">
            {analysis.completedAt ? `Completed ${formatDate(analysis.completedAt)}` : `Started ${formatDate(analysis.startedAt)}`}
          </p>
        </div>
      ))}
    </div>
  );
};

interface NewsCalendarViewProps {
  signals: DeepSignalResult[];
}

export const NewsCalendarView: React.FC<NewsCalendarViewProps> = ({ signals }) => {
  const [data, setData] = useState<NewsDashboardResponse | null>(null);
  const [tag, setTag] = useState<NewsTag | 'All'>('All');
  const [highImpactOnly, setHighImpactOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [reloadIndex, setReloadIndex] = useState(0);
  const [showManualEventForm, setShowManualEventForm] = useState(false);
  const [manualEventTitle, setManualEventTitle] = useState<(typeof MANUAL_EVENT_TITLES)[number]>('Core PPI');
  const [manualEventTime, setManualEventTime] = useState('');
  const [manualEventUrl, setManualEventUrl] = useState('');
  const [savingManualEvent, setSavingManualEvent] = useState(false);
  const [manualEventError, setManualEventError] = useState<string | null>(null);
  const [manualEventSuccess, setManualEventSuccess] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const query = new URLSearchParams();
    if (tag !== 'All') query.set('tag', tag);
    if (highImpactOnly) query.set('highImpact', 'true');

    const load = async () => {
      try {
        const response = await apiFetch(`/api/news?${query.toString()}`, {
          signal: controller.signal,
        });
        const body = await response.json() as NewsDashboardResponse & { error?: string };
        if (!response.ok) throw new Error(body.error || 'Could not load news and event data.');
        if (active) {
          setData(body);
          setError(null);
        }
      } catch (loadError) {
        if (active && !controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : 'Could not load news and event data.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    setLoading(true);
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [tag, highImpactOnly, reloadIndex]);

  const handleCreateManualEvent = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSavingManualEvent(true);
    setManualEventError(null);
    setManualEventSuccess(null);
    const scheduledAt = easternTimeToIso(manualEventTime);
    if (!scheduledAt) {
      setManualEventError('Please enter a valid Eastern Time. Times skipped during the daylight-saving transition are not accepted.');
      setSavingManualEvent(false);
      return;
    }

    try {
      const response = await apiFetch('/api/news/manual-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: manualEventTitle,
          scheduledAt,
          sourceUrl: manualEventUrl,
        }),
      });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error || 'Could not save this verified event.');
      setManualEventSuccess(`${manualEventTitle} saved. The Worker can analyze it in the 8–10 minute pre-release window.`);
      setManualEventTime('');
      setManualEventUrl('');
      setShowManualEventForm(false);
      setReloadIndex((current) => current + 1);
    } catch (saveError) {
      setManualEventError(saveError instanceof Error ? saveError.message : 'Could not save this verified event.');
    } finally {
      setSavingManualEvent(false);
    }
  };

  const events = useMemo(
    () => data?.events.filter((event) => tag === 'All' || event.tags.includes(tag)) || [],
    [data?.events, tag]
  );
  const resolvedSignals = useMemo(
    () => signals.filter((signal) => signal.status === 'HIT_TP' || signal.status === 'HIT_SL'),
    [signals]
  );
  const tpSignals = resolvedSignals.filter((signal) => signal.status === 'HIT_TP').length;
  const signalHitRate = resolvedSignals.length > 0
    ? Math.round((tpSignals / resolvedSignals.length) * 100)
    : null;

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            Official-source monitor
          </div>
          <h2 className="mt-1 text-xl font-semibold text-white">News & Economic Calendar</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-slate-400">
            Headlines and release schedules are linked to their original sources. Scheduled analysis is informational only and never places orders.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refreshes every 30 seconds
        </div>
      </div>

      <section className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">USD News Analysis · Liquidity Decision</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Automatic analysis runs only for verified high-impact events in the 8–10 minute pre-release window, using live cTrader candles and strict ICT/BBMA checks.
            </p>
          </div>
          <div className="rounded-lg border border-white/[0.08] bg-black/20 px-3 py-2 text-right">
            <p className="text-[10px] uppercase tracking-wide text-slate-500">Recent tracked signals</p>
            <p className="mt-0.5 text-sm font-semibold text-white">
              {signalHitRate === null ? 'No resolved sample' : `${signalHitRate}% TP2 hit`}
            </p>
            <p className="text-[10px] text-slate-500">
              {resolvedSignals.length} resolved · {tpSignals} TP2 · {resolvedSignals.length - tpSignals} SL
            </p>
          </div>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
          This is a small-sample outcome summary of tracked signals, not proof of predictive accuracy or future performance. Strong Buy/Sell is shown only when strict confidence and high-conviction gates pass; otherwise the system stands aside or labels the direction unconfirmed.
        </p>
      </section>

      <section className="rounded-xl border border-sky-400/20 bg-sky-400/[0.04] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Add verified release time</h3>
            <p className="mt-1 text-xs text-slate-400">
              For CPI/PPI/NFP dates missing from the automatic calendar, enter the time and source link from the official BLS release page.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowManualEventForm((open) => !open)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300/25 px-3 py-2 text-xs font-medium text-sky-200 hover:bg-sky-300/10"
          >
            <Plus className="h-3.5 w-3.5" />
            {showManualEventForm ? 'Cancel' : 'Add verified event'}
          </button>
        </div>
        {showManualEventForm && (
          <form onSubmit={handleCreateManualEvent} className="mt-4 grid gap-3 border-t border-white/[0.08] pt-4 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-slate-400">
              <span>Release</span>
              <select
                value={manualEventTitle}
                onChange={(event) => setManualEventTitle(event.target.value as (typeof MANUAL_EVENT_TITLES)[number])}
                className="w-full rounded-lg border border-white/10 bg-[#0B0E14] px-3 py-2 text-slate-100"
              >
                {MANUAL_EVENT_TITLES.map((title) => <option key={title} value={title}>{title}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-xs text-slate-400">
              <span>Official release time (America/New_York)</span>
              <input
                required
                type="datetime-local"
                value={manualEventTime}
                onChange={(event) => setManualEventTime(event.target.value)}
                className="w-full rounded-lg border border-white/10 bg-[#0B0E14] px-3 py-2 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs text-slate-400 sm:col-span-2">
              <span>Official source URL (BLS for CPI/PPI/NFP; Federal Reserve for FOMC)</span>
              <input
                required
                type="url"
                value={manualEventUrl}
                onChange={(event) => setManualEventUrl(event.target.value)}
                placeholder="https://www.bls.gov/..."
                className="w-full rounded-lg border border-white/10 bg-[#0B0E14] px-3 py-2 text-slate-100 placeholder:text-slate-600"
              />
            </label>
            <p className="text-[10px] leading-relaxed text-amber-200/75 sm:col-span-2">
              Use only the date/time published by the linked official source. Save it at least 10 minutes before release; the deployed Worker Cron, Neon, LLM provider, and cTrader Open API must be available. Saving an event does not place an order.
            </p>
            {manualEventError && <p role="alert" className="text-xs text-rose-300 sm:col-span-2">{manualEventError}</p>}
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={savingManualEvent}
                className="rounded-lg bg-sky-400/15 px-4 py-2 text-xs font-semibold text-sky-100 disabled:opacity-50"
              >
                {savingManualEvent ? 'Saving verified event…' : 'Save event for pre-release analysis'}
              </button>
            </div>
          </form>
        )}
        {manualEventSuccess && <p role="status" className="mt-3 text-xs text-emerald-300">{manualEventSuccess}</p>}
        {manualEventError && !showManualEventForm && <p role="alert" className="mt-3 text-xs text-rose-300">{manualEventError}</p>}
      </section>

      <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-xs leading-relaxed text-amber-100/90">
        <div className="flex gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <p>
            Free official sources currently provide FOMC, GDP, and PCE schedules, but not consensus forecasts. CPI, Core CPI, PPI, Core PPI, and NFP are not automatically scheduled because the official BLS calendar is currently returning HTTP 403 to this environment. No schedule is guessed, and no analysis runs without a verified event time. Analysis is informational; no trades are executed.
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-400/25 bg-rose-400/[0.07] px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.05fr_0.95fr]">
        <section className="min-w-0 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Newspaper className="h-4 w-4 text-sky-300" />
              <h3 className="text-sm font-semibold text-white">Latest official headlines</h3>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={highImpactOnly}
                onChange={(event) => setHighImpactOnly(event.target.checked)}
                className="accent-emerald-400"
              />
              High impact only
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {NEWS_TAGS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setTag(item)}
                className={`rounded-full border px-2.5 py-1 text-[10px] transition-colors ${
                  tag === item
                    ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200'
                    : 'border-white/[0.08] text-slate-400 hover:text-white'
                }`}
              >
                {item}
              </button>
            ))}
          </div>

          <div className="mt-4 space-y-3">
            {(data?.items || []).map((item) => (
              <article key={item.id} className="rounded-xl border border-white/[0.07] bg-black/20 p-3.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md border border-sky-400/25 bg-sky-400/[0.08] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-sky-200">
                    Official release
                  </span>
                  <span className={`rounded-md border px-2 py-0.5 text-[9px] font-semibold uppercase ${impactClass(item.impact)}`}>
                    {item.impact} · rule-based
                  </span>
                  {item.tags.map((itemTag) => (
                    <span key={itemTag} className="rounded-md bg-white/[0.05] px-2 py-0.5 text-[9px] text-slate-400">
                      {itemTag}
                    </span>
                  ))}
                </div>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 block text-sm font-medium leading-snug text-slate-100 hover:text-emerald-200"
                >
                  {item.title}
                  <ExternalLink className="ml-1 inline h-3 w-3 text-slate-500" />
                </a>
                {item.summary && <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{item.summary}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
                  <span>{item.sourceName}</span>
                  <span>{formatDate(item.publishedAt)}</span>
                </div>
              </article>
            ))}
            {!loading && (data?.items.length || 0) === 0 && (
              <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-xs text-slate-500">
                No official headlines match these filters.
              </div>
            )}
          </div>
        </section>

        <section className="min-w-0 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 sm:p-5">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-violet-300" />
            <h3 className="text-sm font-semibold text-white">Upcoming economic events</h3>
          </div>

          <div className="mt-4 space-y-3">
            {events.map((event) => (
              <article key={event.id} className="rounded-xl border border-white/[0.07] bg-black/20 p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className={`rounded-md border px-2 py-0.5 text-[9px] font-semibold uppercase ${impactClass(event.impact)}`}>
                      {event.impact} impact
                    </span>
                    {event.sourceId.startsWith('manual-') && (
                      <span className="rounded-md border border-sky-400/25 bg-sky-400/[0.08] px-2 py-0.5 text-[9px] font-semibold uppercase text-sky-200">
                        Manually verified
                      </span>
                    )}
                    <h4 className="mt-2 text-sm font-semibold text-slate-100">{event.title}</h4>
                  </div>
                  <span className="shrink-0 rounded-lg border border-violet-400/20 bg-violet-400/[0.07] px-2.5 py-1.5 text-[11px] font-semibold text-violet-200">
                    {formatCountdown(event.scheduledAt, now)}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Clock3 className="h-3 w-3" />
                    {formatDate(event.scheduledAt, event.timeZone)} ({event.timeZone})
                  </span>
                  <span>{event.sourceName}</span>
                </div>
                {event.timeBasis === 'standard_release_time' && (
                  <p className="mt-2 text-[10px] text-amber-200/75">
                    Official meeting date; standard 2:00 PM ET statement time.
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {event.tags.map((eventTag) => (
                    <span key={eventTag} className="rounded-md bg-white/[0.05] px-2 py-0.5 text-[9px] text-slate-400">
                      {eventTag}
                    </span>
                  ))}
                  <a
                    href={event.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[9px] text-sky-300 hover:text-sky-200"
                  >
                    Source <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                </div>
                <p className="mt-2 text-[10px] text-slate-500">
                  Forecast / previous / actual: {event.forecast || event.previous || event.actual ? 'see available values' : 'not provided by these free official sources'}
                </p>
                <EventAnalysis event={event} />
              </article>
            ))}
            {!loading && events.length === 0 && (
              <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-xs text-slate-500">
                No upcoming events match this filter. Event schedules refresh automatically when official sources publish updates.
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 sm:p-5">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Source health</h3>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {(data?.sources || []).map((source) => (
            <div key={source.sourceId} className="rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-200">{source.sourceName}</p>
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    source.lastError
                      ? 'bg-rose-400'
                      : source.lastSuccessAt
                        ? 'bg-emerald-400'
                        : 'bg-slate-500'
                  }`}
                />
              </div>
              <p className="mt-1 text-[10px] text-slate-500">
                {source.lastSuccessAt ? `Updated ${formatDate(source.lastSuccessAt)}` : 'Waiting for first sync'}
              </p>
              {source.lastError && <p className="mt-1 text-[10px] leading-relaxed text-rose-300">{source.lastError}</p>}
            </div>
          ))}
          {(data?.sources || []).length === 0 && (
            <p className="text-xs text-slate-500">Source status will appear after the Worker schedule runs.</p>
          )}
        </div>
      </section>
    </section>
  );
};
