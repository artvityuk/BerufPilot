import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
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

// Session & JWT auth configuration (reads process.env with ephemeral cryptographic fallback)
const SESSION_SIGNING_KEY =
  process.env.SESSION_SIGNING_KEY?.trim() || crypto.randomBytes(32).toString('hex');
const SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET?.trim() || '';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_ACTIVE_SECONDS = 30 * 60; // 30 minutes active practice quota per session
const MAX_LIVE_WS_DURATION_MS = 10 * 60 * 1000; // Hard 10-minute WebSocket cap

interface SessionQuota {
  remainingSeconds: number;
  expiresAt: number;
}

interface StoredTranscriptTurn {
  role: 'partner' | 'user';
  german: string;
  timestamp: number;
}

const sessionQuotaStore = new Map<string, SessionQuota>();
const liveTranscriptStore = new Map<string, StoredTranscriptTurn[]>();

function pruneBoundedStores() {
  const now = Date.now();
  if (sessionQuotaStore.size > 1000) {
    for (const [k, v] of sessionQuotaStore) {
      if (v.expiresAt < now || sessionQuotaStore.size > 900) {
        sessionQuotaStore.delete(k);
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

function verifyToken(token: string): { sessionId: string; remainingSeconds: number } | null {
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
      if (!existing) {
        pruneBoundedStores();
        const quota: SessionQuota = {
          remainingSeconds: DEFAULT_ACTIVE_SECONDS,
          expiresAt: Date.now() + SESSION_TTL_MS,
        };
        sessionQuotaStore.set(claims.sub, quota);
        return { sessionId: claims.sub, remainingSeconds: quota.remainingSeconds };
      }
      return { sessionId: claims.sub, remainingSeconds: existing.remainingSeconds };
    } catch {
      return null;
    }
  }

  // 2. Signed BerufPilot session token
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
    return { sessionId: payload.sid, remainingSeconds: quota.remainingSeconds };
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
    if (tokens.length >= 2 && tokens[0] === 'berufpilot-auth' && tokens[1]) {
      return tokens[1];
    }
  }
  return null;
}

interface AuthenticatedRequest extends Request {
  authSession?: {
    sessionId: string;
    remainingSeconds: number;
  };
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = extractTokenFromHttpRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication token required.' });
    return;
  }
  const verified = verifyToken(token);
  if (!verified) {
    res.status(401).json({ error: 'Invalid or expired session token.' });
    return;
  }
  if (verified.remainingSeconds <= 0) {
    res.status(402).json({ error: 'Active conversation minutes exhausted for this session.' });
    return;
  }
  req.authSession = verified;
  next();
}

const app = express();
app.set('trust proxy', 1);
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

app.use('/api', apiGeneralLimiter);

app.post('/api/auth/session', (_req: Request, res: Response) => {
  pruneBoundedStores();
  const sessionId = `bp_${crypto.randomBytes(16).toString('hex')}`;
  const expiresAt = Date.now() + SESSION_TTL_MS;
  sessionQuotaStore.set(sessionId, {
    remainingSeconds: DEFAULT_ACTIVE_SECONDS,
    expiresAt,
  });
  const token = createSignedSessionToken(sessionId, expiresAt);
  res.json({
    token,
    expiresAt,
    remainingSeconds: DEFAULT_ACTIVE_SECONDS,
  });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({
    authenticated: true,
    sessionId: req.authSession!.sessionId,
    remainingSeconds: req.authSession!.remainingSeconds,
  });
});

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
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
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

// Ultra-light live turn endpoint: ThinkingLevel.MINIMAL + minimal schema for sub-second response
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
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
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

    const systemInstruction = `You provide an on-demand discreet German "Teleprompter" note card during a live conversation (${scenario.title}, ${scenario.register}, target CEFR ${level}).
Context: ${scenario.briefing}
${scenario.customContext ? `Additional context: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}

