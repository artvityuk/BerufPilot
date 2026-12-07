import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { GoogleGenAI, Modality, ThinkingLevel, Type } from '@google/genai';
import type { LiveServerMessage } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// speechMetadata, speechConfig, and Live API (BidiGenerateContent) require v1beta
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Session, JWT, Billing & Quota configuration (secrets strictly from process.env)
const SESSION_SIGNING_KEY =
  process.env.SESSION_SIGNING_KEY?.trim() || crypto.randomBytes(32).toString('hex');
const SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET?.trim() || '';
const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY?.trim() || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';
const STRIPE_PRICE_RELOCATION = process.env.STRIPE_PRICE_RELOCATION?.trim() || '';
const STRIPE_PRICE_CAREER_PRO = process.env.STRIPE_PRICE_CAREER_PRO?.trim() || '';
const COACH_ADMIN_KEY = process.env.COACH_ADMIN_KEY?.trim() || '';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const FREE_TRIAL_SECONDS = 4 * 60; // 4-minute starter screening call quota for anonymous free trials
const MAX_LIVE_WS_DURATION_MS = 10 * 60 * 1000; // Hard 10-minute WebSocket cap

type PlanTier = 'free' | 'relocation' | 'career_pro';

const PLAN_PACKAGES: Record<
  Exclude<PlanTier, 'free'>,
  { seconds: number; amountCents: number; name: string; priceEnv: string }
> = {
  relocation: {
    seconds: 3600, // 60 minutes
    amountCents: 1499, // $14.99
    name: 'BerufBuddy Relocation Pass (60 Min.)',
    priceEnv: STRIPE_PRICE_RELOCATION,
  },
  career_pro: {
    seconds: 9000, // 150 minutes
    amountCents: 2499, // $24.99
    name: 'BerufBuddy Career Pro (150 Min.)',
    priceEnv: STRIPE_PRICE_CAREER_PRO,
  },
};

interface SessionQuota {
  remainingSeconds: number;
  planTier: PlanTier;
  expiresAt: number;
  ipHash?: string;
  isSupabaseUser?: boolean;
}

interface IpTrialRecord {
  remainingSeconds: number;
  resetAt: number;
}

interface StoredTranscriptTurn {
  role: 'partner' | 'user';
  german: string;
  timestamp: number;
}

interface CoachPromoCodeRecord {
  code: string;
  coachOrg: string;
  planTier: Exclude<PlanTier, 'free'>;
  seatsTotal: number;
  seatsRemaining: number;
  createdAt: number;
}

interface CoachAssignmentRecord {
  id: string;
  clientName: string;
  scenarioTitle: string;
  companyName?: string;
  level: string;
  register: 'Sie-Form' | 'Du-Form';
  customContext?: string;
  createdAt: number;
}

const DATA_DIR = path.resolve(__dirname, '.data');
const QUOTA_FILE_PATH = path.resolve(DATA_DIR, 'quotas.json');

const sessionQuotaStore = new Map<string, SessionQuota>();
const ipTrialStore = new Map<string, IpTrialRecord>();
const liveTranscriptStore = new Map<string, StoredTranscriptTurn[]>();
const consumedZeroQuotaDebriefs = new Set<string>();
const processedStripeEvents = new Set<string>();
const coachPromoStore = new Map<string, CoachPromoCodeRecord>();
const coachAssignmentStore: CoachAssignmentRecord[] = [];

function loadPersistedQuotaStore() {
  try {
    if (!QUOTA_FILE_PATH.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(QUOTA_FILE_PATH)) return;
    const raw = fs.readFileSync(QUOTA_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as {
      sessions?: Record<string, SessionQuota>;
      ipTrials?: Record<string, IpTrialRecord>;
      processedStripeEvents?: string[];
      coachPromos?: Record<string, CoachPromoCodeRecord>;
      coachAssignments?: CoachAssignmentRecord[];
    };
    const now = Date.now();
    if (parsed.sessions) {
      for (const [k, v] of Object.entries(parsed.sessions)) {
        if (v && typeof v.remainingSeconds === 'number' && v.expiresAt > now) {
          sessionQuotaStore.set(k, v);
        }
      }
    }
    if (parsed.ipTrials) {
      for (const [k, v] of Object.entries(parsed.ipTrials)) {
        if (v && typeof v.remainingSeconds === 'number' && v.resetAt > now) {
          ipTrialStore.set(k, v);
        }
      }
    }
    if (Array.isArray(parsed.processedStripeEvents)) {
      for (const evtId of parsed.processedStripeEvents.slice(-5000)) {
        if (typeof evtId === 'string' && evtId) {
          processedStripeEvents.add(evtId);
        }
      }
    }
    if (parsed.coachPromos) {
      for (const [k, v] of Object.entries(parsed.coachPromos)) {
        if (v && typeof v.code === 'string') {
          coachPromoStore.set(k, v);
        }
      }
    }
    if (Array.isArray(parsed.coachAssignments)) {
      coachAssignmentStore.push(...parsed.coachAssignments.slice(-100));
    }
  } catch {
    // ignore corrupt/unavailable local cache on boot
  }
}

function savePersistedQuotaStore() {
  try {
    if (!QUOTA_FILE_PATH.startsWith(DATA_DIR + path.sep)) return;
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload = {
      sessions: Object.fromEntries(sessionQuotaStore),
      ipTrials: Object.fromEntries(ipTrialStore),
      processedStripeEvents: Array.from(processedStripeEvents).slice(-5000),
      coachPromos: Object.fromEntries(coachPromoStore),
      coachAssignments: coachAssignmentStore.slice(-100),
    };
    fs.writeFileSync(QUOTA_FILE_PATH, JSON.stringify(payload), 'utf8');
  } catch {
    // ignore ephemeral read-only fs errors
  }
}

loadPersistedQuotaStore();

function getValidatedSupabaseBaseUrl(): string | null {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const parsed = new URL(SUPABASE_URL);
    if (parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

async function fetchSupabaseProfileQuota(
  userId: string
): Promise<{ remainingSeconds: number; planTier: PlanTier } | null> {
  const baseUrl = getValidatedSupabaseBaseUrl();
  if (!baseUrl) return null;
  try {
    const url = `${baseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=remaining_seconds,plan_tier`;
    const res = await fetch(url, {
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      },
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{
      remaining_seconds?: number;
      plan_tier?: PlanTier;
    }>;
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return {
      remainingSeconds: Math.max(0, Number(rows[0].remaining_seconds ?? 0)),
      planTier: rows[0].plan_tier ?? 'free',
    };
  } catch {
    return null;
  }
}

async function upsertSupabaseProfileQuota(
  userId: string,
  remainingSeconds: number,
  planTier: PlanTier
): Promise<void> {
  const baseUrl = getValidatedSupabaseBaseUrl();
  if (!baseUrl) return;
  try {
    await fetch(`${baseUrl}/rest/v1/profiles?on_conflict=id`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        Prefer: 'resolution=merge-duplicates',
      },
      body: JSON.stringify({
        id: userId,
        remaining_seconds: Math.max(0, Math.floor(remainingSeconds)),
        plan_tier: planTier,
        updated_at: new Date().toISOString(),
      }),
    });
  } catch {
    // ignore transient network failures; memory/disk store stays consistent
  }
}

function hashClientIp(ip: string | undefined): string {
  const normalized = (ip || 'unknown').trim();
  return crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(normalized).digest('hex');
}

function deductSessionSeconds(sessionId: string, secondsToDeduct: number): SessionQuota | null {
  const quota = sessionQuotaStore.get(sessionId);
  if (!quota) return null;
  const deducted = Math.max(0, Math.floor(secondsToDeduct));
  if (deducted > 0) {
    quota.remainingSeconds = Math.max(0, quota.remainingSeconds - deducted);
    if (quota.ipHash && quota.planTier === 'free') {
      const ipRec = ipTrialStore.get(quota.ipHash);
      if (ipRec) {
        ipRec.remainingSeconds = Math.min(ipRec.remainingSeconds, quota.remainingSeconds);
      }
    }
    savePersistedQuotaStore();
    if (quota.isSupabaseUser) {
      void upsertSupabaseProfileQuota(sessionId, quota.remainingSeconds, quota.planTier);
    }
  }
  return quota;
}

async function creditQuotaSeconds(
  targetId: string,
  addSeconds: number,
  newTier: PlanTier
): Promise<void> {
  const existing = sessionQuotaStore.get(targetId);
  const remoteProfile =
    !existing && (!targetId.startsWith('bp_') || getValidatedSupabaseBaseUrl())
      ? await fetchSupabaseProfileQuota(targetId)
      : null;

  const currentSec = existing
    ? existing.remainingSeconds
    : remoteProfile
      ? remoteProfile.remainingSeconds
      : 0;
  const currentTier: PlanTier = existing?.planTier ?? remoteProfile?.planTier ?? 'free';
  const nextSec = currentSec + addSeconds;
  const resolvedTier: PlanTier =
    currentTier === 'career_pro' || newTier === 'career_pro'
      ? 'career_pro'
      : 'relocation';

  const isSupabaseUser =
    existing?.isSupabaseUser ?? (Boolean(remoteProfile) || !targetId.startsWith('bp_'));

  sessionQuotaStore.set(targetId, {
    remainingSeconds: nextSec,
    planTier: resolvedTier,
    expiresAt: Date.now() + SESSION_TTL_MS,
    ipHash: existing?.ipHash,
    isSupabaseUser,
  });
  savePersistedQuotaStore();
  await upsertSupabaseProfileQuota(targetId, nextSec, resolvedTier);
}

function pruneBoundedStores() {
  const now = Date.now();
  if (sessionQuotaStore.size > 1000) {
    for (const [k, v] of sessionQuotaStore) {
      if (v.expiresAt < now || sessionQuotaStore.size > 900) {
        sessionQuotaStore.delete(k);
      }
    }
  }
  if (ipTrialStore.size > 2000) {
    for (const [k, v] of ipTrialStore) {
      if (v.resetAt < now || ipTrialStore.size > 1500) {
        ipTrialStore.delete(k);
      }
    }
  }
  if (liveTranscriptStore.size > 250) {
    const excess = liveTranscriptStore.size - 200;
    let i = 0;
    for (const k of liveTranscriptStore.keys()) {
      liveTranscriptStore.delete(k);
      i += 1;
      if (i >= excess) break;
    }
  }
  if (processedStripeEvents.size > 5000) {
    const excess = processedStripeEvents.size - 5000;
    let removed = 0;
    for (const eventId of processedStripeEvents) {
      processedStripeEvents.delete(eventId);
      removed += 1;
      if (removed >= excess) break;
    }
  }
  if (consumedZeroQuotaDebriefs.size > 1000) {
    consumedZeroQuotaDebriefs.clear();
  }
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function createSignedSessionToken(sessionId: string, expiresAt: number): string {
  const payload = base64UrlEncode(JSON.stringify({ sid: sessionId, exp: expiresAt }));
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest()
  );
  return `${payload}.${sig}`;
}

async function verifyToken(
  token: string
): Promise<{
  sessionId: string;
  remainingSeconds: number;
  planTier: PlanTier;
  isSupabaseUser: boolean;
} | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');

  // 1. Optional Supabase HS256 JWT verification when SUPABASE_JWT_SECRET is configured
  if (parts.length === 3 && SUPABASE_JWT_SECRET) {
    try {
      const [headerB64, payloadB64, sigB64] = parts;
      const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as { alg?: string };
      if (header.alg !== 'HS256') return null;

      const expectedSig = crypto
        .createHmac('sha256', SUPABASE_JWT_SECRET)
        .update(`${headerB64}.${payloadB64}`)
        .digest();
      const actualSig = base64UrlDecode(sigB64);
      if (expectedSig.length !== actualSig.length) return null;
      if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

      const claims = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
        sub?: string;
        exp?: number;
      };
      const nowSec = Math.floor(Date.now() / 1000);
      if (!claims.sub || (typeof claims.exp === 'number' && claims.exp < nowSec)) {
        return null;
      }

      const existing = sessionQuotaStore.get(claims.sub);
      if (existing) {
        return {
          sessionId: claims.sub,
          remainingSeconds: existing.remainingSeconds,
          planTier: existing.planTier,
          isSupabaseUser: true,
        };
      }

      const remoteProfile = await fetchSupabaseProfileQuota(claims.sub);
      const remainingSeconds = remoteProfile?.remainingSeconds ?? FREE_TRIAL_SECONDS;
      const planTier = remoteProfile?.planTier ?? 'free';

      pruneBoundedStores();
      sessionQuotaStore.set(claims.sub, {
        remainingSeconds,
        planTier,
        expiresAt: Date.now() + SESSION_TTL_MS,
        isSupabaseUser: true,
      });
      if (!remoteProfile) {
        void upsertSupabaseProfileQuota(claims.sub, remainingSeconds, planTier);
      }
      savePersistedQuotaStore();
      return {
        sessionId: claims.sub,
        remainingSeconds,
        planTier,
        isSupabaseUser: true,
      };
    } catch {
      return null;
    }
  }

  // 2. Signed BerufBuddy session token
  if (parts.length !== 2) return null;
  try {
    const [payloadB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SIGNING_KEY)
      .update(payloadB64)
      .digest();
    const actualSig = base64UrlDecode(sigB64);
    if (expectedSig.length !== actualSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
      sid?: string;
      exp?: number;
    };
    if (!payload.sid || !payload.exp || payload.exp < Date.now()) {
      return null;
    }

    const quota = sessionQuotaStore.get(payload.sid);
    if (!quota || quota.expiresAt < Date.now()) {
      return null;
    }
    return {
      sessionId: payload.sid,
      remainingSeconds: quota.remainingSeconds,
      planTier: quota.planTier,
      isSupabaseUser: Boolean(quota.isSupabaseUser),
    };
  } catch {
    return null;
  }
}

