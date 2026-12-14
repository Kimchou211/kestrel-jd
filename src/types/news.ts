import type { DeepSignalResult } from './trading';

export type NewsImpact = 'high' | 'medium' | 'low';
export type NewsTag =
  | 'Gold'
  | 'BTC'
  | 'Fed'
  | 'Inflation'
  | 'Employment'
  | 'Regulation'
  | 'Macro';

export interface OfficialNewsItem {
  id: string;
  sourceId: string;
  sourceName: string;
  externalId: string;
  title: string;
  summary: string;
  url: string;
  publishedAt: string;
  tags: NewsTag[];
  impact: NewsImpact;
}

export interface EconomicEvent {
  id: string;
  title: string;
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
  scheduledAt: string;
  timeZone: string;
  timeBasis: 'official_source' | 'standard_release_time';
  impact: NewsImpact;
  tags: NewsTag[];
  forecast: string | null;
  previous: string | null;
  actual: string | null;
}

export interface EventAnalysisRecord {
  symbol: string;
  status: 'running' | 'completed' | 'failed';
  signal: DeepSignalResult | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface EconomicEventWithAnalyses extends EconomicEvent {
  analyses: EventAnalysisRecord[];
}

export interface NewsSourceStatus {
  sourceId: string;
  sourceName: string;
  category: 'news' | 'calendar';
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  recordsIngested: number;
}

export interface NewsDashboardResponse {
  items: OfficialNewsItem[];
  events: EconomicEventWithAnalyses[];
  sources: NewsSourceStatus[];
}
