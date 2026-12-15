import type {
  EconomicEvent,
  NewsImpact,
  NewsTag,
  OfficialNewsItem,
} from '../types/news.ts';

export interface RssSource {
  id: string;
  name: string;
  feedUrl: string;
  allowedDomain: string;
}

export const FEDERAL_RESERVE_RSS: RssSource = {
  id: 'federal-reserve-press',
  name: 'Federal Reserve',
  feedUrl: 'https://www.federalreserve.gov/feeds/press_all.xml',
  allowedDomain: 'federalreserve.gov',
};

export const SEC_RSS: RssSource = {
  id: 'sec-press-releases',
  name: 'U.S. Securities and Exchange Commission',
  feedUrl: 'https://www.sec.gov/news/pressreleases.rss',
  allowedDomain: 'sec.gov',
};

export const MANUAL_MACRO_EVENT_TITLES = [
  'Core PPI',
  'PPI',
  'Core CPI',
  'CPI',
  'NFP',
  'FOMC',
] as const;

export function createManualVerifiedEconomicEvent(
  input: unknown,
  now = new Date()
): EconomicEvent {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('A verified event object is required.');
  }
  const record = input as Record<string, unknown>;
  if (!MANUAL_MACRO_EVENT_TITLES.some((title) => title === record.title)) {
    throw new Error('Choose a supported high-impact macro event.');
  }
  if (typeof record.scheduledAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.scheduledAt)) {
    throw new Error('Provide a valid event time with an explicit timezone.');
  }
  const scheduledAt = new Date(record.scheduledAt);
  if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.toISOString() !== record.scheduledAt) {
    throw new Error('Provide a valid event time with an explicit timezone.');
  }
  if (scheduledAt <= now) {
    throw new Error('The verified event time must be in the future.');
  }
  if (scheduledAt.getTime() > now.getTime() + 90 * 24 * 60 * 60 * 1000) {
    throw new Error('The event time must be within the next 90 days.');
  }
  if (typeof record.sourceUrl !== 'string' || record.sourceUrl.length > 2048) {
    throw new Error('A source URL from the official release agency is required.');
  }

  let sourceUrl: URL;
  try {
    sourceUrl = new URL(record.sourceUrl);
  } catch {
    throw new Error('The official source URL is invalid.');
  }
  if (
    sourceUrl.protocol !== 'https:' ||
    sourceUrl.username ||
    sourceUrl.password ||
    sourceUrl.search ||
    sourceUrl.hash
  ) {
    throw new Error('Use a clean HTTPS URL from the official release agency.');
  }

  const title = record.title as typeof MANUAL_MACRO_EVENT_TITLES[number];
  const isFomc = title === 'FOMC';
  const allowedHosts = isFomc
    ? new Set(['federalreserve.gov', 'www.federalreserve.gov'])
    : new Set(['bls.gov', 'www.bls.gov']);
  if (!allowedHosts.has(sourceUrl.hostname.toLowerCase())) {
    throw new Error(isFomc
      ? 'FOMC events must link to federalreserve.gov.'
      : 'PPI, CPI, and NFP events must link to bls.gov.');
  }
  if (sourceUrl.pathname === '/' || sourceUrl.pathname.length < 2) {
    throw new Error('Link to the official release schedule or release page, not just the agency homepage.');
  }

  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const utcDate = scheduledAt.toISOString().slice(0, 10);
  const inflationEvent = title.includes('PPI') || title.includes('CPI');
  return {
    id: `manual-${isFomc ? 'fed' : 'bls'}-${slug}-${utcDate}`,
    title: `${title} · verified manual schedule`,
    sourceId: isFomc ? 'manual-fed' : 'manual-bls',
    sourceName: isFomc
      ? 'Federal Reserve · verified manual schedule'
      : 'U.S. Bureau of Labor Statistics · verified manual schedule',
    sourceUrl: sourceUrl.toString(),
    scheduledAt: scheduledAt.toISOString(),
    timeZone: 'America/New_York',
    timeBasis: 'official_source',
    impact: 'high',
    tags: isFomc
      ? ['Fed', 'Macro']
      : inflationEvent
        ? ['Inflation', 'Macro']
        : ['Employment', 'Macro'],
    forecast: null,
    previous: null,
    actual: null,
  };
}