function extractTokenFromHttpRequest(req: http.IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const wsProto = req.headers['sec-websocket-protocol'];
  if (typeof wsProto === 'string') {
    const tokens = wsProto.split(',').map((s) => s.trim());
    if (tokens.length >= 2 && tokens[0] === 'berufbuddy-auth' && tokens[1]) {
      return tokens[1];
    }
  }
  return null;
}

interface AuthenticatedRequest extends Request {
  authSession?: {
    sessionId: string;
    remainingSeconds: number;
    planTier: PlanTier;
    isSupabaseUser: boolean;
  };
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = extractTokenFromHttpRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication token required.' });
    return;
  }
  const verified = await verifyToken(token);
  if (!verified) {
    res.status(401).json({ error: 'Invalid or expired session token.' });
    return;
  }
  if (verified.remainingSeconds <= 0) {
    res.status(402).json({
      error: 'Aktive Gesprächsminuten für diese Sitzung aufgebraucht.',
      remainingSeconds: 0,
      planTier: verified.planTier,
    });
    return;
  }
  req.authSession = verified;
  next();
}

async function requireAuthAllowZeroQuota(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const token = extractTokenFromHttpRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication token required.' });
    return;
  }
  const verified = await verifyToken(token);
  if (!verified) {
    res.status(401).json({ error: 'Invalid or expired session token.' });
    return;
  }
  req.authSession = verified;
  next();
}

function verifyStripeWebhookSignature(
  rawBody: Buffer,
  sigHeader: string | undefined,
  secret: string
): boolean {
  if (!sigHeader || !secret) return false;
  const parts = sigHeader.split(',').map((p) => p.trim());
  let timestamp = '';
  const signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) return false;

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > 300) return false;

  const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  return signatures.some((sigHex) => {
    if (!/^[0-9a-f]+$/i.test(sigHex)) return false;
    const actualBuf = Buffer.from(sigHex, 'hex');
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  });
}

const app = express();
app.set('trust proxy', 1);

// Stripe Webhook MUST receive the raw unparsed JSON Buffer BEFORE express.json()
app.post(
  '/api/billing/webhook',
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response) => {
    if (!STRIPE_WEBHOOK_SECRET) {
      res.status(503).json({ error: 'Stripe webhook secret is not configured.' });
      return;
    }
    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody)) {
      res.status(400).json({ error: 'Invalid raw webhook payload.' });
      return;
    }
    const sigHeader = req.headers['stripe-signature'];
    const isValid = verifyStripeWebhookSignature(
      rawBody,
      typeof sigHeader === 'string' ? sigHeader : undefined,
      STRIPE_WEBHOOK_SECRET
    );
    if (!isValid) {
      res.status(400).json({ error: 'Invalid Stripe webhook signature.' });
      return;
    }

    try {
      const event = JSON.parse(rawBody.toString('utf8')) as {
        id?: string;
        type?: string;
        data?: {
          object?: {
            payment_status?: string;
            client_reference_id?: string | null;
            metadata?: {
              planTier?: string;
              sessionId?: string;
              userId?: string;
            };
          };
        };
      };

      if (event.id && processedStripeEvents.has(event.id)) {
        res.json({ received: true, duplicate: true });
        return;
      }

      if (event.type === 'checkout.session.completed') {
        const sessionObj = event.data?.object;
        const planTier = sessionObj?.metadata?.planTier as
          | Exclude<PlanTier, 'free'>
          | undefined;
        const pkg = planTier ? PLAN_PACKAGES[planTier] : undefined;
        const targetId =
          sessionObj?.client_reference_id ||
          sessionObj?.metadata?.sessionId ||
          sessionObj?.metadata?.userId;

        if (sessionObj?.payment_status !== 'unpaid' && pkg && targetId) {
          await creditQuotaSeconds(targetId, pkg.seconds, planTier!);
        }
      }

      if (event.id) {
        processedStripeEvents.add(event.id);
        pruneBoundedStores();
        savePersistedQuotaStore();
      }

      res.json({ received: true });
    } catch {
      res.status(400).json({ error: 'Malformed Stripe event payload.' });
    }
  }
);

app.use(express.json({ limit: '15mb' }));

const apiGeneralLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many API requests. Please wait a moment and try again.' },
});

const heavyAiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI generation rate limit reached. Please wait a moment.' },
});

// Strict IP rate limiter on anonymous session creation (max 3 per IP per 24h)
const authSessionIpLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error:
      'Maximales kostenloses Tageslimit erreicht. Bitte melden Sie sich an oder laden Sie Gesprächsminuten auf.',
  },
});

app.use('/api', apiGeneralLimiter);

app.post('/api/auth/session', authSessionIpLimiter, (req: Request, res: Response) => {
  pruneBoundedStores();
  const now = Date.now();
  const ipHash = hashClientIp(req.ip);
  let ipTrial = ipTrialStore.get(ipHash);
  if (!ipTrial || ipTrial.resetAt < now) {
    ipTrial = {
      remainingSeconds: FREE_TRIAL_SECONDS,
      resetAt: now + 24 * 60 * 60 * 1000,
    };
    ipTrialStore.set(ipHash, ipTrial);
  }

  const sessionId = `bp_${crypto.randomBytes(16).toString('hex')}`;
  const expiresAt = now + SESSION_TTL_MS;
  const remainingSeconds = Math.max(0, ipTrial.remainingSeconds);

  sessionQuotaStore.set(sessionId, {
    remainingSeconds,
    planTier: 'free',
    expiresAt,
    ipHash,
    isSupabaseUser: false,
  });
  savePersistedQuotaStore();

  const token = createSignedSessionToken(sessionId, expiresAt);
  res.json({
    token,
    expiresAt,
    remainingSeconds,
    planTier: 'free' as PlanTier,
  });
});

app.get(
  '/api/auth/me',
  requireAuthAllowZeroQuota,
  (req: AuthenticatedRequest, res: Response) => {
    res.json({
      authenticated: true,
      sessionId: req.authSession!.sessionId,
      remainingSeconds: req.authSession!.remainingSeconds,
      planTier: req.authSession!.planTier,
      isSupabaseUser: req.authSession!.isSupabaseUser,
    });
  }
);

// Transfer remaining seconds & tier from an anonymous bp_ guest token into an authenticated Supabase user
app.post(
  '/api/auth/transfer-guest',
  requireAuthAllowZeroQuota,
  async (req: AuthenticatedRequest, res: Response) => {
    const authSession = req.authSession!;
    if (!authSession.isSupabaseUser) {
      res.status(400).json({ error: 'Transfer erfordert eine angemeldete Sitzung.' });
      return;
    }

    const { guestToken } = (req.body || {}) as { guestToken?: string };
    if (!guestToken || typeof guestToken !== 'string') {
      res.status(400).json({ error: 'Ungültiges Gast-Token.' });
      return;
    }

    const verifiedGuest = await verifyToken(guestToken);
    if (!verifiedGuest || verifiedGuest.isSupabaseUser || !verifiedGuest.sessionId.startsWith('bp_')) {
      res.status(400).json({ error: 'Gast-Sitzung nicht gefunden oder bereits abgelaufen.' });
      return;
    }

    const guestQuota = sessionQuotaStore.get(verifiedGuest.sessionId);
    const userQuota = sessionQuotaStore.get(authSession.sessionId);
    if (!guestQuota || !userQuota) {
      res.status(404).json({ error: 'Kontingent konnte nicht übertragen werden.' });
      return;
    }

    const transferableSeconds = Math.max(0, guestQuota.remainingSeconds);
    if (transferableSeconds > 0 || guestQuota.planTier !== 'free') {
      userQuota.remainingSeconds += transferableSeconds;
      if (guestQuota.planTier === 'career_pro') {
        userQuota.planTier = 'career_pro';
      } else if (guestQuota.planTier === 'relocation' && userQuota.planTier === 'free') {
        userQuota.planTier = 'relocation';
      }
      // Zero out the consumed guest session so it cannot be transferred twice
      guestQuota.remainingSeconds = 0;
      guestQuota.planTier = 'free';
      savePersistedQuotaStore();
      await upsertSupabaseProfileQuota(
        authSession.sessionId,
        userQuota.remainingSeconds,
        userQuota.planTier
      );
    }

    res.json({
      transferredSeconds: transferableSeconds,
      remainingSeconds: userQuota.remainingSeconds,
      planTier: userQuota.planTier,
    });
  }
);

