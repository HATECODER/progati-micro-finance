import { api, ApiError, type CollectionEntry, type CollectionSheet, type CollectionSubmitResult, type SessionPayload } from './api.ts';

/**
 * Offline support for field officers. A collection sheet submitted without connectivity is kept
 * in localStorage with its Idempotency-Key and re-sent when the device is back online. Because
 * the key is fixed at queue time, a submission that reached the server but whose response was lost
 * is replayed (not posted twice) when it is retried.
 */

const QUEUE_KEY = 'progoti_offline_queue';
const SHEET_PREFIX = 'progoti_sheet:';
const SESSION_KEY = 'progoti_session';
const CHANGED = 'progoti-queue-changed';

export interface QueuedSubmission {
  idempotencyKey: string;
  /** Only the officer who collected the cash may send it (the server records them as collector). */
  userId: string;
  samityId: string;
  samityLabel: string;
  entries: CollectionEntry[];
  total: number;
  queuedAt: string;
  /** Set when the server rejected the submission: it needs a person to look at it. */
  lastError?: string;
}

function read(): QueuedSubmission[] {
  try {
    const v = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(items: QueuedSubmission[]): void {
  if (items.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  else localStorage.removeItem(QUEUE_KEY);
  window.dispatchEvent(new Event(CHANGED));
}

export const offlineQueue = {
  list: (userId: string) => read().filter((q) => q.userId === userId),
  pendingCount: (userId: string) => read().filter((q) => q.userId === userId && !q.lastError).length,
  enqueue(item: Omit<QueuedSubmission, 'queuedAt'>): void {
    const items = read().filter((q) => q.idempotencyKey !== item.idempotencyKey);
    write([...items, { ...item, queuedAt: new Date().toISOString() }]);
  },
  discard(idempotencyKey: string): void {
    write(read().filter((q) => q.idempotencyKey !== idempotencyKey));
  },
  subscribe(fn: () => void): () => void {
    window.addEventListener(CHANGED, fn);
    window.addEventListener('storage', fn);
    return () => {
      window.removeEventListener(CHANGED, fn);
      window.removeEventListener('storage', fn);
    };
  },
};

/** A fetch that never reached the server (offline, DNS, connection reset) rejects with TypeError. */
/** No answer from the server: offline, connection dropped, or the request timed out. */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'));
}

let flushing: Promise<{ sent: CollectionSubmitResult[]; failed: number }> | null = null;

/** Send queued submissions in order. Stops at the first network error; server rejections are kept with the error. */
export function flushQueue(userId: string): Promise<{ sent: CollectionSubmitResult[]; failed: number }> {
  if (flushing) return flushing;
  flushing = (async () => {
    const sent: CollectionSubmitResult[] = [];
    let failed = 0;
    for (const item of read()) {
      if (item.lastError || item.userId !== userId) continue;
      try {
        const res = await api.submitCollectionSheet({ samityId: item.samityId, entries: item.entries }, item.idempotencyKey);
        sent.push(res);
        offlineQueue.discard(item.idempotencyKey);
      } catch (err) {
        if (isNetworkError(err)) break;
        // Not the submission's fault: session expired, same key still in flight, rate limited, server error.
        // Leave it queued and try again later.
        if (!(err instanceof ApiError) || err.status === 401 || err.status === 409 || err.status === 429 || err.status >= 500) break;
        failed += 1;
        const message = err.message;
        write(read().map((q) => (q.idempotencyKey === item.idempotencyKey ? { ...q, lastError: message } : q)));
      }
    }
    return { sent, failed };
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Last downloaded sheet per samity, for viewing at a meeting without signal. */
export const sheetCache = {
  save(sheet: CollectionSheet): void {
    try {
      localStorage.setItem(`${SHEET_PREFIX}${sheet.samity.id}`, JSON.stringify({ savedAt: new Date().toISOString(), sheet }));
    } catch {
      /* storage full: caching is best-effort */
    }
  },
  load(samityId: string): { savedAt: string; sheet: CollectionSheet } | null {
    try {
      return JSON.parse(localStorage.getItem(`${SHEET_PREFIX}${samityId}`) || 'null');
    } catch {
      return null;
    }
  },
  /** Called on logout: cached sheets contain member names and balances. */
  clear(): void {
    for (const k of Object.keys(localStorage)) if (k.startsWith(SHEET_PREFIX)) localStorage.removeItem(k);
  },
};

/** Who is signed in (no member data), so the app can open offline. Cleared on logout / session expiry. */
export const sessionCache = {
  save(p: SessionPayload): void {
    const { user, org, branches, samities } = p;
    localStorage.setItem(SESSION_KEY, JSON.stringify({ user, org, branches, samities }));
  },
  load(): Pick<SessionPayload, 'user' | 'org' | 'branches' | 'samities'> | null {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      return null;
    }
  },
  clear(): void {
    localStorage.removeItem(SESSION_KEY);
  },
};