const FED_CALENDAR_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const BEA_SCHEDULE_URL = 'https://apps.bea.gov/API/signup/release_dates.json';
const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const HIGH_IMPACT_PATTERN =
  /\b(FOMC|rate decision|interest rate|CPI|consumer price|PPI|producer price|nonfarm|payrolls?|PCE|inflation|GDP)\b/i;
const FED_RELEVANCE_PATTERN =
  /\b(FOMC|monetary policy|interest rate|federal funds|inflation|consumer price|producer price|employment|labor market|economic activity|Treasury yields?|financial conditions)\b/i;
const SEC_RELEVANCE_PATTERN =
  /\b(bitcoin|BTC|crypto|digital asset|spot bitcoin|crypto asset|exchange.traded fund|ETF)\b/i;

function decodeXmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function cleanText(value: string): string {
  return decodeXmlText(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readXmlTag(xml: string, tag: string): string {
  const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = xml.match(new RegExp(`<${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/${escapedTag}\\s*>`, 'i'));
  return match?.[1] || '';
}

function safeSourceUrl(value: string, source: RssSource): string | null {
  try {
    const url = new URL(decodeXmlText(value.trim()), source.feedUrl);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== 'https:' ||
      (host !== source.allowedDomain && !host.endsWith(`.${source.allowedDomain}`))
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function classifyNews(title: string, summary: string, sourceId: string): {
  tags: NewsTag[];
  impact: NewsImpact;
} | null {
  const text = `${title} ${summary}`;
  if (
    sourceId === FEDERAL_RESERVE_RSS.id
      ? !FED_RELEVANCE_PATTERN.test(text)
      : !SEC_RELEVANCE_PATTERN.test(text)
  ) {
    return null;
  }

  const tags = new Set<NewsTag>();
  if (/\b(gold|bullion|precious metals?|real yields?)\b/i.test(text)) tags.add('Gold');
  if (/\b(bitcoin|BTC|crypto|digital asset|crypto asset)\b/i.test(text)) tags.add('BTC');
  if (/\b(Federal Reserve|FOMC|monetary policy|federal funds|interest rate|Treasury)\b/i.test(text)) {
    tags.add('Fed');
  }
  if (/\b(CPI|consumer price|PPI|producer price|inflation|PCE)\b/i.test(text)) {
    tags.add('Inflation');
  }
  if (/\b(nonfarm|payrolls?|employment|unemployment|labor market|jobs report)\b/i.test(text)) {
    tags.add('Employment');
  }
  if (/\b(SEC|regulation|ETF|exchange.traded fund|securities)\b/i.test(text)) {
    tags.add('Regulation');
  }
  if (/\b(GDP|economic activity|financial conditions)\b/i.test(text)) tags.add('Macro');

  return {
    tags: [...tags],
    impact: HIGH_IMPACT_PATTERN.test(text)
      ? 'high'
      : tags.has('BTC') || tags.has('Fed') || tags.has('Regulation')
        ? 'medium'
        : 'low',
  };
}

export function parseOfficialRss(xml: string, source: RssSource): OfficialNewsItem[] {
  const items: OfficialNewsItem[] = [];
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)) {
    const item = match[1];
    const title = cleanText(readXmlTag(item, 'title')).slice(0, 500);
    const summary = cleanText(readXmlTag(item, 'description')).slice(0, 1200);
    const link = safeSourceUrl(readXmlTag(item, 'link'), source);
    const publishedAtText = cleanText(readXmlTag(item, 'pubDate'));
    const publishedAtMs = Date.parse(publishedAtText);
    if (!title || !link || !Number.isFinite(publishedAtMs)) continue;

    const classification = classifyNews(title, summary, source.id);
    if (!classification) continue;

    const guid = cleanText(readXmlTag(item, 'guid'));
    const externalId = (guid || link).slice(0, 2048);
    items.push({
      id: `${source.id}:${externalId}`,
      sourceId: source.id,
      sourceName: source.name,
      externalId,
      title,
      summary,
      url: link,
      publishedAt: new Date(publishedAtMs).toISOString(),
      tags: classification.tags,
      impact: classification.impact,
    });
  }
  return items;
}

function htmlToLines(html: string): string[] {
  const text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<\/(?:div|p|h[1-6]|tr|li|td|th|section)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'");
  return text.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function easternTimeToIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): string {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = targetAsUtc;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(guess)).map((part) => [part.type, part.value])
    );
    const representedAsUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute)
    );
    guess += targetAsUtc - representedAsUtc;
  }

  return new Date(guess).toISOString();
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function parseFedFomcCalendar(html: string, now = Date.now()): EconomicEvent[] {
  const headings = [...html.matchAll(
    /<h4\b[^>]*>\s*<a\b[^>]*>\s*(20\d{2})\s+FOMC Meetings\s*<\/a>\s*<\/h4>/gi
  )];
  const currentYear = new Date(now).getUTCFullYear();
  const events: EconomicEvent[] = [];

  headings.forEach((heading, index) => {
    const year = Number(heading[1]);
    if (year < currentYear) return;
    const sectionStart = (heading.index ?? 0) + heading[0].length;
    const sectionEnd = headings[index + 1]?.index ?? html.length;
    const lines = htmlToLines(html.slice(sectionStart, sectionEnd));
    let month: number | undefined;

    for (const line of lines) {
      const monthValue = MONTHS[line.toLowerCase()];
      if (monthValue) {
        month = monthValue;
        continue;
      }

      const dateRange = line.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})\*?$/);
      if (!month || !dateRange) continue;
      const statementDay = Number(dateRange[2]);
      const scheduledAt = easternTimeToIso(year, month, statementDay, 14, 0);
      if (Date.parse(scheduledAt) <= now) continue;

      const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(statementDay).padStart(2, '0')}`;
      const id = `fomc-statement-${dateKey}`;
      events.push({
        id,
        title: 'FOMC rate decision and statement',
        sourceId: 'fed-fomc-calendar',
        sourceName: 'Federal Reserve FOMC calendar',
        sourceUrl: FED_CALENDAR_URL,
        scheduledAt,
        timeZone: 'America/New_York',
        timeBasis: 'standard_release_time',
        impact: 'high',
        tags: ['Fed', 'Gold', 'BTC', 'Macro'],
        forecast: null,
        previous: null,
        actual: null,
      });
    }
  });

  return events;
}

interface BeaReleaseEntry {
  release_dates?: unknown;
}

export function parseBeaReleaseSchedule(json: string, now = Date.now()): EconomicEvent[] {
  const data = JSON.parse(json) as Record<string, BeaReleaseEntry>;
  const events: EconomicEvent[] = [];
  const relevantReleases = new Map<string, { title: string; tags: NewsTag[] }>([
    ['Gross Domestic Product', { title: 'U.S. Gross Domestic Product (GDP)', tags: ['Macro', 'Gold', 'BTC'] }],
    ['Personal Income and Outlays', { title: 'Personal Income and Outlays (PCE inflation)', tags: ['Inflation', 'Gold', 'BTC'] }],
  ]);

  for (const [releaseName, details] of Object.entries(data)) {
    const release = relevantReleases.get(releaseName);
    if (!release || !Array.isArray(details.release_dates)) continue;

    for (const releaseDate of details.release_dates) {
      if (typeof releaseDate !== 'string') continue;
      const timestamp = Date.parse(releaseDate);
      if (!Number.isFinite(timestamp) || timestamp <= now) continue;
      const scheduledAt = new Date(timestamp).toISOString();
      const id = `bea-${slug(releaseName)}-${scheduledAt.slice(0, 16)}`;
      events.push({
        id,
        title: release.title,
        sourceId: 'bea-release-schedule',
        sourceName: 'U.S. Bureau of Economic Analysis',
        sourceUrl: BEA_SCHEDULE_URL,
        scheduledAt,
        timeZone: 'America/New_York',
        timeBasis: 'official_source',
        impact: 'high',
        tags: release.tags,
        forecast: null,
        previous: null,
        actual: null,
      });
    }
  }

  return [...new Map(events.map((event) => [event.id, event])).values()];
}

export function isWithinPreEventWindow(
  scheduledAt: string | Date,
  now: number,
  earliestLeadMs = 8 * 60_000,
  latestLeadMs = 10 * 60_000
): boolean {
  const eventTime = typeof scheduledAt === 'string' ? Date.parse(scheduledAt) : scheduledAt.getTime();
  const leadTime = eventTime - now;
  return Number.isFinite(eventTime) && leadTime >= earliestLeadMs && leadTime <= latestLeadMs;
}