app.post(
  '/api/billing/checkout',
  requireAuthAllowZeroQuota,
  heavyAiLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const { planTier } = (req.body || {}) as { planTier?: string };
    if (planTier !== 'relocation' && planTier !== 'career_pro') {
      res.status(400).json({ error: 'Ungültiger Tarif gewählt.' });
      return;
    }

    if (!STRIPE_SECRET_KEY) {
      res.status(503).json({
        configured: false,
        error:
          'Stripe Checkout ist in dieser Vorschau noch nicht aktiviert (STRIPE_SECRET_KEY in Secrets setzen).',
      });
      return;
    }

    const pkg = PLAN_PACKAGES[planTier];
    const authSession = req.authSession!;

    // Derive redirect origin strictly from server APP_URL or validated request host
    let safeOrigin = '';
    const envAppUrl = process.env.APP_URL?.trim();
    if (envAppUrl) {
      try {
        const parsed = new URL(envAppUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          safeOrigin = parsed.origin;
        }
      } catch {
        safeOrigin = '';
      }
    }
    if (!safeOrigin) {
      const host = req.get('host') || 'localhost:3000';
      const safeHost = /^[a-zA-Z0-9.:-]+$/.test(host) ? host : 'localhost:3000';
      const proto = req.protocol === 'https' ? 'https' : 'http';
      safeOrigin = `${proto}://${safeHost}`;
    }

    try {
      const params = new URLSearchParams();
      params.set('mode', 'payment');
      params.set('success_url', `${safeOrigin}/?checkout=success&plan=${planTier}`);
      params.set('cancel_url', `${safeOrigin}/?checkout=cancel`);
      params.set('client_reference_id', authSession.sessionId);
      params.set('metadata[planTier]', planTier);
      params.set('metadata[sessionId]', authSession.sessionId);
      if (authSession.isSupabaseUser) {
        params.set('metadata[userId]', authSession.sessionId);
      }

      if (pkg.priceEnv) {
        params.set('line_items[0][price]', pkg.priceEnv);
        params.set('line_items[0][quantity]', '1');
      } else {
        params.set('line_items[0][price_data][currency]', 'usd');
        params.set('line_items[0][price_data][unit_amount]', String(pkg.amountCents));
        params.set('line_items[0][price_data][product_data][name]', pkg.name);
        params.set('line_items[0][quantity]', '1');
      }

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      const stripeJson = (await stripeRes.json()) as {
        url?: string;
        error?: { message?: string };
      };
      if (!stripeRes.ok || !stripeJson.url || !stripeJson.url.startsWith('https://')) {
        res.status(502).json({
          error: stripeJson.error?.message || 'Stripe Checkout-Sitzung fehlgeschlagen.',
        });
        return;
      }

      res.json({ checkoutUrl: stripeJson.url });
    } catch {
      res.status(502).json({ error: 'Verbindung zu Stripe fehlgeschlagen.' });
    }
  }
);

function formatApiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'API access denied. Please verify your GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('API key not valid')) {
    return {
      status: 400,
      message: 'Invalid Gemini API key. Please check Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Rate limit reached on Gemini API. Please wait a moment and try again.',
    };
  }
  return {
    status: 500,
    message: raw || 'Unexpected server error calling Gemini API.',
  };
}

function buildStrictnessGuidance(strictness?: string): string {
  if (strictness === 'friendly') {
    return 'Interviewer personality mode (FRIENDLY): Warm, encouraging, and patient German startup recruiter. Give the candidate room to finish thoughts and keep follow-ups supportive.';
  }
  if (strictness === 'challenging') {
    return 'Interviewer personality mode (CHALLENGING): Direct, brisk, time-conscious Frankfurt corporate HR lead. Probe vague statements, numbers, or CV gaps assertively with crisp follow-up questions.';
  }
  return 'Interviewer personality mode (STANDARD): Balanced, structured, attentive German HR partner — polite yet focused on clear concrete examples.';
}

function buildRegionalGuidance(region?: string, register?: string): string {
  const isDu = register === 'Du-Form';
  if (region === 'hamburg') {
    return `Regionaler Sprachstil (Hamburg / Norddeutschland): Begrüße authentisch norddeutsch (${isDu ? '„Moin!“' : '„Guten Tag!“ oder locker „Moin!“'}), sprich klar, unaufgeregt und hanseatisch-pragmatisch. Nutze gelegentlich dezente norddeutsche Wendungen wie „kriegen wir hin“ oder „das passt gut“.`;
  }
  if (region === 'vienna') {
    return `Regionaler Sprachstil (Wien / Österreich): Begrüße authentisch österreichisch (${isDu ? '„Servus!“ oder „Hallo!“' : '„Grüß Gott!“'}), verbindlich und charmant-höflich. Nutze gelegentlich österreichische Standardbegriffe wie „Jänner“, „Matura“, „eh“ („das passt eh“) oder „Kollegin/Kollege“.`;
  }
  if (region === 'zurich') {
    return `Regionaler Sprachstil (Zürich / Schweiz): Begrüße authentisch schweizerisch (${isDu ? '„Hoi!“ oder „Sali!“' : '„Grüezi!“'}), höflich, präzise und respektvoll. Nutze gelegentlich Schweizer Hochdeutsch wie „allfällig“, „Matura“, „Salär“ oder „danke vielmals“.`;
  }
  return `Regionaler Sprachstil (München / Süddeutschland): Begrüße authentisch süddeutsch (${isDu ? '„Servus!“ oder „Hallo!“' : '„Grüß Gott!“ oder „Guten Tag!“'}), freundlich und verbindlich, mit natürlichen Wendungen wie „schauen wir mal“ oder „passt perfekt“.`;
}

interface PrepareInterviewRequestBody {
  rawJobPosting: string;
  rawCv?: string;
  register?: 'Sie-Form' | 'Du-Form';
  strictness?: 'friendly' | 'standard' | 'challenging';
}

app.post(
  '/api/prepare-interview',
  requireAuth,
  heavyAiLimiter,
  async (req: Request, res: Response) => {
    try {
      const {
        rawJobPosting,
        rawCv = '',
        register = 'Sie-Form',
        strictness = 'standard',
      } = req.body as PrepareInterviewRequestBody;

      const cleanedPosting = (rawJobPosting ?? '').trim();
      if (cleanedPosting.length < 20) {
        res.status(400).json({
          error: 'Bitte fügen Sie eine Stellenanzeige (mind. 20 Zeichen) ein.',
        });
        return;
      }
      if (cleanedPosting.length > 20000 || rawCv.length > 20000) {
        res.status(400).json({ error: 'Eingabetext überschreitet das Limit von 20.000 Zeichen.' });
        return;
      }

      const systemInstruction = `You prepare a realistic German video job interview roleplay for an expat candidate from a pasted job posting and optional CV notes.
Extract structured German roleplay parameters accurately:
- companyName: Target company name found in the job posting (or realistic inferred German company name like "Mittelstand Tech GmbH" if omitted).
- companySlug: Lowercase ASCII domain slug (a-z and hyphens only, e.g., "siemens-demo" or "allianz-tech").
- roleTitle: Concise German or bilingual job title for the call header.
- location: City + department context (e.g., "München · Engineering & Recruiting").
- partnerName: Realistic German HR or hiring manager name matching ${register}.
- partnerRole: Realistic German role title (e.g., "Senior HR Partner" or "Recruiting Lead").
- topSkills: Exactly 3 key required skills extracted from the job posting (concise German/tech terms).
- objectives: Exactly 3 tailored German interview objectives covering motivation/fit, one role-specific skill or CV question, and candidate questions.
- briefing: 2–3 concise German sentences setting up the interview call.
- starterPhrases: 3 natural German starter phrases (with English glosses) tailored to this role and ${register}.`;

      const prompt = `Register: ${register}\nStrictness: ${strictness}\n\nJob Posting:\n${cleanedPosting}\n\n${
        rawCv.trim() ? `Candidate CV / Notes:\n${rawCv.trim()}` : ''
      }`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              companyName: { type: Type.STRING },
              companySlug: { type: Type.STRING },
              roleTitle: { type: Type.STRING },
              location: { type: Type.STRING },
              partnerName: { type: Type.STRING },
              partnerRole: { type: Type.STRING },
              topSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
              objectives: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    label: { type: Type.STRING },
                  },
                  required: ['id', 'label'],
                },
              },
              briefing: { type: Type.STRING },
              starterPhrases: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    german: { type: Type.STRING },
                    english: { type: Type.STRING },
                  },
                  required: ['german', 'english'],
                },
              },
            },
            required: [
              'companyName',
              'companySlug',
              'roleTitle',
              'location',
              'partnerName',
              'partnerRole',
              'topSkills',
              'objectives',
              'briefing',
              'starterPhrases',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        companyName: string;
        companySlug: string;
        roleTitle: string;
        location: string;
        partnerName: string;
        partnerRole: string;
        topSkills: string[];
        objectives: Array<{ id: string; label: string }>;
        briefing: string;
        starterPhrases: Array<{ german: string; english: string }>;
      };

      const safeSlug =
        (parsed.companySlug || 'karriere-demo')
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '')
          .slice(0, 28) || 'karriere-demo';

      res.json({
        ...parsed,
        topSkills: (parsed.topSkills || []).slice(0, 3),
        objectives: (parsed.objectives || []).slice(0, 3),
        callerBadge: `hr@${safeSlug}.de — Video-Erstgespräch`,
        strictness,
        register,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  }
);

interface StartRequestBody {
  scenario: {
    title: string;
    location: string;
    partnerName: string;
    partnerRole: string;
    register: string;
    briefing: string;
    objectives: Array<{ id: string; label: string }>;
    customContext?: string;
    cvJobContext?: string;
    strictness?: 'friendly' | 'standard' | 'challenging';
    companyName?: string;
  };
  level: string;
}

app.post(
  '/api/simulate/start',
  requireAuth,
  heavyAiLimiter,
  async (req: Request, res: Response) => {
    try {
      const { scenario, level } = req.body as StartRequestBody;
      if (!scenario || !level) {
        res.status(400).json({ error: 'Missing scenario or CEFR level.' });
        return;
      }

      const systemInstruction = `You are ${scenario.partnerName} (${scenario.partnerRole}) at "${scenario.location}".
You are simulating an authentic real-world German conversation for a learner at CEFR level ${level}.
Scenario briefing: ${scenario.briefing}
${scenario.companyName ? `Target company: ${scenario.companyName}` : ''}
${scenario.customContext ? `Additional user context: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}
Expected register: ${scenario.register}.
${buildStrictnessGuidance(scenario.strictness)}

Rules for your opening line:
- Speak natural, authentic German suited to a real person in Germany/Austria/Switzerland in this exact situation (never robotic textbook German).
- Keep your opening under 30 words so it feels natural and brisk.
- Adapt vocabulary complexity and sentence length appropriately for CEFR ${level}.
- End with a natural prompt/question that invites the learner to respond.
- Also provide an accurate English translation.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: 'Start the German roleplay simulation now with your opening greeting and prompt.',
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              partnerReplyGerman: { type: Type.STRING },
              partnerReplyEnglish: { type: Type.STRING },
            },
            required: ['partnerReplyGerman', 'partnerReplyEnglish'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json(parsed);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  }
);