Produce:
1. starterPhrases: Exactly 3 natural, concise German starter sentences directly answering the partner's latest question/utterance in ${scenario.register} appropriate for CEFR ${level}, each with a concise English meaning.
2. keyVocabulary: 3 to 4 high-value German terms relevant to this moment and the CV/job context (if provided), with grammar hint (e.g., "der / Pl." or "Verb + Dativ") and English translation.`;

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
          required: ['starterPhrases', 'keyVocabulary'],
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

const handleDebriefEvaluation = async (req: Request, res: Response) => {
  try {
    const { scenario, level, liveSessionId, turns = [], completedObjectiveIds = [] } =
      req.body as EvaluateRequestBody;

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
1. Standard GER summary, estimatedCefr, strengths, focusAreas, rubric (4 criteria: "Verständlichkeit", "Grammatik & Satzbau", "Wortschatz & Ausdruck", "Register & Höflichkeit" rated "Stark" | "Solide" | "Ausbaufähig"), and nextStepAdvice.
2. grammarWordOrderNotes: 2 to 4 concrete grammar & syntax observations specifically analyzing Hauptsatz vs. Nebensatz verb placement, case endings (Dativ/Akkusativ), separable verbs, or preposition usage from the transcript.
3. registerCheck: Check whether the candidate consistently stayed in "${scenario.register}" throughout the call. Set status to "konsequent" if clean, or "gemischt" if they slipped (e.g., switching between "Sie" and "du"). List any concrete flagged slips in flaggedSlips (empty array if none).
4. fillerWordCheck: Detect English filler/hesitation words or slip-ups in the transcript (e.g., "um", "uh", "actually", "like", "you know", "so yeah", "I mean") and count how many times they appeared (count: integer). List detected expressions in detectedFillers (empty array if clean) and provide a practical tip suggesting natural German alternatives like "also", "eigentlich", "genau genommen".
5. phrasingUpgrades: Up to 4 concrete side-by-side upgrades of actual sentences the learner said. Each item MUST reference a valid 0-based UserTurnIndex from the transcript as turnIndex, quote the learner's utterance as userSaid, provide an idiomatic native-German upgrade appropriate for this call as nativeUpgrade, and briefly explain why in German/English in explanation.`;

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
          },
          required: [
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
app.post('/api/simulate/debrief', requireAuth, heavyAiLimiter, handleDebriefEvaluation);
app.post('/api/simulate/evaluate', requireAuth, heavyAiLimiter, handleDebriefEvaluation);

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

interface LiveInitPayload {
  type: 'init';
  level: string;
  scenario: {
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
    companyName?: string;
  };
}

interface LiveClientMessage {
  type: 'init' | 'audio' | 'repeat' | 'end';
  data?: string;
  level?: string;
  scenario?: LiveInitPayload['scenario'];
}

interface AuthenticatedSocketRequest extends http.IncomingMessage {
  authSessionId?: string;
}

function setupLiveWebSocket(server: http.Server) {
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) =>
      protocols.has('berufpilot-auth') ? 'berufpilot-auth' : false,
  });

  server.on('upgrade', (request: AuthenticatedSocketRequest, socket, head) => {
    const urlPath = (request.url ?? '').split('?')[0];
    if (urlPath !== '/api/live') return;

    const token = extractTokenFromHttpRequest(request);
    const verified = token ? verifyToken(token) : null;

    if (!verified || verified.remainingSeconds <= 0) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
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

    // Server-side transcript capture for authoritative post-call debrief
    const serverTranscript: StoredTranscriptTurn[] = [];
    let pendingUserText = '';
    let pendingPartnerText = '';

    const flushServerTranscript = () => {
      const u = pendingUserText.trim();
      if (u) {
        serverTranscript.push({ role: 'user', german: u, timestamp: Date.now() });
        pendingUserText = '';
      }
      const p = pendingPartnerText.trim();
      if (p) {
        serverTranscript.push({ role: 'partner', german: p, timestamp: Date.now() });
        pendingPartnerText = '';
      }
      pruneBoundedStores();
      liveTranscriptStore.set(liveSessionId, [...serverTranscript]);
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

    // Deduct active minutes every 15s while WebSocket is open
    const quotaMeterInterval = setInterval(() => {
      if (!authSessionId) return;
      const quota = sessionQuotaStore.get(authSessionId);
      if (!quota) return;
      quota.remainingSeconds = Math.max(0, quota.remainingSeconds - 15);
      if (quota.remainingSeconds <= 0) {
        safeSend({
          type: 'error',
          error: 'Aktive Gesprächsminuten aufgebraucht.',
        });
        clientWs.close(1008, 'Active minutes exhausted');
      }
    }, 15_000);

    const cleanup = () => {
      if (isClosing) return;
      isClosing = true;
      clearTimeout(hardSessionTimer);
      clearInterval(quotaMeterInterval);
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

          const interviewGuidance = isInterview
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
Situation: ${scenario.briefing}
${scenario.companyName ? `Unternehmen: ${scenario.companyName}` : ''}
${scenario.customContext ? `Zusätzlicher Kontext: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Lebenslauf / Stellenanzeige des Bewerbers (nutze konkrete Punkte daraus für realistische Rückfragen in Phase 3):\n${scenario.cvJobContext}` : ''}

Wichtige Gesprächspunkte, die im Verlauf natürlich vorkommen sollen:
${objectivesList}

Regeln für dein Verhalten & realistisches Pacing:
1. Bleibe zu 100 % in deiner Rolle als ${scenario.partnerName}. Du bist ein echter Muttersprachler in Deutschland — kein KI-Assistent und kein Sprachlehrer.
2. SPRECHDAUER & BACKCHANNELING: Halte deine eigenen Wortbeiträge strikt kurz (maximal 25–35 Wörter pro Zug), damit der Kandidat möglichst viel selbst spricht. Nutze gelegentlich kurze, natürliche Hörsignale („Mhm, verstehe“, „Alles klar“, „Interessant“), bevor du deine nächste Frage stellst.
3. Passe Sprechtempo und Wortwahl unauffällig an Niveau ${level} an.
4. Korrigiere niemals explizit Grammatik während des Gesprächs. Wenn etwas unklar ist, frag ganz natürlich nach.
5. Reagiere spontan, menschlich und situationsgerecht.
${interviewGuidance}`;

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
                  silenceDurationMs: 1700,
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
                  flushServerTranscript();
                  safeSend({ type: 'interrupted' });
                }
                if (content?.turnComplete) {
                  flushServerTranscript();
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

          safeSend({ type: 'ready', liveSessionId });

          liveSession.sendRealtimeInput({
            text: isInterview
              ? `Beginne jetzt die Videokonferenz als ${scenario.partnerName} direkt mit Phase 1 (kurze freundliche Begrüßung und kurzer Audio-/Video-Tech-Check auf Deutsch, max. 25 Wörter).`
              : `Beginne jetzt die Situation als ${scenario.partnerName} direkt mit deiner ersten natürlichen Begrüßung auf Deutsch (max. 25 Wörter).`,
          });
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
    console.log(`BerufPilot server running on http://0.0.0.0:${port}`);
  });
}

startServer();
