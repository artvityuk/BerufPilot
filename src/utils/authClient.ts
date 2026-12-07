import type { PlanTier } from '../types.ts';

export interface AuthQuotaState {
  remainingSeconds: number;
  planTier: PlanTier;
  initialized: boolean;
  sessionId?: string;
}

let cachedToken: string | null = null;
let inflightSessionPromise: Promise<string> | null = null;
let authQuotaState: AuthQuotaState = {
  remainingSeconds: 240,
  planTier: 'free',
  initialized: false,
};

const quotaListeners = new Set<(state: AuthQuotaState) => void>();
const exhaustedListeners = new Set<() => void>();

function notifyQuotaListeners() {
  const snapshot = { ...authQuotaState };
  quotaListeners.forEach((fn) => fn(snapshot));
}

export function getAuthQuotaState(): AuthQuotaState {
  return { ...authQuotaState };
}

export function subscribeAuthQuota(listener: (state: AuthQuotaState) => void): () => void {
  quotaListeners.add(listener);
  listener({ ...authQuotaState });
  return () => {
    quotaListeners.delete(listener);
  };
}

export function subscribeQuotaExhausted(listener: () => void): () => void {
  exhaustedListeners.add(listener);
  return () => {
    exhaustedListeners.delete(listener);
  };
}

export function updateAuthQuota(remainingSeconds: number, planTier?: PlanTier): void {
  authQuotaState = {
    ...authQuotaState,
    remainingSeconds: Math.max(0, Math.floor(remainingSeconds)),
    planTier: planTier ?? authQuotaState.planTier,
    initialized: true,
  };
  notifyQuotaListeners();
}

export function getSessionToken(): string | null {
  return cachedToken;
}

export function clearSessionToken(): void {
  cachedToken = null;
}

export async function ensureSessionToken(forceRefresh = false): Promise<string> {
  if (cachedToken && !forceRefresh) {
    return cachedToken;
  }
  if (inflightSessionPromise && !forceRefresh) {
    return inflightSessionPromise;
  }

  inflightSessionPromise = (async () => {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      remainingSeconds?: number;
      planTier?: PlanTier;
      error?: string;
    };
    if (!res.ok) {
      if (res.status === 429) {
        updateAuthQuota(0, 'free');
        exhaustedListeners.forEach((fn) => fn());
      }
      throw new Error(data.error || 'Sitzungsauthentifizierung fehlgeschlagen.');
    }
    if (!data.token) {
      throw new Error('Kein gültiges Sitzungstoken erhalten.');
    }
    cachedToken = data.token;
    authQuotaState = {
      remainingSeconds:
        typeof data.remainingSeconds === 'number' ? data.remainingSeconds : 240,
      planTier: data.planTier ?? 'free',
      initialized: true,
    };
    notifyQuotaListeners();
    return data.token;
  })();

  try {
    return await inflightSessionPromise;
  } finally {
    inflightSessionPromise = null;
  }
}

export async function syncAuthQuota(): Promise<AuthQuotaState> {
  if (!cachedToken) {
    await ensureSessionToken();
    return getAuthQuotaState();
  }
  try {
    const res = await authFetch('/api/auth/me');
    if (res.ok) {
      const data = (await res.json()) as {
        sessionId?: string;
        remainingSeconds?: number;
        planTier?: PlanTier;
      };
      authQuotaState = {
        remainingSeconds:
          typeof data.remainingSeconds === 'number'
            ? data.remainingSeconds
            : authQuotaState.remainingSeconds,
        planTier: data.planTier ?? authQuotaState.planTier,
        initialized: true,
        sessionId: data.sessionId,
      };
      notifyQuotaListeners();
    }
  } catch {
    // keep latest known state on transient network errors
  }
  return getAuthQuotaState();
}

export async function authFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const token = await ensureSessionToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);

  let res = await fetch(input, { ...init, headers });
  if (res.status === 401) {
    const freshToken = await ensureSessionToken(true);
    headers.set('Authorization', `Bearer ${freshToken}`);
    res = await fetch(input, { ...init, headers });
  }
  if (res.status === 402) {
    updateAuthQuota(0);
    exhaustedListeners.forEach((fn) => fn());
  }
  return res;
}

export function getWsAuthProtocols(token: string): string[] {
  return ['berufbuddy-auth', token];
}