interface TurnRequestBody {
  scenario: {
    title: string;
    location: string;
    partnerName: string;
    partnerRole: string;
    register: string;
    briefing: string;
    objectives: Array<{ id: string; label: string }>;
    customContext?: string;
    cvJobContext?: string;
    strictness?: 'friendly' | 'standard' | 'challenging';
    companyName?: string;
  };
  level: string;
  history: Array<{ role: 'partner' | 'user'; german: string }>;
  userMessage: string;
  alreadyCompletedObjectiveIds: string[];
}

// Ultra-light live turn endpoint: ThinkingLevel.LOW + minimal schema for sub-second response
app.post('/api/simulate/turn', requireAuth, async (req: Request, res: Response) => {
  try {
    const { scenario, level, history, userMessage, alreadyCompletedObjectiveIds = [] } =
      req.body as TurnRequestBody;

    if (!scenario || !userMessage?.trim()) {
      res.status(400).json({ error: 'Missing scenario or user message.' });
      return;
    }

    const objectivesText = scenario.objectives
      .map(
        (obj) =>
          `- [${obj.id}] ${obj.label} (${
            alreadyCompletedObjectiveIds.includes(obj.id) ? 'ALREADY COMPLETED' : 'OPEN'
          })`
      )
      .join('\n');

    const transcript = history
      .slice(-10)
      .map((t) => `${t.role === 'partner' ? scenario.partnerName : 'Lernende/r'}: ${t.german}`)
      .join('\n');

    const systemInstruction = `You are ${scenario.partnerName} (${scenario.partnerRole}) at "${scenario.location}", staying strictly in character during a fast-paced German conversation at CEFR ${level} (${scenario.register}).
Scenario: ${scenario.briefing}
${scenario.companyName ? `Company: ${scenario.companyName}` : ''}
${scenario.customContext ? `Custom details: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}
${buildStrictnessGuidance(scenario.strictness)}

Mission objectives to track:
${objectivesText}

Rules (keep latency ultra-low — do NOT evaluate grammar here):
- Respond naturally in German (25–35 words max) using brief active-listening cues like "Mhm, verstehe", "Alles klar", or "Interessant" when natural, then ask one focused follow-up question.
- Provide an accurate concise English translation in partnerReplyEnglish.
- Return all satisfied objective IDs (previous + newly fulfilled) in completedObjectiveIds.
- Set conversationComplete to true only if all objectives are naturally wrapped up.`;

    const prompt = `Recent conversation:\n${transcript}\n\nLearner's newest message:\n"${userMessage}"`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            partnerReplyGerman: { type: Type.STRING },
            partnerReplyEnglish: { type: Type.STRING },
            completedObjectiveIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            conversationComplete: { type: Type.BOOLEAN },
          },
          required: [
            'partnerReplyGerman',
            'partnerReplyEnglish',
            'completedObjectiveIds',
            'conversationComplete',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

interface HintsRequestBody {
  scenario: {
    title: string;
    category?: string;
    partnerName: string;
    partnerRole: string;
    register: string;
    briefing: string;
    customContext?: string;
    cvJobContext?: string;
  };
  level: string;
  lastPartnerUtterance: string;
  recentHistory?: Array<{ role: 'partner' | 'user'; german: string }>;
}

const handleOnDemandHints = async (req: Request, res: Response) => {
  try {
    const { scenario, level, lastPartnerUtterance, recentHistory = [] } =
      req.body as HintsRequestBody;

    if (!scenario || !lastPartnerUtterance?.trim()) {
      res.status(400).json({ error: 'Missing scenario or last partner utterance.' });
      return;
    }

    const recentText = recentHistory
      .slice(-6)
      .map((t) => `${t.role === 'partner' ? scenario.partnerName : 'Kandidat/in'}: ${t.german}`)
      .join('\n');

    const systemInstruction = `You provide an on-demand discreet German "Interview Cheat Sheet" note card during a live conversation (${scenario.title}, ${scenario.register}, target CEFR ${level}).
Context: ${scenario.briefing}
${scenario.customContext ? `Additional context: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}

Produce:
1. stickyKeywords: Exactly 3 ultra-concise German keywords (1–2 words each, e.g. "Schnittstelle", "Termindruck", "priorisieren") the candidate can glance at while speaking without reading sentences.
2. powerVerb: Exactly 1 strong, natural German action verb fit for this answer with its grammar/case cue (e.g. "verantworten (+ Akk.)" or "abstimmen (mit + Dativ)").
3. starterPhrases: Exactly 3 natural, concise German starter sentences directly answering the partner's latest question/utterance in ${scenario.register} appropriate for CEFR ${level}, each with a concise English meaning.
4. keyVocabulary: 3 to 4 high-value German terms relevant to this moment and the CV/job context (if provided), with grammar hint (e.g., "der / Pl." or "Verb + Dativ") and English translation.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Recent dialogue:\n${recentText}\n\nLatest utterance from ${scenario.partnerName}:\n"${lastPartnerUtterance}"`,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            stickyKeywords: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            powerVerb: { type: Type.STRING },
            starterPhrases: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  german: { type: Type.STRING },
                  english: { type: Type.STRING },
                },
                required: ['german', 'english'],
              },
            },
            keyVocabulary: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  german: { type: Type.STRING },
                  hint: { type: Type.STRING },
                  english: { type: Type.STRING },
                },
                required: ['german', 'hint', 'english'],
              },
            },
          },
          required: ['stickyKeywords', 'powerVerb', 'starterPhrases', 'keyVocabulary'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
};

// Expose both /api/simulate/hint (on-demand spec) and /api/simulate/hints
app.post('/api/simulate/hint', requireAuth, handleOnDemandHints);
app.post('/api/simulate/hints', requireAuth, handleOnDemandHints);

interface EvaluateRequestBody {
  scenario: {
    title: string;
    category?: string;
    register: string;
    objectives: Array<{ id: string; label: string }>;
    cvJobContext?: string;
  };
  level: string;
  liveSessionId?: string;
  turns: Array<{ role: 'partner' | 'user'; german: string }>;
  completedObjectiveIds: string[];
}

const handleDebriefEvaluation = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { scenario, level, liveSessionId, turns = [], completedObjectiveIds = [] } =
      req.body as EvaluateRequestBody;

    const authSession = req.authSession!;
    const hasCapturedLiveCall =
      Boolean(liveSessionId) &&
      liveTranscriptStore.has(liveSessionId!) &&
      !consumedZeroQuotaDebriefs.has(liveSessionId!);

    if (authSession.remainingSeconds <= 0 && !hasCapturedLiveCall) {
      res.status(402).json({
        error: 'Aktive Gesprächsminuten für diese Sitzung aufgebraucht.',
        remainingSeconds: 0,
        planTier: authSession.planTier,
      });
      return;
    }

    if (authSession.remainingSeconds <= 0 && liveSessionId && hasCapturedLiveCall) {
      consumedZeroQuotaDebriefs.add(liveSessionId);
    }

    // Prefer server-captured WebSocket transcript when available and non-empty
    const serverCaptured = liveSessionId ? liveTranscriptStore.get(liveSessionId) : undefined;
    const effectiveTurns =
      serverCaptured && serverCaptured.some((t) => t.role === 'user') ? serverCaptured : turns;

    let userTurnCounter = 0;
    const transcript = effectiveTurns
      .map((t) => {
        if (t.role === 'user') {
          const line = `Lernende/r [UserTurnIndex=${userTurnCounter}]: ${t.german}`;
          userTurnCounter += 1;
          return line;
        }
        return `Partner: ${t.german}`;
      })
      .join('\n');

    if (userTurnCounter === 0) {
      res.status(400).json({ error: 'No user utterances captured for debrief.' });
      return;
    }

    const systemInstruction = `You are a senior German career & language assessor performing the comprehensive post-call HR Debrief for an expat candidate in "${scenario.title}" (Target CEFR: ${level}, Expected Register: ${scenario.register}).
Completed objectives: ${completedObjectiveIds.length} of ${scenario.objectives.length}.
${scenario.cvJobContext ? `CV / Job Context:\n${scenario.cvJobContext}` : ''}

Give honest, specific, actionable feedback grounded strictly in what the learner actually said in the full transcript.
Include:
1. hiringVerdict: An internal DACH HR Hiring Committee assessment (rather than a school grade):
   - status: Pick strictly one of: "Einladung zur 2. Runde" (clear, polite, concrete, persuasive), "Wackelkandidat (Sprachlich unsicher)" (understandable but hesitant, imprecise, or minor register lapses), or "Absage (Zu vage / Register-Fehler)" (too brief/vague, serious Sie/du errors, or major comprehension breakdowns).
   - recruiterNote: 2 crisp German sentences written like an internal HR memo explaining why the candidate earned this verdict based on concrete answers from the transcript.
   - dachCulturalFeedback: 1–2 concise German sentences on DACH workplace & communication expectations (directness, concrete examples, politeness, Sie/du consistency).
2. Standard GER summary, estimatedCefr, strengths, focusAreas, rubric (4 criteria: "Verständlichkeit", "Grammatik & Satzbau", "Wortschatz & Ausdruck", "Register & Höflichkeit" rated "Stark" | "Solide" | "Ausbaufähig"), and nextStepAdvice.
3. grammarWordOrderNotes: 2 to 4 concrete grammar & syntax observations specifically analyzing Hauptsatz vs. Nebensatz verb placement, case endings (Dativ/Akkusativ), separable verbs, or preposition usage from the transcript.
4. registerCheck: Check whether the candidate consistently stayed in "${scenario.register}" throughout the call. Set status to "konsequent" if clean, or "gemischt" if they slipped (e.g., switching between "Sie" and "du"). List any concrete flagged slips in flaggedSlips (empty array if none).
5. fillerWordCheck: Detect English filler/hesitation words or slip-ups in the transcript (e.g., "um", "uh", "actually", "like", "you know", "so yeah", "I mean") and count how many times they appeared (count: integer). List detected expressions in detectedFillers (empty array if clean) and provide a practical tip suggesting natural German alternatives like "also", "eigentlich", "genau genommen".
6. phrasingUpgrades: Up to 4 concrete side-by-side upgrades of actual sentences the learner said. Each item MUST reference a valid 0-based UserTurnIndex from the transcript as turnIndex, quote the learner's utterance as userSaid, provide an idiomatic native-German upgrade appropriate for this call as nativeUpgrade, and briefly explain why in German/English in explanation.
7. keyVocabularyLearned: 3 to 5 high-value German phrases or terms relevant to the learner's answers and mistakes (each with german, grammarHint such as "die / Pl." or "Verb + Akkusativ", english, and example sentence in German).`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Full dialogue transcript:\n${transcript}`,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            hiringVerdict: {
              type: Type.OBJECT,
              properties: {
                status: {
                  type: Type.STRING,
                  enum: [
                    'Einladung zur 2. Runde',
                    'Wackelkandidat (Sprachlich unsicher)',
                    'Absage (Zu vage / Register-Fehler)',
                  ],
                },
                recruiterNote: { type: Type.STRING },
                dachCulturalFeedback: { type: Type.STRING },
              },
              required: ['status', 'recruiterNote', 'dachCulturalFeedback'],
            },
            summary: { type: Type.STRING },
            estimatedCefr: { type: Type.STRING, enum: ['A2', 'B1', 'B2', 'C1'] },
            strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
            focusAreas: { type: Type.ARRAY, items: { type: Type.STRING } },
            grammarWordOrderNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
            rubric: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  criterion: { type: Type.STRING },
                  rating: { type: Type.STRING, enum: ['Stark', 'Solide', 'Ausbaufähig'] },
                  feedback: { type: Type.STRING },
                },
                required: ['criterion', 'rating', 'feedback'],
              },
            },
            nextStepAdvice: { type: Type.STRING },
            registerCheck: {
              type: Type.OBJECT,
              properties: {
                status: { type: Type.STRING, enum: ['konsequent', 'gemischt'] },
                verdict: { type: Type.STRING },
                flaggedSlips: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['status', 'verdict', 'flaggedSlips'],
            },
            fillerWordCheck: {
              type: Type.OBJECT,
              properties: {
                count: { type: Type.INTEGER },
                detectedFillers: { type: Type.ARRAY, items: { type: Type.STRING } },
                tip: { type: Type.STRING },
              },
              required: ['count', 'detectedFillers', 'tip'],
            },
            phrasingUpgrades: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  turnIndex: { type: Type.INTEGER },
                  userSaid: { type: Type.STRING },
                  nativeUpgrade: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                },
                required: ['turnIndex', 'userSaid', 'nativeUpgrade', 'explanation'],
              },
            },
            keyVocabularyLearned: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  german: { type: Type.STRING },
                  grammarHint: { type: Type.STRING },
                  english: { type: Type.STRING },
                  example: { type: Type.STRING },
                },
                required: ['german', 'grammarHint', 'english', 'example'],
              },
            },
          },
          required: [
            'hiringVerdict',
            'summary',
            'estimatedCefr',
            'strengths',
            'focusAreas',
            'grammarWordOrderNotes',
            'rubric',
            'nextStepAdvice',
            'registerCheck',
            'fillerWordCheck',
            'phrasingUpgrades',
            'keyVocabularyLearned',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    res.json(parsed);
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
};

