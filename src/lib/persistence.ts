import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { apiFetch } from './api';
import type {
  BacktestSimulationResult,
  DeepSignalResult,
  JournalEntryRecord,
  LlmProviderId,
  PublicRuntimeConfig,
} from '../types/trading';

const LOCAL_SIGNALS_KEY = 'kestrel_signals_v1';
const LOCAL_JOURNAL_KEY = 'kestrel_journal_v1';
const LOCAL_SETTINGS_KEY = 'kestrel_settings_v1';

export interface TraderSettings {
  llmProvider: LlmProviderId;
  accountBalance: number;
  riskPerTradePct: number;
  strictMode: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  webPushEnabled: boolean;
  mt5TerminalPath: string;
  mt5BridgeUrl: string;
  mt5SymbolSuffix: string;
  mt5AccountServer: string;
}

export const DEFAULT_SETTINGS: TraderSettings = {
  llmProvider: 'gemini',
  accountBalance: 25000,
  riskPerTradePct: 1.0,
  strictMode: true,
  telegramBotToken: '',
  telegramChatId: '',
  webPushEnabled: false,
  mt5TerminalPath: 'C:\\Program Files\\MetaTrader 5\\terminal64.exe',
  mt5BridgeUrl: '/api/mt5-bridge',
  mt5SymbolSuffix: '',
  mt5AccountServer: '',
};

