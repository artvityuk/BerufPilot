let cachedToken: string | null = null;
let inflightSessionPromise: Promise<string> | null = null;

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
    if (!res.ok) {
      throw new Error('Sitzungsauthentifizierung fehlgeschlagen.');
    }
    const data = (await res.json()) as { token?: string };
    if (!data.token) {
      throw new Error('Kein gültiges Sitzungstoken erhalten.');
    }
    cachedToken = data.token;
    return data.token;
  })();

  try {
    return await inflightSessionPromise;
  } finally {
    inflightSessionPromise = null;
  }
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
  return res;
}

export function getWsAuthProtocols(token: string): string[] {
  return ['berufpilot-auth', token];
}