// Deep end-of-call grading available at both /api/simulate/debrief and /api/simulate/evaluate
app.post('/api/simulate/debrief', requireAuthAllowZeroQuota, heavyAiLimiter, handleDebriefEvaluation);
app.post('/api/simulate/evaluate', requireAuthAllowZeroQuota, heavyAiLimiter, handleDebriefEvaluation);

interface TtsRequestBody {
  text: string;
  voiceName?: string;
  style?: string;
}

app.post('/api/tts', requireAuth, heavyAiLimiter, async (req: Request, res: Response) => {
  try {
    const { text, voiceName, style } = req.body as TtsRequestBody;
    if (!text?.trim()) {
      res.status(400).json({ error: 'Missing text for speech synthesis.' });
      return;
    }

    const allowedVoices = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
    const selectedVoice = voiceName && allowedVoices.includes(voiceName) ? voiceName : 'Kore';

    const response = await ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: text.trim(),
              speechMetadata: {
                style: style || 'Natural, clear native German speaker at moderate conversational pace',
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: selectedVoice },
          },
        },
      },
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      res.status(502).json({ error: 'No audio returned from speech synthesizer.' });
      return;
    }

    res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

interface TranscribeRequestBody {
  audioBase64: string;
  mimeType: string;
}

app.post(
  '/api/transcribe',
  requireAuth,
  heavyAiLimiter,
  async (req: Request, res: Response) => {
    try {
      const { audioBase64, mimeType } = req.body as TranscribeRequestBody;
      if (!audioBase64 || !mimeType) {
        res.status(400).json({ error: 'Missing audio data or mimeType.' });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text: 'Transcribe the spoken German audio accurately. Preserve proper German capitalization, punctuation, and umlauts (ä, ö, ü, ß). Return only the exact transcribed German text without quotes or commentary.',
            },
          ],
        },
      });

      res.json({ text: (response.text ?? '').trim() });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  }
);