export function loadLocalSettings(): TraderSettings {
  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const saved = JSON.parse(raw) as Partial<TraderSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      mt5BridgeUrl: DEFAULT_SETTINGS.mt5BridgeUrl,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function applyEnvDefaultsIfUnset(current: TraderSettings, runtime: PublicRuntimeConfig): TraderSettings {
  const hasSaved = Boolean(localStorage.getItem(LOCAL_SETTINGS_KEY));
  if (hasSaved) {
    return {
      ...current,
      mt5TerminalPath: current.mt5TerminalPath || runtime.mt5Defaults.terminalPath,
      mt5BridgeUrl: runtime.mt5Defaults.bridgeUrl.startsWith('/')
        ? runtime.mt5Defaults.bridgeUrl
        : current.mt5BridgeUrl || runtime.mt5Defaults.bridgeUrl,
      mt5AccountServer: current.mt5AccountServer || runtime.mt5Defaults.accountServer,
      mt5SymbolSuffix: current.mt5SymbolSuffix || runtime.mt5Defaults.symbolSuffix,
    };
  }
  return {
    ...current,
    llmProvider: runtime.defaultProvider,
    strictMode: runtime.deskDefaults.strictMode,
    accountBalance: runtime.deskDefaults.accountBalance,
    riskPerTradePct: runtime.deskDefaults.riskPerTradePct,
    mt5TerminalPath: runtime.mt5Defaults.terminalPath,
    mt5BridgeUrl: runtime.mt5Defaults.bridgeUrl,
    mt5AccountServer: runtime.mt5Defaults.accountServer,
    mt5SymbolSuffix: runtime.mt5Defaults.symbolSuffix,
  };
}

export function saveLocalSettings(settings: TraderSettings): void {
  try {
    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota
  }
}

export async function syncUserProfile(settings: TraderSettings): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: user.email || 'trader@kestreldesk.local',
        displayName: (user.displayName || 'Desk Trader').slice(0, 100),
        accountBalance: settings.accountBalance,
        riskPerTradePct: settings.riskPerTradePct,
        strictMode: settings.strictMode,
        telegramChatId: settings.telegramChatId.slice(0, 64),
        webPushEnabled: settings.webPushEnabled,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: (user.displayName || 'Desk Trader').slice(0, 100),
        accountBalance: settings.accountBalance,
        riskPerTradePct: settings.riskPerTradePct,
        strictMode: settings.strictMode,
        telegramChatId: settings.telegramChatId.slice(0, 64),
        webPushEnabled: settings.webPushEnabled,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function persistSignal(signal: DeepSignalResult, neonConnected = false): Promise<void> {
  try {
    const existing = loadLocalSignals();
    const updated = [signal, ...existing.filter((s) => s.id !== signal.id)].slice(0, 25);
    localStorage.setItem(LOCAL_SIGNALS_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }

  if (neonConnected) {
    try {
      await apiFetch('/api/db/signals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(signal),
      });
    } catch {
      // fallback silently
    }
  }

  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const cleanId = signal.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `signals/${cleanId}`;
  try {
    await setDoc(doc(db, 'signals', cleanId), {
      id: cleanId,
      userId: user.uid,
      symbol: signal.symbol.slice(0, 20),
      style: signal.style,
      primaryTimeframe: signal.primaryTimeframe.slice(0, 10),
      direction: signal.direction,
      confidence: signal.confidence,
      highConviction: signal.highConviction,
      session: signal.session,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      takeProfit1: signal.takeProfit1,
      takeProfit2: signal.takeProfit2,
      invalidation: signal.invalidation,
      riskReward: signal.riskReward,
      summary: signal.executiveThesis.slice(0, 4000),
      status: signal.status,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function persistSignalStatus(
  signal: DeepSignalResult,
  neonConnected = false
): Promise<void> {
  const localSignals = loadLocalSignals();
  const previous = localSignals.find((item) => item.id === signal.id);
  const terminalStatuses = new Set(['HIT_TP', 'HIT_SL', 'CLOSED', 'INVALIDATED', 'ARCHIVED']);
  const signalToPersist = previous && terminalStatuses.has(previous.status)
    ? previous
    : {
      ...signal,
      entryHitAt: previous?.entryHitAt || signal.entryHitAt,
      tp1HitAt: previous?.tp1HitAt || signal.tp1HitAt,
      tp2HitAt: previous?.tp2HitAt || signal.tp2HitAt,
      slHitAt: previous?.slHitAt || signal.slHitAt,
    };

  try {
    const updated = [
      signalToPersist,
      ...localSignals.filter((item) => item.id !== signal.id),
    ].slice(0, 25);
    localStorage.setItem(LOCAL_SIGNALS_KEY, JSON.stringify(updated));
  } catch {
    // Keep remote persistence available when local storage is unavailable.
  }

  const errors: string[] = [];
  if (neonConnected) {
    try {
      const response = await apiFetch('/api/db/signals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(signalToPersist),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error || `Signal status save failed (${response.status}).`);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Failed to save signal status to Neon.');
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join(' '));
  }
}

export function loadLocalSignals(): DeepSignalResult[] {
  try {
    const raw = localStorage.getItem(LOCAL_SIGNALS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function loadSignalsFromNeon(): Promise<DeepSignalResult[]> {
  try {
    const resp = await apiFetch('/api/db/signals');
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

export async function loadJournalEntries(neonConnected = false): Promise<JournalEntryRecord[]> {
  if (neonConnected) {
    try {
      const resp = await apiFetch('/api/db/journal');
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data.items)) {
          localStorage.setItem(LOCAL_JOURNAL_KEY, JSON.stringify(data.items));
          return data.items;
        }
      }
    } catch {
      // fall through
    }
  }

  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    try {
      const raw = localStorage.getItem(LOCAL_JOURNAL_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  const path = 'journalEntries';
  try {
    const q = query(
      collection(db, 'journalEntries'),
      where('userId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        ...data,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : new Date().toISOString(),
      } as JournalEntryRecord;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveJournalEntry(
  entry: JournalEntryRecord,
  neonConnected = false
): Promise<JournalEntryRecord> {
  const cleanId = entry.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const normalized: JournalEntryRecord = { ...entry, id: cleanId };

  try {
    const raw = localStorage.getItem(LOCAL_JOURNAL_KEY);
    const existing: JournalEntryRecord[] = raw ? JSON.parse(raw) : [];
    const next = [normalized, ...existing.filter((e) => e.id !== cleanId)].slice(0, 100);
    localStorage.setItem(LOCAL_JOURNAL_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }

  if (neonConnected) {
    try {
      await apiFetch('/api/db/journal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized),
      });
    } catch {
      // ignore and allow local/firestore sync
    }
  }

  const user = auth.currentUser;
  if (!user || !user.emailVerified) return normalized;

  const path = `journalEntries/${cleanId}`;
  try {
    const ref = doc(db, 'journalEntries', cleanId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: cleanId,
        userId: user.uid,
        ...(normalized.signalId ? { signalId: normalized.signalId.slice(0, 128) } : {}),
        symbol: normalized.symbol.slice(0, 20),
        direction: normalized.direction,
        style: normalized.style,
        entryPrice: normalized.entryPrice,
        ...(normalized.exitPrice !== undefined ? { exitPrice: normalized.exitPrice } : {}),
        stopLoss: normalized.stopLoss,
        takeProfit: normalized.takeProfit,
        lotSize: normalized.lotSize,
        outcome: normalized.outcome,
        pnlUsd: normalized.pnlUsd,
        rMultiple: normalized.rMultiple,
        ...(normalized.bbmaSequence ? { bbmaSequence: normalized.bbmaSequence.slice(0, 120) } : {}),
        ...(normalized.ictConfluence ? { ictConfluence: normalized.ictConfluence.slice(0, 240) } : {}),
        ...(normalized.notes ? { notes: normalized.notes.slice(0, 2000) } : {}),
        ...(normalized.lessonsLearned ? { lessonsLearned: normalized.lessonsLearned.slice(0, 1000) } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...(normalized.exitPrice !== undefined ? { exitPrice: normalized.exitPrice } : {}),
        outcome: normalized.outcome,
        pnlUsd: normalized.pnlUsd,
        rMultiple: normalized.rMultiple,
        ...(normalized.notes !== undefined ? { notes: normalized.notes.slice(0, 2000) } : {}),
        ...(normalized.lessonsLearned !== undefined
          ? { lessonsLearned: normalized.lessonsLearned.slice(0, 1000) }
          : {}),
        updatedAt: serverTimestamp(),
      });
    }
    return normalized;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeJournalEntry(id: string, neonConnected = false): Promise<void> {
  try {
    const raw = localStorage.getItem(LOCAL_JOURNAL_KEY);
    const existing: JournalEntryRecord[] = raw ? JSON.parse(raw) : [];
    localStorage.setItem(LOCAL_JOURNAL_KEY, JSON.stringify(existing.filter((e) => e.id !== id)));
  } catch {
    // ignore
  }

  if (neonConnected) {
    try {
      await apiFetch(`/api/db/journal/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
  }

  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const path = `journalEntries/${id}`;
  try {
    await deleteDoc(doc(db, 'journalEntries', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function persistBacktestRun(
  run: BacktestSimulationResult,
  neonConnected = false
): Promise<void> {
  if (neonConnected) {
    try {
      await apiFetch('/api/db/backtests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(run),
      });
    } catch {
      // ignore
    }
  }

  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const cleanId = run.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `backtestRuns/${cleanId}`;
  try {
    await setDoc(doc(db, 'backtestRuns', cleanId), {
      id: cleanId,
      userId: user.uid,
      symbol: run.symbol.slice(0, 20),
      style: run.style,
      timeframe: run.timeframe.slice(0, 10),
      strictMode: run.strictMode,
      totalTrades: run.totalTrades,
      winRate: run.winRate,
      profitFactor: run.profitFactor,
      netR: run.netR,
      maxDrawdownR: run.maxDrawdownR,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}
