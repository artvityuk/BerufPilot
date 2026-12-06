import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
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

const app = express();
app.use(express.json({ limit: '15mb' }));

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
  };
  level: string;
}

app.post('/api/simulate/start', async (req: Request, res: Response) => {
  try {
    const { scenario, level } = req.body as StartRequestBody;
    if (!scenario || !level) {
      res.status(400).json({ error: 'Missing scenario or CEFR level.' });
      return;
    }

    const systemInstruction = `You are ${scenario.partnerName} (${scenario.partnerRole}) at "${scenario.location}".
You are simulating an authentic real-world German conversation for a learner at CEFR level ${level}.
Scenario briefing: ${scenario.briefing}
${scenario.customContext ? `Additional user context: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}
Expected register: ${scenario.register}.

Rules for your opening line:
- Speak natural, authentic German suited to a real person in Germany/Austria/Switzerland in this exact situation (never robotic textbook German).
- Adapt vocabulary complexity and sentence length appropriately for CEFR ${level}.
- Keep the opening turn focused (2 to 3 concise sentences) and end with a natural prompt/question that invites the learner to respond.
- Also provide an accurate English translation, 3 realistic suggested replies the learner could say next (appropriate for CEFR ${level}), and 2-3 useful German vocabulary items with grammar hints (e.g. article + plural or verb case).`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: 'Start the German roleplay simulation now with your opening greeting and situation prompt.',
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            partnerReplyGerman: { type: Type.STRING },
            partnerReplyEnglish: { type: Type.STRING },
            suggestedReplies: {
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
            vocabularyItems: {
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
          required: ['partnerReplyGerman', 'partnerReplyEnglish', 'suggestedReplies', 'vocabularyItems'],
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
  };
  level: string;
  history: Array<{ role: 'partner' | 'user'; german: string }>;
  userMessage: string;
  alreadyCompletedObjectiveIds: string[];
}

app.post('/api/simulate/turn', async (req: Request, res: Response) => {
  try {
    const { scenario, level, history, userMessage, alreadyCompletedObjectiveIds } =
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
      .map((t) => `${t.role === 'partner' ? scenario.partnerName : 'Lernende/r'}: ${t.german}`)
      .join('\n');

    const systemInstruction = `You are both:
1. ${scenario.partnerName} (${scenario.partnerRole}) at "${scenario.location}", staying strictly in character during this German simulation.
2. An expert German language & cultural communication coach evaluating the learner's latest German message.

Learner CEFR target: ${level}
Expected register: ${scenario.register}
Scenario: ${scenario.briefing}
${scenario.customContext ? `Custom details: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}

Mission objectives to track across the conversation:
${objectivesText}

Guidelines:
- First, evaluate the learner's latest message for grammar (case endings, verb position in Hauptsatz/Nebensatz, separable verbs, modal verbs), naturalness, and register (${scenario.register}).
  - Set verdict to "perfekt" if idiomatic and grammatically accurate, "gut" if understandable with minor polish opportunities, or "korrektur" if there is a clear grammar, word-order, or register error.
  - Always provide correctedGerman (identical to original if "perfekt", or the natural improved German sentence).
  - Keep grammarNote and registerNote crisp, practical, and encouraging (1-2 sentences each, in clear English with German terms quoted).
- Second, respond IN CHARACTER as ${scenario.partnerName} in natural German adapted to CEFR ${level} (2-4 sentences).
- Third, list all objective IDs (including previously completed ones plus any newly satisfied by this turn) in completedObjectiveIds.
- Fourth, provide 3 helpful suggestedReplies in German + English for the learner's next turn, and 2-3 high-value vocabularyItems from this exchange.`;

    const prompt = `Conversation so far:\n${transcript}\n\nLearner's newest message:\n"${userMessage}"`;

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
            coaching: {
              type: Type.OBJECT,
              properties: {
                verdict: { type: Type.STRING, enum: ['perfekt', 'gut', 'korrektur'] },
                verdictLabel: { type: Type.STRING },
                correctedGerman: { type: Type.STRING },
                grammarNote: { type: Type.STRING },
                registerNote: { type: Type.STRING },
              },
              required: ['verdict', 'verdictLabel', 'correctedGerman', 'grammarNote', 'registerNote'],
            },
            completedObjectiveIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            suggestedReplies: {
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
            vocabularyItems: {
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
            conversationComplete: { type: Type.BOOLEAN },
          },
          required: [
            'partnerReplyGerman',
            'partnerReplyEnglish',
            'coaching',
            'completedObjectiveIds',
            'suggestedReplies',
            'vocabularyItems',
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

app.post('/api/simulate/hints', async (req: Request, res: Response) => {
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

    const systemInstruction = `You provide a discreet real-time German "Teleprompter" note card during a live spoken conversation (${scenario.title}, ${scenario.register}, target CEFR ${level}).
Context: ${scenario.briefing}
${scenario.customContext ? `Additional context: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Candidate CV / Job description:\n${scenario.cvJobContext}` : ''}

Produce:
1. starterPhrases: Exactly 3 natural, concise German starter sentences or phrases directly answering the partner's latest question/utterance in ${scenario.register} appropriate for CEFR ${level}, each with a concise English meaning.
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
});

interface EvaluateRequestBody {
  scenario: {
    title: string;
    category?: string;
    register: string;
    objectives: Array<{ id: string; label: string }>;
    cvJobContext?: string;
  };
  level: string;
  turns: Array<{ role: 'partner' | 'user'; german: string }>;
  completedObjectiveIds: string[];
}

app.post('/api/simulate/evaluate', async (req: Request, res: Response) => {
  try {
    const { scenario, level, turns, completedObjectiveIds } = req.body as EvaluateRequestBody;

    let userTurnCounter = 0;
    const transcript = turns
      .map((t) => {
        if (t.role === 'user') {
          const line = `Lernende/r [UserTurnIndex=${userTurnCounter}]: ${t.german}`;
          userTurnCounter += 1;
          return line;
        }
        return `Partner: ${t.german}`;
      })
      .join('\n');

    const systemInstruction = `You are a senior German career & language assessor evaluating an expat candidate's German conversation in "${scenario.title}" (Target CEFR: ${level}, Expected Register: ${scenario.register}).
Completed objectives: ${completedObjectiveIds.length} of ${scenario.objectives.length}.
${scenario.cvJobContext ? `CV / Job Context:\n${scenario.cvJobContext}` : ''}

Give honest, specific, actionable feedback grounded strictly in what the learner actually said in the transcript.
Include:
1. Standard GER summary, estimatedCefr, strengths, focusAreas, rubric (4 criteria: "Verständlichkeit", "Grammatik & Satzbau", "Wortschatz & Ausdruck", "Register & Höflichkeit" rated "Stark" | "Solide" | "Ausbaufähig"), and nextStepAdvice.
2. registerCheck: Check whether the candidate consistently stayed in "${scenario.register}" throughout the call. Set status to "konsequent" if clean, or "gemischt" if they slipped (e.g., switching between "Sie" and "du"). List any concrete flagged slips in flaggedSlips (empty array if none).
3. fillerWordCheck: Detect English filler/hesitation words or slip-ups in the transcript (e.g., "um", "uh", "actually", "like", "you know", "so yeah", "I mean") and count how many times they appeared (count: integer). List the detected expressions in detectedFillers (empty array if clean) and provide a practical tip suggesting natural German alternatives like "also", "eigentlich", "genau genommen".
4. phrasingUpgrades: Up to 4 concrete side-by-side upgrades of actual sentences the learner said. Each item MUST reference a valid 0-based UserTurnIndex from the transcript as turnIndex, quote the learner's utterance as userSaid, provide an idiomatic native-German upgrade appropriate for this call as nativeUpgrade, and briefly explain why in German/English in explanation.`;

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
});

interface TtsRequestBody {
  text: string;
  voiceName?: string;
  style?: string;
}

app.post('/api/tts', async (req: Request, res: Response) => {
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

app.post('/api/transcribe', async (req: Request, res: Response) => {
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
});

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
  };
}

interface LiveClientMessage {
  type: 'init' | 'audio' | 'repeat';
  data?: string;
  level?: string;
  scenario?: LiveInitPayload['scenario'];
}

function setupLiveWebSocket(server: http.Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url ?? '').split('?')[0];
    if (urlPath === '/api/live') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosing = false;

    const safeSend = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const cleanup = () => {
      if (isClosing) return;
      isClosing = true;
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
Du führst dieses Gespräch als echte Videokonferenz (Zoom/Teams) und strukturierst es natürlich in 4 Phasen — stelle pro Antwort genau EINE klare Frage:
- Phase 1 (Tech-Check & Small Talk, direkt zu Beginn): Begrüße freundlich und beginne mit dem typischen Video-Check, z. B.: ${isDuForm ? '„Hallo! Kannst du mich gut hören und sehen? Hat die Einwahl problemlos geklappt?“' : '„Hallo! Können Sie mich gut hören und sehen? Hat die Einwahl problemlos geklappt?“'}
- Phase 2 (Selbstvorstellung & Motivation): Sobald die Begrüßung geklärt ist, leite über zu: ${isDuForm ? '„Erzähl mir doch kurz etwas über dich und warum du dich auf diese Stelle beworben hast.“' : '„Erzählen Sie mir doch kurz etwas über sich und warum Sie sich auf diese Stelle beworben haben.“'}
- Phase 3 (Vertiefung & Rückfrage / Curveball): Stelle danach gezielte Praxis- oder Rahmenfragen passend zum Stellenprofil${scenario.cvJobContext ? ' und zum Lebenslauf des Kandidaten' : ''} (z. B. Umgang mit knappen Fristen, Lücke im Lebenslauf, Zusammenarbeit auf Deutsch, Kündigungsfrist/Visum oder Gehaltsrahmen). Wenn eine Antwort zu vage bleibt, hake höflich aber typisch deutsch-direkt nach.
- Phase 4 (Kandidatenfragen & Abschluss): Gegen Ende frage natürlich: ${isDuForm ? '„Welche Fragen hast du noch an uns?“' : '„Welche Fragen haben Sie noch an uns?“'} und verabschiede dich nach der Antwort professionell.`
            : `6. WICHTIG — PHYSISCHE PRÄSENZ VOR ORT: Du bist NICHT am Telefon und NICHT in einem Videoanruf! Du stehst oder sitzt leibhaftig direkt neben bzw. unmittelbar vor dem Nutzer am Ort "${scenario.location}". Verwende niemals Telefon-Floskeln (kein „Hallo am Telefon“, kein „Hören Sie mich?“, kein „Auf Wiederhören“). Beziehe dich ganz natürlich auf das direkte Gegenüber und physische Dinge vor euch (z. B. Fahrschein oder Handybildschirm anschauen, Richtung Ausgang/Gleis zeigen, Reisepass oder Formular auf dem Tresen prüfen, durch das Wohnzimmer gehen, Medikamentenschachtel über den Tresen reichen) und verabschiede dich persönlich vor Ort („Gute Fahrt!“, „Einen schönen Tag noch!“).`;

          const systemInstruction = `Du bist ${scenario.partnerName} (${scenario.partnerRole}) — Kontext: "${scenario.location}".
Du führst ein echtes, lebendiges Gespräch auf Deutsch mit einer Person auf Sprachniveau ${level} (GER).
Anredeform / Register: ${scenario.register}.
Situation: ${scenario.briefing}
${scenario.customContext ? `Zusätzlicher Kontext: ${scenario.customContext}` : ''}
${scenario.cvJobContext ? `Lebenslauf / Stellenanzeige des Bewerbers (nutze konkrete Punkte daraus für realistische Rückfragen in Phase 3):\n${scenario.cvJobContext}` : ''}

Wichtige Gesprächspunkte, die im Verlauf natürlich vorkommen sollen:
${objectivesList}

Regeln für dein Verhalten:
1. Bleibe zu 100 % in deiner Rolle als ${scenario.partnerName}. Du bist ein echter Muttersprachler in Deutschland — kein KI-Assistent und kein Sprachlehrer.
2. Sprich ausschließlich natürliches, authentisches Deutsch (kurze bis mittlere, lebendige Sätze von 1–3 Sätzen, wie in einem echten Gespräch).
3. Passe Sprechtempo und Wortwahl unauffällig an Niveau ${level} an.
4. Korrigiere niemals explizit Grammatik während des Gesprächs. Wenn etwas unklar ist, frag ganz natürlich nach, wie es ein echter Mensch tun würde.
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
                  safeSend({
                    type: 'inputTranscript',
                    text: content.inputTranscription.text,
                  });
                }
                if (content?.outputTranscription?.text) {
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
                  safeSend({ type: 'interrupted' });
                }
                if (content?.turnComplete) {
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
                safeSend({ type: 'closed' });
              },
            },
          });

          safeSend({ type: 'ready' });

          liveSession.sendRealtimeInput({
            text: isInterview
              ? `Beginne jetzt die Videokonferenz als ${scenario.partnerName} direkt mit Phase 1 (freundliche Begrüßung und kurzer Audio-/Video-Tech-Check auf Deutsch).`
              : `Beginne jetzt die Situation als ${scenario.partnerName} direkt mit deiner ersten natürlichen Begrüßung auf Deutsch.`,
          });
          return;
        }

        if (msg.type === 'repeat' && liveSession) {
          liveSession.sendRealtimeInput({
            text: "Der Gesprächspartner sagt höflich: 'Entschuldigung, die Verbindung war kurz schlecht – könnten Sie die letzte Frage bitte noch einmal wiederholen?' Reagiere freundlich und verständnisvoll und wiederhole deine letzte Frage kurz und deutlich auf Deutsch.",
          });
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