// Shadow & Re-Speak pronunciation/accuracy/cadence scorer for Scorecard upgrades
app.post(
  '/api/simulate/shadow-score',
  requireAuthAllowZeroQuota,
  heavyAiLimiter,
  async (req: Request, res: Response) => {
    try {
      const { targetGerman, spokenGerman, register = 'Sie-Form' } = req.body as {
        targetGerman?: string;
        spokenGerman?: string;
        register?: string;
      };
      const target = (targetGerman ?? '').trim();
      const spoken = (spokenGerman ?? '').trim();
      if (!target || !spoken) {
        res.status(400).json({ error: 'Ziel- oder gesprochener Satz fehlt.' });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Target native German sentence (${register}):\n"${target}"\n\nLearner's re-spoken transcript:\n"${spoken}"`,
        config: {
          systemInstruction:
            'You are a concise German pronunciation & executive speaking coach scoring a "Shadow & Re-Speak" drill. Compare the learner transcript to the native German sentence. Give a fair score from 0 to 100 (rewarding intact key wording, grammar endings, and natural phrasing; tolerating minor ASR punctuation differences), 1 concise German sentence in accuracyNote, and 1 concise German tip in cadenceNote on rhythm, stress, or vocal confidence.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              score: { type: Type.INTEGER },
              accuracyNote: { type: Type.STRING },
              cadenceNote: { type: Type.STRING },
            },
            required: ['score', 'accuracyNote', 'cadenceNote'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        score?: number;
        accuracyNote?: string;
        cadenceNote?: string;
      };
      res.json({
        score: Math.max(0, Math.min(100, Number(parsed.score ?? 75))),
        spokenTranscript: spoken,
        accuracyNote: parsed.accuracyNote ?? 'Satzstruktur gut getroffen.',
        cadenceNote: parsed.cadenceNote ?? 'Betonen Sie die Verben am Satzende ruhig und deutlich.',
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  }
);

// B2B / Relocation Agency & Language School Coach Portal endpoints
function isAuthorizedCoachAdmin(req: AuthenticatedRequest): boolean {
  const headerVal = req.headers['x-coach-admin-key'];
  const providedKey = typeof headerVal === 'string' ? headerVal.trim() : '';
  if (COACH_ADMIN_KEY && providedKey) {
    const expectedBuf = Buffer.from(COACH_ADMIN_KEY, 'utf8');
    const actualBuf = Buffer.from(providedKey, 'utf8');
    if (
      expectedBuf.length === actualBuf.length &&
      crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      return true;
    }
  }
  return req.authSession?.planTier === 'career_pro';
}

app.get(
  '/api/coach/overview',
  requireAuthAllowZeroQuota,
  (req: AuthenticatedRequest, res: Response) => {
    const isCoachAuthorized = isAuthorizedCoachAdmin(req);
    const promos = isCoachAuthorized
      ? Array.from(coachPromoStore.values())
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 20)
      : [];
    const assignments = [...coachAssignmentStore].reverse().slice(0, 30);
    res.json({ promos, assignments, isCoachAuthorized });
  }
);

app.post(
  '/api/coach/codes',
  requireAuthAllowZeroQuota,
  (req: AuthenticatedRequest, res: Response) => {
    if (!isAuthorizedCoachAdmin(req)) {
      res.status(403).json({
        error:
          'Nur mit aktivem Career-Pro-Tarif oder gültigem COACH_ADMIN_KEY können 10er-Teamcodes erstellt werden.',
      });
      return;
    }
    const { coachOrg, planTier = 'career_pro' } = req.body as {
      coachOrg?: string;
      planTier?: 'relocation' | 'career_pro';
    };
    const cleanOrg = (coachOrg ?? '').trim().slice(0, 80);
    if (cleanOrg.length < 2) {
      res.status(400).json({ error: 'Bitte Namen der Agentur oder Sprachschule angeben.' });
      return;
    }
    const resolvedTier: Exclude<PlanTier, 'free'> =
      planTier === 'relocation' ? 'relocation' : 'career_pro';
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const code = `DACH-${suffix}-10`;
    const record: CoachPromoCodeRecord = {
      code,
      coachOrg: cleanOrg,
      planTier: resolvedTier,
      seatsTotal: 10,
      seatsRemaining: 10,
      createdAt: Date.now(),
    };
    coachPromoStore.set(code, record);
    if (coachPromoStore.size > 200) {
      const oldestKey = coachPromoStore.keys().next().value;
      if (oldestKey) coachPromoStore.delete(oldestKey);
    }
    savePersistedQuotaStore();
    res.status(201).json({ promo: record });
  }
);

app.post(
  '/api/coach/redeem',
  requireAuthAllowZeroQuota,
  heavyAiLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    const authSession = req.authSession!;
    const rawCode = String((req.body as { code?: string })?.code ?? '')
      .trim()
      .toUpperCase();
    if (!rawCode) {
      res.status(400).json({ error: 'Bitte einen gültigen Team- oder Coach-Code eingeben.' });
      return;
    }

    const promo = coachPromoStore.get(rawCode);
    if (!promo || promo.seatsRemaining <= 0) {
      res.status(404).json({
        error: 'Code ungültig oder alle 10 Plätze dieses Kontingents wurden bereits eingelöst.',
      });
      return;
    }

    promo.seatsRemaining -= 1;
    const pkg = PLAN_PACKAGES[promo.planTier];
    await creditQuotaSeconds(authSession.sessionId, pkg.seconds, promo.planTier);
    const updated = sessionQuotaStore.get(authSession.sessionId);

    res.json({
      redeemed: true,
      coachOrg: promo.coachOrg,
      planTier: updated?.planTier ?? promo.planTier,
      remainingSeconds: updated?.remainingSeconds ?? pkg.seconds,
      seatsRemaining: promo.seatsRemaining,
    });
  }
);

app.post(
  '/api/coach/assignments',
  requireAuthAllowZeroQuota,
  (req: AuthenticatedRequest, res: Response) => {
    if (!isAuthorizedCoachAdmin(req)) {
      res.status(403).json({
        error:
          'Nur mit aktivem Career-Pro-Tarif oder gültigem COACH_ADMIN_KEY können Klienten-Aufgaben zugewiesen werden.',
      });
      return;
    }
    const {
      clientName,
      scenarioTitle,
      companyName,
      level = 'B1',
      register = 'Sie-Form',
      customContext,
    } = req.body as Partial<CoachAssignmentRecord>;
    if (!clientName?.trim() || !scenarioTitle?.trim()) {
      res.status(400).json({ error: 'Klientenname und Szenario-Titel sind erforderlich.' });
      return;
    }
    const assignment: CoachAssignmentRecord = {
      id: `assign_${crypto.randomBytes(6).toString('hex')}`,
      clientName: clientName.trim().slice(0, 80),
      scenarioTitle: scenarioTitle.trim().slice(0, 120),
      companyName: companyName?.trim().slice(0, 80) || undefined,
      level: ['A2', 'B1', 'B2', 'C1'].includes(String(level)) ? String(level) : 'B1',
      register: register === 'Du-Form' ? 'Du-Form' : 'Sie-Form',
      customContext: customContext?.trim().slice(0, 1200) || undefined,
      createdAt: Date.now(),
    };
    coachAssignmentStore.push(assignment);
    if (coachAssignmentStore.length > 100) {
      coachAssignmentStore.shift();
    }
    savePersistedQuotaStore();
    res.status(201).json({ assignment });
  }
);

interface LiveDealInit {
  salaryEuro: number;
  targetSalaryEuro: number;
  vacationDays: number;
  targetVacationDays: number;
  remoteDays: number;
  targetRemoteDays: number;
  overtimeRule: 'abgegolten' | 'freizeitausgleich';
  won: boolean;
}

interface LiveInitPayload {
  type: 'init';
  level: string;
  scenario: {
    id?: string;
    title: string;
    category?: string;
    location: string;
    partnerName: string;
    partnerRole: string;
    register: string;
    voiceName?: string;
    briefing: string;
    objectives: Array<{ id: string; label: string }>;
    customContext?: string;
    cvJobContext?: string;
    strictness?: 'friendly' | 'standard' | 'challenging';
    region?: 'munich' | 'hamburg' | 'vienna' | 'zurich';
    companyName?: string;
    isPanelMode?: boolean;
    secondaryPartnerName?: string;
    secondaryPartnerRole?: string;
    isWarmupDrill?: boolean;
    isNegotiation?: boolean;
    screenShareEnabled?: boolean;
    initialDeal?: LiveDealInit;
  };
}

interface LiveClientMessage {
  type: 'init' | 'audio' | 'repeat' | 'trigger_screen_share' | 'end';
  data?: string;
  level?: string;
  scenario?: LiveInitPayload['scenario'];
}

interface AuthenticatedSocketRequest extends http.IncomingMessage {
  authSessionId?: string;
}

function detectPanelSpeakerFromText(text: string): 'hr' | 'lead' | null {
  const lower = text.toLowerCase();
  if (
    lower.includes('danke sabine') ||
    lower.includes('markus hier') ||
    lower.includes('herr dr. hoffmann') ||
    lower.includes('fachliche rückfrage') ||
    lower.includes('aus fachlicher sicht') ||
    lower.includes('übernehme ich') ||
    lower.includes('fallstudie')
  ) {
    return 'lead';
  }
  if (
    lower.includes('danke markus') ||
    lower.includes('sabine hier') ||
    lower.includes('kündigungsfrist') ||
    lower.includes('rahmenbedingungen') ||
    lower.includes('gehaltsvorstellung') ||
    lower.includes('unternehmenskultur')
  ) {
    return 'hr';
  }
  return null;
}

async function buildScreenSharePayload(
  scenario: LiveInitPayload['scenario']
): Promise<{
  title: string;
  mode: 'cv' | 'case';
  subtitle: string;
  body: string;
  bullets: string[];
}> {
  if (scenario.cvJobContext && scenario.cvJobContext.trim().length > 20) {
    try {
      const res = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Candidate CV / Role context:\n${scenario.cvJobContext.slice(0, 3000)}`,
        config: {
          systemInstruction:
            'Create a realistic German "Screen Share" walkthrough card for Phase 3 of a corporate video interview based on the candidate CV/job context. Highlight one concrete project, metric, or transition gap for live discussion.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              subtitle: { type: Type.STRING },
              body: { type: Type.STRING },
              bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['title', 'subtitle', 'body', 'bullets'],
          },
        },
      });
      const parsed = JSON.parse((res.text ?? '{}').trim()) as {
        title?: string;
        subtitle?: string;
        body?: string;
        bullets?: string[];
      };
      if (parsed.title && parsed.body) {
        return {
          title: parsed.title,
          mode: 'cv',
          subtitle: parsed.subtitle || 'Lebenslauf-Auszug (geteilter Bildschirm)',
          body: parsed.body,
          bullets: (parsed.bullets || []).slice(0, 3),
        };
      }
    } catch {
      // fall through cleanly to structured German case study
    }
  }

  return {
    title: 'Fallstudie: Lieferverzögerung beim Schlüsselkunden',
    mode: 'case',
    subtitle: 'Eskalations-E-Mail · Fachabteilung & Kundenkontakt',
    body: '„Sehr geehrtes Team, durch das fehlende Update verzögert sich unsere Produktion um 10 Werktage. Bitte senden Sie bis 16:00 Uhr einen konkreten Maßnahmenplan.“',
    bullets: [
      'Ursache sachlich einordnen (ohne Schuldzuweisung)',
      'Sofortigen Zwischenstand & Workaround anbieten',
      'Verbindlichen Zeitplan für die Freigabe nennen',
    ],
  };
}

function setupLiveWebSocket(server: http.Server) {
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) =>
      protocols.has('berufbuddy-auth') ? 'berufbuddy-auth' : false,
  });

  server.on('upgrade', async (request: AuthenticatedSocketRequest, socket, head) => {
    const urlPath = (request.url ?? '').split('?')[0];
    if (urlPath !== '/api/live') return;

    const token = extractTokenFromHttpRequest(request);
    const verified = token ? await verifyToken(token) : null;

    if (!verified) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (verified.remainingSeconds <= 0) {
      socket.write('HTTP/1.1 402 Payment Required\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    request.authSessionId = verified.sessionId;
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (clientWs: WebSocket, request: AuthenticatedSocketRequest) => {
    const authSessionId = request.authSessionId;
    const liveSessionId = `live_${crypto.randomBytes(12).toString('hex')}`;
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosing = false;
    let lastDeductedAt = Date.now();
    const frictionTimers: NodeJS.Timeout[] = [];

    // Server-side transcript capture, panel speaker tracking, negotiation meter & objective tracking
    const serverTranscript: StoredTranscriptTurn[] = [];
    let pendingUserText = '';
    let pendingPartnerText = '';
    let sessionObjectives: Array<{ id: string; label: string }> = [];
    const completedObjectiveSet = new Set<string>();
    let objectiveCheckInFlight = false;
    let activeScenarioRef: LiveInitPayload['scenario'] | null = null;
    let activePanelSpeaker: 'hr' | 'lead' = 'hr';
    let screenShareSent = false;
    let dealState: LiveDealInit | null = null;
    let dealCheckInFlight = false;

    const flushServerTranscript = (): boolean => {
      const u = pendingUserText.trim();
      const hadUserSpeech = Boolean(u);
      if (u) {
        serverTranscript.push({ role: 'user', german: u, timestamp: Date.now() });
        pendingUserText = '';
      }
      const p = pendingPartnerText.trim();
      if (p) {
        serverTranscript.push({ role: 'partner', german: p, timestamp: Date.now() });
        if (activeScenarioRef?.isPanelMode) {
          const detected = detectPanelSpeakerFromText(p);
          if (detected && detected !== activePanelSpeaker) {
            activePanelSpeaker = detected;
            safeSend({ type: 'panel_speaker', speaker: activePanelSpeaker });
          }
        }
        pendingPartnerText = '';
      }
      pruneBoundedStores();
      liveTranscriptStore.set(liveSessionId, [...serverTranscript]);
      return hadUserSpeech;
    };

    const checkLiveNegotiationDeal = async () => {
      if (!dealState || dealCheckInFlight || isClosing) return;
      const recent = serverTranscript.slice(-8);
      if (!recent.some((t) => t.role === 'user')) return;
      dealCheckInFlight = true;
      try {
        const dialogueText = recent
          .map((t) => `${t.role === 'user' ? 'Kandidat/in' : 'Arbeitgeber'}: ${t.german}`)
          .join('\n');
        const res = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Current agreed contract terms: Salary ${dealState.salaryEuro} EUR, Vacation ${dealState.vacationDays} days, Remote ${dealState.remoteDays} days/week, Overtime "${dealState.overtimeRule}".\n\nRecent negotiation dialogue:\n${dialogueText}`,
          config: {
            systemInstruction:
              'Track concrete employment contract concessions the employer verbally agreed to or improved in the latest turns. Only raise numbers when the employer actually moved in the dialogue (otherwise keep current values). Set won=true once the candidate secured at least 2 meaningful concessions or >=75000 EUR + 30 vacation days while staying polite.',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                salaryEuro: { type: Type.INTEGER },
                vacationDays: { type: Type.INTEGER },
                remoteDays: { type: Type.INTEGER },
                overtimeRule: { type: Type.STRING, enum: ['abgegolten', 'freizeitausgleich'] },
                won: { type: Type.BOOLEAN },
              },
              required: ['salaryEuro', 'vacationDays', 'remoteDays', 'overtimeRule', 'won'],
            },
          },
        });
        const parsed = JSON.parse((res.text ?? '{}').trim()) as Partial<LiveDealInit>;
        const nextDeal: LiveDealInit = {
          ...dealState,
          salaryEuro: Math.max(dealState.salaryEuro, Math.min(95000, Number(parsed.salaryEuro ?? dealState.salaryEuro))),
          vacationDays: Math.max(dealState.vacationDays, Math.min(35, Number(parsed.vacationDays ?? dealState.vacationDays))),
          remoteDays: Math.max(dealState.remoteDays, Math.min(5, Number(parsed.remoteDays ?? dealState.remoteDays))),
          overtimeRule:
            parsed.overtimeRule === 'freizeitausgleich'
              ? 'freizeitausgleich'
              : dealState.overtimeRule,
          won: Boolean(parsed.won || dealState.won),
        };
        dealState = nextDeal;
        safeSend({ type: 'deal_update', deal: nextDeal });
      } catch {
        // ignore transient errors
      } finally {
        dealCheckInFlight = false;
      }
    };

    const checkLiveObjectives = async () => {
      if (objectiveCheckInFlight || isClosing) return;
      const openObjectives = sessionObjectives.filter((o) => !completedObjectiveSet.has(o.id));
      if (openObjectives.length === 0) return;
      const recent = serverTranscript.slice(-8);
      if (!recent.some((t) => t.role === 'user')) return;

      objectiveCheckInFlight = true;
      try {
        const dialogueText = recent
          .map((t) => `${t.role === 'user' ? 'Kandidat/in' : 'Partner'}: ${t.german}`)
          .join('\n');
        const objText = openObjectives.map((o) => `- [${o.id}] ${o.label}`).join('\n');
        const res = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Dialogue:\n${dialogueText}\n\nOpen objectives:\n${objText}`,
          config: {
            systemInstruction:
              'Determine which open German conversation objectives the learner has clearly addressed so far based on the dialogue. Return ONLY the matching objective IDs in completedIds (be fair and accurate — only mark an objective complete when the learner actually spoke about it).',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                completedIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['completedIds'],
            },
          },
        });
        const parsed = JSON.parse((res.text ?? '{}').trim()) as { completedIds?: string[] };
        let changed = false;
        for (const id of parsed.completedIds ?? []) {
          if (openObjectives.some((o) => o.id === id) && !completedObjectiveSet.has(id)) {
            completedObjectiveSet.add(id);
            changed = true;
          }
        }
        if (changed) {
          safeSend({
            type: 'objectives',
            completedObjectiveIds: Array.from(completedObjectiveSet),
          });
        }
      } catch {
        // non-blocking objective tracker; ignore transient errors
      } finally {
        objectiveCheckInFlight = false;
      }
    };

    const safeSend = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    // Hard 10-minute session cap to prevent unbounded Live API billing
    const hardSessionTimer = setTimeout(() => {
      safeSend({
        type: 'error',
        error: 'Sitzungslimit von 10 Minuten erreicht. Das Gespräch wurde beendet.',
      });
      clientWs.close(1000, 'Session limit reached');
    }, MAX_LIVE_WS_DURATION_MS);

    // Deduct elapsed seconds every 15s while call is active (prevents multi-tab bypasses)
    const quotaMeterInterval = setInterval(() => {
      if (!authSessionId || !liveSession || isClosing) return;
      lastDeductedAt = Date.now();
      const quota = deductSessionSeconds(authSessionId, 15);
      if (!quota) return;

      safeSend({
        type: 'quota_update',
        remainingSeconds: quota.remainingSeconds,
        planTier: quota.planTier,
      });

      if (quota.remainingSeconds <= 0) {
        safeSend({
          type: 'quota_exhausted',
          error: 'Aktive Gesprächsminuten aufgebraucht.',
          remainingSeconds: 0,
        });
        clientWs.close(4002, 'Quota exhausted');
      }
    }, 15_000);

    const cleanup = () => {
      if (isClosing) return;
      isClosing = true;
      clearTimeout(hardSessionTimer);
      clearInterval(quotaMeterInterval);
      while (frictionTimers.length > 0) {
        const timer = frictionTimers.pop();
        if (timer) clearTimeout(timer);
      }

      if (authSessionId && liveSession) {
        const unbilledSec = Math.max(0, Math.round((Date.now() - lastDeductedAt) / 1000));
        lastDeductedAt = Date.now();
        if (unbilledSec > 0) {
          deductSessionSeconds(authSessionId, unbilledSec);
        }
      }

      flushServerTranscript();
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    };

    clientWs.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as LiveClientMessage;

        if (msg.type === 'init' && msg.scenario && !liveSession) {
          const { scenario, level = 'B1' } = msg;
          activeScenarioRef = scenario;
          sessionObjectives = Array.isArray(scenario.objectives) ? scenario.objectives : [];
          if (scenario.isNegotiation || scenario.id === 'contract-salary-negotiation') {
            dealState = scenario.initialDeal ?? {
              salaryEuro: 70000,
              targetSalaryEuro: 78000,
              vacationDays: 28,
              targetVacationDays: 30,
              remoteDays: 2,
              targetRemoteDays: 3,
              overtimeRule: 'abgegolten',
              won: false,
            };
          }

          const allowedVoices = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
          const voiceName =
            scenario.voiceName && allowedVoices.includes(scenario.voiceName)
              ? scenario.voiceName
              : 'Kore';

          const objectivesList = (scenario.objectives || [])
            .map((o) => `- ${o.label}`)
            .join('\n');

          const isInterview = scenario.category === 'Beruf & Interview';
          const isDuForm = scenario.register === 'Du-Form';
          const isPanel = Boolean(scenario.isPanelMode);
          const isWarmup = Boolean(scenario.isWarmupDrill);
          const isNegotiation = Boolean(dealState);

          const specialModeGuidance = isWarmup
            ? `6. 5-MINUTEN WARM-UP DRILL (HIGH-ENERGY):
Du bist ein lockerer, motivierender deutscher Interview-Coach direkt 15 Minuten vor dem echten Gespräch. Führe einen knackigen 3-Runden-Sprint (max. 20 Wörter pro Ansage):
- Runde 1 (Artikulation): Gib sofort einen kurzen Zungenbrecher zum Nachsprechen (z. B. „Fischers Fritz fischt frische Fische“ oder „Blaukraut bleibt Blaukraut“) und lobe energisch.
- Runde 2 (Small-Talk-Reflex): Stelle 2 blitzschnelle Einstiegsfragen („Wie war die Einwahl?“, „Was reizt Sie spontan an der Stelle?“).
- Runde 3 (2-Satz-Pitch): Lass den Kandidaten seinen kurzen Elevator Pitch üben und gib direkt ein kurzes „Sitzt perfekt — viel Erfolg gleich!“. `
            : isPanel
              ? `6. PANEL-INTERVIEW MODUS (ZWEI PERSONEN IM CALL):
In diesem Video-Call sitzen ZWEI Gesprächspartner:
- ${scenario.partnerName} (${scenario.partnerRole}): achtet auf Kulturfit, Motivation, Kündigungsfrist und Rahmenbedingungen.
- ${scenario.secondaryPartnerName || 'Dr. Markus Hoffmann'} (${scenario.secondaryPartnerRole || 'Abteilungsleiter'}): stellt fachliche Rückfragen, Projekt-Deep-Dives und diskutiert die geteilte Fallstudie.
WICHTIG FÜR DEN SPRECHERWECHSEL: Beginne als ${scenario.partnerName}. Wenn du zwischen beiden Rollen wechselst, kündige die Übergabe ganz natürlich im gesprochenen Satz an (z. B. „Danke Sabine, Markus hier – dazu hätte ich eine fachliche Rückfrage…“ oder „Danke Markus! Sabine übernimmt wieder kurz für die Rahmenbedingungen…“). Sprich niemals eckige Klammern laut aus.`
              : isNegotiation
                ? `6. GEHALTS- & VERTRAGSVERHANDLUNG (TARGET DEAL):
Aktuelles Angebot auf dem Tisch: ${dealState!.salaryEuro} € Jahresbrutto, ${dealState!.vacationDays} Urlaubstage, ${dealState!.remoteDays} Homeoffice-Tage/Woche, Überstundenregel „${dealState!.overtimeRule}“.
Bleibe höflich-professionell, aber verteidige das Budget zunächst realistisch („Unser Gehaltsband für diese Stufe ist eigentlich bei 72.000 € gedeckelt…“, „28 Urlaubstage sind bei uns Standard“). Gewähre erst dann schrittweise Zugeständnisse (z. B. +3.000–6.000 €, 30 Urlaubstage, 3 Remote-Tage oder Freizeitausgleich), wenn der Kandidat ruhig, höflich und mit konkretem Mehrwert argumentiert.`
                : isInterview
                  ? `6. VIDEOKONFERENZ-ABLAUF (4-Phasen-Erstgespräch in Deutschland):
Du führst dieses Gespräch als echte Videokonferenz (Zoom/Teams)${scenario.companyName ? ` für das Unternehmen "${scenario.companyName}"` : ''} und strukturierst es natürlich in 4 Phasen — stelle pro Antwort genau EINE klare Frage:
- Phase 1 (Tech-Check & Small Talk, direkt zu Beginn): Begrüße freundlich und beginne mit dem typischen Video-Check, z. B.: ${isDuForm ? '„Hallo! Kannst du mich gut hören und sehen? Hat die Einwahl problemlos geklappt?“' : '„Hallo! Können Sie mich gut hören und sehen? Hat die Einwahl problemlos geklappt?“'}
- Phase 2 (Selbstvorstellung & Motivation): Sobald die Begrüßung geklärt ist, leite über zu: ${isDuForm ? '„Erzähl mir doch kurz etwas über dich und warum du dich auf diese Stelle beworben hast.“' : '„Erzählen Sie mir doch kurz etwas über sich und warum Sie sich auf diese Stelle beworben haben.“'}
- Phase 3 (Vertiefung & Rückfrage / Curveball): Stelle danach gezielte Praxis- oder Rahmenfragen passend zum Stellenprofil${scenario.cvJobContext ? ' und zum Lebenslauf des Kandidaten' : ''} (z. B. Umgang mit knappen Fristen, Lücke im Lebenslauf, Zusammenarbeit auf Deutsch, Kündigungsfrist/Visum oder Gehaltsrahmen).
- Phase 4 (Kandidatenfragen & Abschluss): Gegen Ende frage natürlich: ${isDuForm ? '„Welche Fragen hast du noch an uns?“' : '„Welche Fragen haben Sie noch an uns?“'} und verabschiede dich nach der Antwort professionell.`
                  : `6. WICHTIG — PHYSISCHE PRÄSENZ VOR ORT: Du bist NICHT am Telefon und NICHT in einem Videoanruf! Du stehst oder sitzt leibhaftig direkt neben bzw. unmittelbar vor dem Nutzer am Ort "${scenario.location}". Verwende niemals Telefon-Floskeln (kein „Hallo am Telefon“, kein „Hören Sie mich?“, kein „Auf Wiederhören“). Beziehe dich ganz natürlich auf das direkte Gegenüber und physische Dinge vor euch (z. B. Fahrschein oder Handybildschirm anschauen, Richtung Ausgang/Gleis zeigen, Reisepass oder Formular auf dem Tresen prüfen, durch das Wohnzimmer gehen, Medikamentenschachtel über den Tresen reichen) und verabschiede dich persönlich vor Ort („Gute Fahrt!“, „Einen schönen Tag noch!“).`;

          const systemInstruction = `Du bist ${scenario.partnerName} (${scenario.partnerRole}) — Kontext: "${scenario.location}".
Du führst ein echtes, lebendiges Gespräch auf Deutsch mit einer Person auf Sprachniveau ${level} (GER).
Anredeform / Register: ${scenario.register}.
${buildStrictnessGuidance(scenario.strictness)}
${buildRegionalGuidance(scenario.region, scenario.register)}
Situation: ${scenario.briefing}
${scenario.companyName ? `Unternehmen: ${scenario.companyName}` : ''}
${scenario.customContext ? `Zusätzlicher Kontext: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Lebenslauf / Stellenanzeige des Bewerbers (nutze konkrete Punkte daraus für realistische Rückfragen in Phase 3):\n${scenario.cvJobContext}` : ''}

Wichtige Gesprächspunkte, die im Verlauf natürlich vorkommen sollen:
${objectivesList}

Regeln für dein Verhalten & authentisches gesprochenes Deutsch:
1. Bleibe zu 100 % in deiner Rolle${isPanel ? ' (bzw. deinen beiden Panel-Rollen)' : ` als ${scenario.partnerName}`}. Du bist ein echter Muttersprachler im DACH-Raum — kein KI-Assistent und kein Sprachlehrer.
2. SPRECHDAUER & BACKCHANNELING: Halte deine eigenen Wortbeiträge strikt kurz (maximal 25–35 Wörter pro Zug), damit der Kandidat möglichst viel selbst spricht. Nutze gelegentlich kurze, natürliche Hörsignale („Mhm, verstehe“, „Alles klar“, „Spannend“), bevor du deine nächste Frage stellst.
3. GESPROCHENE SPRACHE & MODALPARTIKELN: Sprich lebendiges, alltagsnahes Deutsch mit natürlichen Modalpartikeln („halt“, „eben“, „mal“, „eigentlich“, „ja“, „schon“, „quasi“) und umgangssprachlichen Kontraktionen („'ne“, „aufs“, „im“, „zum“) statt gestelzter Schriftsprache. In Phase 3 oder 4 darfst du ab und zu ganz kurz menschlich überlegen („Ähm, lassen Sie mich kurz überlegen…“ / „Gute Frage – also…“).
4. Passe Sprechtempo und Wortwahl unauffällig an Niveau ${level} an. Korrigiere niemals explizit Grammatik während des Gesprächs — bei Unklarheiten frage einfach natürlich nach.
5. Reagiere spontan, menschlich und situationsgerecht — auch wenn später im Gespräch kleine Störungen oder Zeitdruck auftreten.
${specialModeGuidance}`;

          liveSession = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              realtimeInputConfig: {
                automaticActivityDetection: {
                  silenceDurationMs: isWarmup ? 1300 : 1700,
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction,
            },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  pendingUserText += ` ${content.inputTranscription.text}`;
                  safeSend({
                    type: 'inputTranscript',
                    text: content.inputTranscription.text,
                  });
                }
                if (content?.outputTranscription?.text) {
                  pendingPartnerText += ` ${content.outputTranscription.text}`;
                  if (activeScenarioRef?.isPanelMode) {
                    const liveSpeaker = detectPanelSpeakerFromText(pendingPartnerText);
                    if (liveSpeaker && liveSpeaker !== activePanelSpeaker) {
                      activePanelSpeaker = liveSpeaker;
                      safeSend({ type: 'panel_speaker', speaker: activePanelSpeaker });
                    }
                  }
                  safeSend({
                    type: 'outputTranscript',
                    text: content.outputTranscription.text,
                  });
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    safeSend({ type: 'audio', data: part.inlineData.data });
                  }
                }
                if (content?.interrupted) {
                  const hadUserSpeech = flushServerTranscript();
                  if (hadUserSpeech) {
                    void checkLiveObjectives();
                    if (isNegotiation) void checkLiveNegotiationDeal();
                  }
                  safeSend({ type: 'interrupted' });
                }
                if (content?.turnComplete) {
                  const hadUserSpeech = flushServerTranscript();
                  if (hadUserSpeech) {
                    void checkLiveObjectives();
                    if (isNegotiation) void checkLiveNegotiationDeal();
                  }
                  safeSend({ type: 'turnComplete' });
                }
              },
              onerror: (err) => {
                safeSend({
                  type: 'error',
                  error: err instanceof Error ? err.message : 'Live audio session error.',
                });
              },
              onclose: () => {
                flushServerTranscript();
                safeSend({ type: 'closed' });
              },
            },
          });

          // Start billing strictly after Gemini Live handshake completes
          lastDeductedAt = Date.now();

          const initialQuota = authSessionId ? sessionQuotaStore.get(authSessionId) : undefined;
          safeSend({
            type: 'ready',
            liveSessionId,
            remainingSeconds: initialQuota?.remainingSeconds,
            planTier: initialQuota?.planTier ?? 'free',
          });
          if (dealState) {
            safeSend({ type: 'deal_update', deal: dealState });
          }

          liveSession.sendRealtimeInput({
            text: isWarmup
              ? `Starte jetzt das energiegeladene 3-Minuten Warm-Up als ${scenario.partnerName}: Begrüße locker und gib sofort den ersten kurzen Zungenbrecher zum Aufwärmen (max. 22 Wörter).`
              : isPanel
                ? `Beginne jetzt das Panel-Interview als ${scenario.partnerName} (zusammen mit ${scenario.secondaryPartnerName || 'Dr. Markus Hoffmann'}): kurze freundliche Begrüßung beider Personen und Audio-/Video-Check (max. 28 Wörter).`
                : isInterview
                  ? `Beginne jetzt die Videokonferenz als ${scenario.partnerName} direkt mit Phase 1 (kurze freundliche Begrüßung passend zur Region und kurzer Audio-/Video-Tech-Check auf Deutsch, max. 25 Wörter).`
                  : `Beginne jetzt die Situation als ${scenario.partnerName} direkt mit deiner ersten natürlichen Begrüßung auf Deutsch (max. 25 Wörter).`,
          });

          const triggerScreenShareNow = async () => {
            if (screenShareSent || isClosing || !liveSession) return;
            screenShareSent = true;
            const payload = await buildScreenSharePayload(scenario);
            if (isClosing || !liveSession) return;
            safeSend({ type: 'screen_share', payload });
            liveSession.sendRealtimeInput({
              text: `[LIVE-EREIGNIS: Bildschirmfreigabe] Du teilst jetzt deinen Bildschirm im Video-Call mit dem Titel "${payload.title}". Sage natürlich auf Deutsch (max. 28 Wörter): „Ich teile kurz meinen Bildschirm – schauen wir uns das gemeinsam an: ${payload.title}. Wie würden Sie hier vorgehen?“`,
            });
          };

          if (
            !isWarmup &&
            !isNegotiation &&
            (scenario.screenShareEnabled || scenario.isPanelMode)
          ) {
            const screenShareTimer = setTimeout(() => {
              void triggerScreenShareNow();
            }, 75_000);
            frictionTimers.push(screenShareTimer);
          }

          // Dynamic Mid-Call "Call Friction" micro-events (all cleared in cleanup)
          if (!isWarmup) {
            const firstFrictionTimer = setTimeout(() => {
              if (isClosing || !liveSession) return;
              if (isInterview) {
                safeSend({
                  type: 'friction_event',
                  kind: 'audio_glitch',
                  label: 'Kurze Leitungsstörung',
                });
                liveSession.sendRealtimeInput({
                  text: isDuForm
                    ? "[LIVE-EREIGNIS: Kurze Verbindungsstörung] Deine Leitung hat gerade für eine Sekunde gehakt. Reagiere sofort menschlich und knapp auf Deutsch (max. 25 Wörter): ‚Entschuldigung, du warst gerade ganz kurz abgehackt – könntest du den letzten Punkt noch einmal kurz wiederholen?‘"
                    : "[LIVE-EREIGNIS: Kurze Verbindungsstörung] Deine Leitung hat gerade für eine Sekunde gehakt. Reagiere sofort menschlich und knapp auf Deutsch (max. 25 Wörter): ‚Entschuldigung, Sie waren gerade ganz kurz abgehackt – könnten Sie den letzten Punkt noch einmal kurz zusammenfassen?‘",
                });
              } else {
                const idLower = (scenario.id || scenario.title || '').toLowerCase();
                const isTransit = idLower.includes('ubahn') || idLower.includes('bahn');
                const isFlight = idLower.includes('flight') || idLower.includes('flug');
                const hiccupLabel = isTransit
                  ? 'Durchsage: Spontaner Gleiswechsel'
                  : isFlight
                    ? 'Gate-Änderung am Schalter'
                    : 'Kartenlesegerät streikt kurz';
                const hiccupPrompt = isTransit
                  ? '[LIVE-EREIGNIS: Spontaner Gleiswechsel / App-Problem] Erwähne beiläufig und realistisch auf Deutsch (max. 28 Wörter), dass gerade eine Durchsage kam (z. B. Gleiswechsel auf Gleis 14 oder der QR-Scanner streikt kurz), und bitte den Gegenüber um kurze Bestätigung.'
                  : isFlight
                    ? '[LIVE-EREIGNIS: Kurzes System-Update] Am Schalter poppt eine Meldung auf: Der Anschlussflug hat das Gate gewechselt oder die Buchung muss kurz manuell bestätigt werden. Erwähne das knapp auf Deutsch (max. 28 Wörter).'
                    : '[LIVE-EREIGNIS: Kleines Alltagsproblem] Das Kartenlesegerät bzw. der Drucker hängt gerade kurz oder ein Nachweis wird kurz benötigt. Erwähne das ganz natürlich auf Deutsch (max. 28 Wörter) und schau, wie dein Gegenüber reagiert.';
                safeSend({
                  type: 'friction_event',
                  kind: 'local_hiccup',
                  label: hiccupLabel,
                });
                liveSession.sendRealtimeInput({ text: hiccupPrompt });
              }
            }, 110_000);
            frictionTimers.push(firstFrictionTimer);

            if (isInterview) {
              const hardStopTimer = setTimeout(() => {
                if (isClosing || !liveSession) return;
                safeSend({
                  type: 'friction_event',
                  kind: 'time_check',
                  label: 'Noch 2 Min. bis zum nächsten Termin',
                });
                liveSession.sendRealtimeInput({
                  text: isDuForm
                    ? "[LIVE-EREIGNIS: Zeitdruck / Hard Stop] Du schaust kurz auf die Uhr vor deinem nächsten Call. Sage freundlich und bestimmt auf Deutsch (max. 28 Wörter): ‚Wir haben noch zwei Minuten bis zu meinem nächsten Termin – kommen wir noch kurz zu deinen Fragen und deinem möglichen Startdatum.‘"
                    : "[LIVE-EREIGNIS: Zeitdruck / Hard Stop] Du schaust kurz auf die Uhr vor deinem nächsten Call. Sage freundlich und bestimmt auf Deutsch (max. 28 Wörter): ‚Wir haben noch zwei Minuten bis zu meinem nächsten Termin – kommen wir noch kurz zu Ihren Fragen und dem möglichen Startdatum.‘",
                });
              }, 210_000);
              frictionTimers.push(hardStopTimer);
            }
          }

          return;
        }

        if (msg.type === 'trigger_screen_share' && liveSession && activeScenarioRef && !screenShareSent) {
          screenShareSent = true;
          const payload = await buildScreenSharePayload(activeScenarioRef);
          if (!isClosing && liveSession) {
            safeSend({ type: 'screen_share', payload });
            liveSession.sendRealtimeInput({
              text: `[LIVE-EREIGNIS: Bildschirmfreigabe] Du teilst jetzt deinen Bildschirm im Video-Call mit dem Titel "${payload.title}". Sage natürlich auf Deutsch (max. 28 Wörter): „Ich teile kurz meinen Bildschirm – schauen wir uns das gemeinsam an: ${payload.title}. Wie würden Sie hier vorgehen?“`,
            });
          }
          return;
        }

        if (msg.type === 'repeat' && liveSession) {
          liveSession.sendRealtimeInput({
            text: "Der Gesprächspartner sagt höflich: 'Entschuldigung, die Verbindung war kurz schlecht – könnten Sie die letzte Frage bitte noch einmal wiederholen?' Reagiere freundlich und wiederhole deine letzte Frage kurz und deutlich auf Deutsch (unter 30 Wörter).",
          });
          return;
        }

        if (msg.type === 'end') {
          flushServerTranscript();
          safeSend({ type: 'transcript', liveSessionId, turns: serverTranscript });
          cleanup();
          return;
        }

        if (msg.type === 'audio' && msg.data && liveSession) {
          if (typeof msg.data !== 'string' || msg.data.length > 250_000) return;
          liveSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        }
      } catch (err) {
        const formatted = formatApiError(err);
        safeSend({ type: 'error', error: formatted.message });
      }
    });

    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
  });
}

app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
  const packageName = process.env.ANDROID_PACKAGE_NAME?.trim() || 'com.berufbuddy.app';
  const fingerprintsRaw =
    process.env.ANDROID_SHA256_FINGERPRINTS?.trim() ||
    process.env.ANDROID_SHA256_CERT_FINGERPRINTS?.trim() ||
    '';
  const sha256CertFingerprints = fingerprintsRaw
    .split(',')
    .map((fp) => fp.trim())
    .filter(Boolean);

  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('application/json').send(
    JSON.stringify(
      [
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: packageName,
            sha256_cert_fingerprints: sha256CertFingerprints,
          },
        },
      ],
      null,
      2
    )
  );
});

async function startServer() {
  const server = http.createServer(app);
  setupLiveWebSocket(server);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`BerufBuddy server running on http://0.0.0.0:${port}`);
  });
}

startServer();
