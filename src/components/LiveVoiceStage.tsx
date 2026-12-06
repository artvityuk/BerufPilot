import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Captions,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ClipboardCheck,
  Clock,
  FileText,
  Keyboard,
  Loader2,
  Lock,
  MapPin,
  Mic,
  MicOff,
  Monitor,
  PhoneOff,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  TrendingUp,
  User,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  CefrLevel,
  ChatTurn,
  DachRegion,
  NegotiationDealState,
  PanelSpeakerId,
  PaywallReason,
  PlanTier,
  SavedSession,
  Scenario,
  ScreenSharePayload,
  SessionEvaluation,
  ShadowEvaluation,
  TeleprompterHints,
  VocabItem,
} from '../types.ts';
import {
  createInPersonVoiceOutputNode,
  getAmbienceKind,
  playBriefConnectionGlitch,
  playCallDialTone,
  playCallHangupChime,
  startRoomAmbience,
} from '../utils/ambientAudio.ts';
import type { RoomAmbienceHandle } from '../utils/ambientAudio.ts';
import { blobToBase64, playGermanTts, stopActiveAudio } from '../utils/audio.ts';
import {
  authFetch,
  ensureSessionToken,
  getWsAuthProtocols,
  syncAuthQuota,
  updateAuthQuota,
} from '../utils/authClient.ts';
import {
  computeRms,
  decodePcm24Base64ToFloat32,
  encodeFloat32ChunksToWavBlobUrl,
  float32ToResampledInt16Base64,
  resampleFloat32,
} from '../utils/pcmAudio.ts';

interface LiveVoiceStageProps {
  scenario: Scenario;
  level: CefrLevel;
  remainingSeconds: number;
  planTier: PlanTier;
  savedVocab: VocabItem[];
  onSaveVocab: (item: VocabItem) => void;
  onChangeLevel: (level: CefrLevel) => void;
  onSaveSession: (session: SavedSession) => void;
  onQuotaExhausted: (reason: PaywallReason) => void;
  onSwitchToTextMode: () => void;
  onBack: () => void;
}

type SessionState = 'lobby' | 'connecting' | 'live' | 'ended' | 'error';

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function formatRegionLabel(region?: DachRegion): string {
  if (region === 'hamburg') return 'Hamburg · Norddeutsch';
  if (region === 'vienna') return 'Wien · Österreich';
  if (region === 'zurich') return 'Zürich · Schweiz';
  return 'München · Süddeutsch';
}

function buildSeedHints(scenario: Scenario): TeleprompterHints {
  const defaultKeywords =
    scenario.topSkills && scenario.topSkills.length > 0
      ? scenario.topSkills.slice(0, 3)
      : scenario.objectives
          .slice(0, 3)
          .map((o) => o.label.split(' ').slice(0, 2).join(' ').replace(/[.,:?!]+$/, ''));

  return {
    stickyKeywords: defaultKeywords,
    powerVerb:
      scenario.category === 'Beruf & Interview'
        ? 'verantworten (+ Akkusativ)'
        : 'klären (mit + Dativ)',
    starterPhrases: scenario.starterPhrases.slice(0, 3),
    keyVocabulary: [],
  };
}

function formatStrictnessLabel(strictness?: Scenario['strictness']): string {
  if (strictness === 'friendly') return 'Entspannt';
  if (strictness === 'challenging') return 'Anspruchsvoll';
  return 'Standard';
}

export function LiveVoiceStage({
  scenario,
  level,
  remainingSeconds,
  planTier,
  savedVocab,
  onSaveVocab,
  onChangeLevel,
  onSaveSession,
  onQuotaExhausted,
  onSwitchToTextMode,
  onBack,
}: LiveVoiceStageProps) {
  const isInPersonScene =
    scenario.category === 'Alltag & Reisen' || scenario.category === 'Behörden & Alltag';

  const [sessionId] = useState(() => `live-${Date.now()}`);
  const [sessionState, setSessionState] = useState<SessionState>('lobby');
  const [isMuted, setIsMuted] = useState(false);
  const [roomAudioEnabled, setRoomAudioEnabled] = useState(true);
  const [isPartnerSpeaking, setIsPartnerSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [lobbyMicError, setLobbyMicError] = useState<string | null>(null);
  const [callSeconds, setCallSeconds] = useState(0);
  const [liveBalanceSeconds, setLiveBalanceSeconds] = useState(remainingSeconds);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Toggleable captions (OFF by default for listening realism) & discreet notes drawer
  const [showCaptions, setShowCaptions] = useState(false);
  const [liveCaptionText, setLiveCaptionText] = useState('');
  const [showNotesDrawer, setShowNotesDrawer] = useState(false);
  const [showStarterSentences, setShowStarterSentences] = useState(false);
  const [repeatNotice, setRepeatNotice] = useState(false);
  const [frictionNotice, setFrictionNotice] = useState<string | null>(null);
  const [teleprompterHints, setTeleprompterHints] = useState<TeleprompterHints>(() =>
    buildSeedHints(scenario)
  );
  const [isRefreshingHints, setIsRefreshingHints] = useState(false);

  // Live objectives progress, Panel Speaker, Screen-Share, Negotiation Deal Meter & Post-call HR Debrief state
  const [completedObjectiveIds, setCompletedObjectiveIds] = useState<string[]>([]);
  const [showObjectivesPanel, setShowObjectivesPanel] = useState(true);
  const [activePanelSpeaker, setActivePanelSpeaker] = useState<PanelSpeakerId>('hr');
  const [screenSharePayload, setScreenSharePayload] = useState<ScreenSharePayload | null>(null);
  const [isScreenShareVisible, setIsScreenShareVisible] = useState(false);
  const [dealState, setDealState] = useState<NegotiationDealState | null>(
    () => scenario.initialDeal ?? null
  );
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [debriefLocked, setDebriefLocked] = useState(false);
  const [wasQuotaCutoff, setWasQuotaCutoff] = useState(false);
  const [evaluation, setEvaluation] = useState<SessionEvaluation | null>(null);
  const [recordedTurns, setRecordedTurns] = useState<ChatTurn[]>([]);
  const [playingReplayKey, setPlayingReplayKey] = useState<string | null>(null);
  const [loadingTtsKey, setLoadingTtsKey] = useState<string | null>(null);
  const [shadowRecordingIdx, setShadowRecordingIdx] = useState<number | null>(null);
  const [shadowScoringIdx, setShadowScoringIdx] = useState<number | null>(null);
  const [shadowResults, setShadowResults] = useState<Record<number, ShadowEvaluation>>({});
  const [shadowErrors, setShadowErrors] = useState<Record<number, string>>({});

  const wsRef = useRef<WebSocket | null>(null);
  const liveSessionIdRef = useRef<string | null>(null);
  const serverTranscriptRef = useRef<Array<{ role: 'partner' | 'user'; german: string; timestamp?: number }> | null>(null);
  const transcriptResolveRef = useRef<(() => void) | null>(null);
  const lastPartnerUtteranceRef = useRef<string>('');
  const lastHintsUtteranceRef = useRef<string>('');

  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const voiceAnalyserRef = useRef<AnalyserNode | null>(null);
  const voiceOutputNodeRef = useRef<{ input: AudioNode; cleanup: () => void } | null>(null);
  const ambienceRef = useRef<RoomAmbienceHandle | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isMutedRef = useRef<boolean>(false);
  const isPartnerSpeakingRef = useRef<boolean>(false);

  // Per-turn transcript + WAV recording buffers
  const silentTurnsRef = useRef<ChatTurn[]>([]);
  const pendingInputRef = useRef<string>('');
  const pendingOutputRef = useRef<string>('');
  const pendingUserChunksRef = useRef<Float32Array[]>([]);
  const preRollChunksRef = useRef<Float32Array[]>([]);
  const userSpokeInTurnRef = useRef<boolean>(false);
  const createdAudioUrlsRef = useRef<string[]>([]);

  // Replay audio refs, hint cancellation & resilient connection retry state
  const replayAudioElRef = useRef<HTMLAudioElement | null>(null);
  const hintsAbortRef = useRef<AbortController | null>(null);
  const repeatTimerRef = useRef<number | null>(null);
  const frictionTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const hasEndedRef = useRef(false);
  const hasReachedLiveRef = useRef(false);
  const connectionAttemptRef = useRef(0);
  const isUnmountedRef = useRef(false);
  const shadowRecorderRef = useRef<MediaRecorder | null>(null);
  const shadowStreamRef = useRef<MediaStream | null>(null);
  const shadowChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    isPartnerSpeakingRef.current = isPartnerSpeaking;
  }, [isPartnerSpeaking]);

  useEffect(() => {
    ambienceRef.current?.setMuted(!roomAudioEnabled);
  }, [roomAudioEnabled]);

  useEffect(() => {
    setLiveBalanceSeconds(remainingSeconds);
  }, [remainingSeconds]);

  useEffect(() => {
    if (sessionState !== 'live') return;
    const id = window.setInterval(() => {
      setCallSeconds((s) => s + 1);
      setLiveBalanceSeconds((b) => Math.max(0, b - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sessionState]);

  // Pre-call Lobby microphone level monitor (releases cleanly on join/unmount)
  useEffect(() => {
    if (sessionState !== 'lobby') return;
    let cancelled = false;
    let previewStream: MediaStream | null = null;
    let previewCtx: AudioContext | null = null;
    let pollId: number | null = null;

    const startMicCheck = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setLobbyMicError('Ihr Browser unterstützt keine Echtzeit-Mikrofonaufnahme.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        setLobbyMicError(null);
        previewStream = stream;
        const ctx = new AudioContext();
        previewCtx = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);

        const buf = new Float32Array(analyser.fftSize);
        pollId = window.setInterval(() => {
          if (cancelled) return;
          if (isMutedRef.current) {
            setMicLevel(0);
            return;
          }
          analyser.getFloatTimeDomainData(buf);
          const rms = computeRms(buf);
          setMicLevel(Math.min(1, rms * 8));
        }, 70);
      } catch {
        if (!cancelled) {
          setLobbyMicError('Mikrofonzugriff noch nicht erteilt — wird beim Beitreten angefragt.');
        }
      }
    };

    void startMicCheck();

    return () => {
      cancelled = true;
      if (pollId !== null) window.clearInterval(pollId);
      if (previewStream) {
        previewStream.getTracks().forEach((t) => t.stop());
      }
      if (previewCtx) {
        previewCtx.close().catch(() => {});
      }
      setMicLevel(0);
    };
  }, [sessionState]);

  const stopShadowRecorder = useCallback(() => {
    if (shadowRecorderRef.current && shadowRecorderRef.current.state !== 'inactive') {
      try {
        shadowRecorderRef.current.onstop = null;
        shadowRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    shadowRecorderRef.current = null;
    if (shadowStreamRef.current) {
      shadowStreamRef.current.getTracks().forEach((t) => t.stop());
      shadowStreamRef.current = null;
    }
    shadowChunksRef.current = [];
    setShadowRecordingIdx(null);
  }, []);

  const stopReplayPlayback = useCallback(() => {
    stopActiveAudio();
    if (replayAudioElRef.current) {
      replayAudioElRef.current.pause();
      replayAudioElRef.current.src = '';
      replayAudioElRef.current = null;
    }
    setPlayingReplayKey(null);
    setLoadingTtsKey(null);
  }, []);

  const revokeAllAudioUrls = useCallback(() => {
    createdAudioUrlsRef.current.forEach((url) => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    });
    createdAudioUrlsRef.current = [];
  }, []);

  const stopScheduledPlayback = useCallback(() => {
    activeSourcesRef.current.forEach((node) => {
      try {
        node.stop();
      } catch {
        // already ended
      }
    });
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    setIsPartnerSpeaking(false);
  }, []);

  const refreshTeleprompterHints = useCallback(
    async (partnerUtterance: string, force = false) => {
      const cleaned = partnerUtterance.trim();
      if (cleaned.length < 8) return;
      if (!force && lastHintsUtteranceRef.current === cleaned) return;

      hintsAbortRef.current?.abort();
      const controller = new AbortController();
      hintsAbortRef.current = controller;

      setIsRefreshingHints(true);
      try {
        const res = await authFetch('/api/simulate/hint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            scenario: {
              title: scenario.title,
              category: scenario.category,
              partnerName: scenario.partnerName,
              partnerRole: scenario.partnerRole,
              register: scenario.register,
              briefing: scenario.briefing,
              customContext: scenario.customContext,
              cvJobContext: scenario.cvJobContext,
            },
            level,
            lastPartnerUtterance: cleaned,
            recentHistory: silentTurnsRef.current
              .slice(-6)
              .map((t) => ({ role: t.role, german: t.german })),
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as TeleprompterHints;
        if (
          Array.isArray(data.starterPhrases) ||
          Array.isArray(data.stickyKeywords)
        ) {
          lastHintsUtteranceRef.current = cleaned;
          setTeleprompterHints({
            stickyKeywords: Array.isArray(data.stickyKeywords)
              ? data.stickyKeywords.slice(0, 3)
              : undefined,
            powerVerb: typeof data.powerVerb === 'string' ? data.powerVerb : undefined,
            starterPhrases: Array.isArray(data.starterPhrases)
              ? data.starterPhrases.slice(0, 3)
              : [],
            keyVocabulary: Array.isArray(data.keyVocabulary)
              ? data.keyVocabulary.slice(0, 4)
              : [],
          });
        }
      } catch {
        // abort or silent fallback keeps current hints intact
      } finally {
        if (!controller.signal.aborted) {
          setIsRefreshingHints(false);
        }
      }
    },
    [level, scenario]
  );

  const flushSilentTurns = useCallback(() => {
    const userText = pendingInputRef.current.trim();
    if (userText) {
      let audioUrl: string | undefined;
      if (pendingUserChunksRef.current.length > 0) {
        audioUrl = encodeFloat32ChunksToWavBlobUrl(pendingUserChunksRef.current, 16000);
        if (audioUrl) {
          createdAudioUrlsRef.current.push(audioUrl);
        }
      }
      silentTurnsRef.current.push({
        id: `u-${Date.now()}-${Math.random()}`,
        role: 'user',
        german: userText,
        timestamp: Date.now(),
        audioUrl,
      });
      pendingInputRef.current = '';
      pendingUserChunksRef.current = [];
      preRollChunksRef.current = [];
      userSpokeInTurnRef.current = false;
    }

    const partnerText = pendingOutputRef.current.trim();
    if (partnerText) {
      silentTurnsRef.current.push({
        id: `p-${Date.now()}-${Math.random()}`,
        role: 'partner',
        german: partnerText,
        timestamp: Date.now(),
      });
      setLiveCaptionText(partnerText);
      lastPartnerUtteranceRef.current = partnerText;
      pendingOutputRef.current = '';
    }
  }, []);

  const teardownMediaAndSocket = useCallback(() => {
    stopScheduledPlayback();
    hintsAbortRef.current?.abort();

    ambienceRef.current?.stop();
    ambienceRef.current = null;
    voiceAnalyserRef.current?.disconnect();
    voiceAnalyserRef.current = null;
    voiceOutputNodeRef.current?.cleanup();
    voiceOutputNodeRef.current = null;

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (sourceNodeRef.current) {
      sourceNodeRef.current.disconnect();
      sourceNodeRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }
    if (outputAudioCtxRef.current) {
      outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setMicLevel(0);
  }, [stopScheduledPlayback]);

  const playPcmChunk = useCallback((base64Data: string) => {
    const outputCtx = outputAudioCtxRef.current;
    if (!outputCtx) return;

    if (outputCtx.state === 'suspended') {
      outputCtx.resume().catch(() => {});
    }

    const float32 = decodePcm24Base64ToFloat32(base64Data);
    if (float32.length === 0) return;

    const buffer = outputCtx.createBuffer(1, float32.length, 24000);
    buffer.copyToChannel(new Float32Array(float32), 0);

    const now = outputCtx.currentTime;
    const startTime = Math.max(now, nextStartTimeRef.current);

    const source = outputCtx.createBufferSource();
    source.buffer = buffer;
    if (voiceAnalyserRef.current) {
      source.connect(voiceAnalyserRef.current);
    } else {
      source.connect(voiceOutputNodeRef.current?.input ?? outputCtx.destination);
    }
    source.start(startTime);

    nextStartTimeRef.current = startTime + buffer.duration;
    activeSourcesRef.current.add(source);
    setIsPartnerSpeaking(true);

    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0) {
        setIsPartnerSpeaking(false);
      }
    };
  }, []);

  const connectLiveAttempt = useCallback(
    async (attempt: number) => {
      if (isUnmountedRef.current || hasEndedRef.current) return;
      connectionAttemptRef.current = attempt;
      hasReachedLiveRef.current = false;
      setErrorMessage(null);
      setSessionState('connecting');

      const scheduleSilentRetry = () => {
        if (isUnmountedRef.current || hasEndedRef.current || attempt !== 1) return false;
        teardownMediaAndSocket();
        setSessionState('connecting');
        if (retryTimerRef.current) {
          window.clearTimeout(retryTimerRef.current);
        }
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          if (!isUnmountedRef.current && !hasEndedRef.current) {
            void connectLiveAttempt(2);
          }
        }, 450);
        return true;
      };

      try {
        // Wait for quota sync & valid token BEFORE initiating WebSocket handshake
        const quotaSnapshot = await syncAuthQuota();
        const token = await ensureSessionToken();
        if (isUnmountedRef.current || hasEndedRef.current) return;

        if (quotaSnapshot.remainingSeconds <= 0) {
          onQuotaExhausted('quota_exhausted');
          throw new Error(
            'Ihre Gesprächsminuten sind aufgebraucht. Laden Sie Minuten auf, um fortzufahren.'
          );
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Ihr Browser unterstützt keine Echtzeit-Mikrofonaufnahme.');
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (isUnmountedRef.current || hasEndedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        mediaStreamRef.current = stream;

        const inputCtx = new AudioContext({ sampleRate: 16000 });
        const outputCtx = new AudioContext({ sampleRate: 24000 });
        await inputCtx.resume();
        await outputCtx.resume();
        inputAudioCtxRef.current = inputCtx;
        outputAudioCtxRef.current = outputCtx;

        const outputChain = createInPersonVoiceOutputNode(outputCtx, isInPersonScene);
        voiceOutputNodeRef.current = outputChain;

        const analyser = outputCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.5;
        analyser.connect(outputChain.input);
        voiceAnalyserRef.current = analyser;

        const ambienceKind = getAmbienceKind(scenario.id, scenario.category);
        const ambience = startRoomAmbience(outputCtx, ambienceKind);
        ambience.setMuted(!roomAudioEnabled);
        ambienceRef.current = ambience;

        if (!isInPersonScene) {
          playCallDialTone(outputCtx);
        }

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(
          `${proto}//${window.location.host}/api/live`,
          getWsAuthProtocols(token)
        );
        wsRef.current = ws;

        ws.onopen = () => {
          if (wsRef.current !== ws) return;
          ws.send(
            JSON.stringify({
              type: 'init',
              level,
              scenario: {
                id: scenario.id,
                title: scenario.title,
                category: scenario.category,
                location: scenario.location,
                partnerName: scenario.partnerName,
                partnerRole: scenario.partnerRole,
                register: scenario.register,
                voiceName: scenario.voiceName,
                briefing: scenario.briefing,
                objectives: scenario.objectives,
                customContext: scenario.customContext,
                cvJobContext: scenario.cvJobContext,
                strictness: scenario.strictness,
                region: scenario.region,
                companyName: scenario.companyName,
                isPanelMode: scenario.isPanelMode,
                secondaryPartnerName: scenario.secondaryPartnerName,
                secondaryPartnerRole: scenario.secondaryPartnerRole,
                isWarmupDrill: scenario.isWarmupDrill,
                isNegotiation: scenario.isNegotiation,
                screenShareEnabled: scenario.screenShareEnabled,
                initialDeal: scenario.initialDeal,
              },
            })
          );
        };

        ws.onmessage = (event) => {
          if (wsRef.current !== ws) return;
          try {
            const msg = JSON.parse(event.data as string) as {
              type: string;
              data?: string;
              text?: string;
              error?: string;
              kind?: string;
              label?: string;
              speaker?: PanelSpeakerId;
              payload?: ScreenSharePayload;
              deal?: NegotiationDealState;
              liveSessionId?: string;
              remainingSeconds?: number;
              planTier?: PlanTier;
              completedObjectiveIds?: string[];
              turns?: Array<{ role: 'partner' | 'user'; german: string; timestamp?: number }>;
            };

            if (msg.type === 'ready') {
              hasReachedLiveRef.current = true;
              if (msg.liveSessionId) {
                liveSessionIdRef.current = msg.liveSessionId;
              }
              if (typeof msg.remainingSeconds === 'number') {
                setLiveBalanceSeconds(msg.remainingSeconds);
                updateAuthQuota(msg.remainingSeconds, msg.planTier);
              }
              setSessionState('live');
              const source = inputCtx.createMediaStreamSource(stream);
              const processor = inputCtx.createScriptProcessor(4096, 1, 1);
              sourceNodeRef.current = source;
              processorRef.current = processor;

              processor.onaudioprocess = (e) => {
                if (isMutedRef.current) {
                  setMicLevel(0);
                  return;
                }
                const channel = e.inputBuffer.getChannelData(0);
                const rms = computeRms(channel);
                setMicLevel(Math.min(1, rms * 8));

                // Capture resampled 16kHz audio for Replay Moments
                const resampled = resampleFloat32(channel, inputCtx.sampleRate, 16000);
                const copy = new Float32Array(resampled.length);
                copy.set(resampled);

                if (userSpokeInTurnRef.current) {
                  if (pendingUserChunksRef.current.length < 240) {
                    pendingUserChunksRef.current.push(copy);
                  }
                } else {
                  preRollChunksRef.current.push(copy);
                  if (preRollChunksRef.current.length > 6) {
                    preRollChunksRef.current.shift();
                  }
                  const speechDetected =
                    rms >= 0.015 || pendingInputRef.current.trim().length > 0;
                  if (speechDetected && !isPartnerSpeakingRef.current) {
                    userSpokeInTurnRef.current = true;
                    pendingUserChunksRef.current.push(...preRollChunksRef.current);
                    preRollChunksRef.current = [];
                  }
                }

                if (ws.readyState === WebSocket.OPEN) {
                  const encoded = float32ToResampledInt16Base64(
                    channel,
                    inputCtx.sampleRate,
                    16000
                  );
                  ws.send(JSON.stringify({ type: 'audio', data: encoded }));
                }
              };

              source.connect(processor);
              processor.connect(inputCtx.destination);
            } else if (msg.type === 'friction_event') {
              if (msg.kind === 'audio_glitch' && outputAudioCtxRef.current) {
                playBriefConnectionGlitch(outputAudioCtxRef.current);
              }
              if (msg.label) {
                setFrictionNotice(msg.label);
                if (frictionTimerRef.current) {
                  window.clearTimeout(frictionTimerRef.current);
                }
                frictionTimerRef.current = window.setTimeout(() => {
                  setFrictionNotice(null);
                }, 6000);
              }
            } else if (msg.type === 'objectives' && Array.isArray(msg.completedObjectiveIds)) {
              setCompletedObjectiveIds(msg.completedObjectiveIds);
            } else if (msg.type === 'panel_speaker' && (msg.speaker === 'hr' || msg.speaker === 'lead')) {
              setActivePanelSpeaker(msg.speaker);
            } else if (msg.type === 'screen_share' && msg.payload) {
              setScreenSharePayload(msg.payload);
              setIsScreenShareVisible(true);
            } else if (msg.type === 'deal_update' && msg.deal) {
              setDealState(msg.deal);
            } else if (msg.type === 'quota_update' || msg.type === 'quota') {
              if (typeof msg.remainingSeconds === 'number') {
                setLiveBalanceSeconds(msg.remainingSeconds);
                updateAuthQuota(msg.remainingSeconds, msg.planTier);
              }
            } else if (msg.type === 'quota_exhausted') {
              setLiveBalanceSeconds(0);
              updateAuthQuota(0, msg.planTier);
              void handleEndAndEvaluate(true);
            } else if (msg.type === 'audio' && msg.data) {
              playPcmChunk(msg.data);
            } else if (msg.type === 'interrupted') {
              stopScheduledPlayback();
              flushSilentTurns();
            } else if (msg.type === 'inputTranscript' && msg.text) {
              pendingInputRef.current += ` ${msg.text}`;
              if (!userSpokeInTurnRef.current && preRollChunksRef.current.length > 0) {
                userSpokeInTurnRef.current = true;
                pendingUserChunksRef.current.push(...preRollChunksRef.current);
                preRollChunksRef.current = [];
              }
            } else if (msg.type === 'outputTranscript' && msg.text) {
              pendingOutputRef.current += ` ${msg.text}`;
              const liveText = pendingOutputRef.current.trim();
              lastPartnerUtteranceRef.current = liveText;
              setLiveCaptionText(liveText);
            } else if (msg.type === 'turnComplete') {
              flushSilentTurns();
            } else if (msg.type === 'transcript') {
              if (msg.liveSessionId) {
                liveSessionIdRef.current = msg.liveSessionId;
              }
              if (Array.isArray(msg.turns)) {
                serverTranscriptRef.current = msg.turns;
              }
              if (transcriptResolveRef.current) {
                transcriptResolveRef.current();
                transcriptResolveRef.current = null;
              }
            } else if (msg.type === 'error') {
              if (!hasReachedLiveRef.current && scheduleSilentRetry()) return;
              setErrorMessage(msg.error || 'Verbindungsfehler beim Live-Gespräch.');
              setSessionState('error');
              teardownMediaAndSocket();
            } else if (msg.type === 'closed') {
              flushSilentTurns();
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onclose = (closeEvent) => {
          if (wsRef.current !== ws) return;
          if (closeEvent.code === 4002) {
            setLiveBalanceSeconds(0);
            updateAuthQuota(0);
            void handleEndAndEvaluate(true);
            return;
          }
          if (!hasReachedLiveRef.current && !hasEndedRef.current) {
            if (scheduleSilentRetry()) return;
            setErrorMessage('Audio-Verbindung konnte nicht aufgebaut werden.');
            setSessionState('error');
            teardownMediaAndSocket();
          }
        };

        ws.onerror = () => {
          if (wsRef.current !== ws) return;
          if (!hasReachedLiveRef.current && !hasEndedRef.current) {
            if (scheduleSilentRetry()) return;
            setErrorMessage('Audio-Verbindung konnte nicht aufgebaut werden.');
            setSessionState('error');
            teardownMediaAndSocket();
          }
        };
      } catch (err) {
        const isPermissionErr =
          err instanceof DOMException &&
          (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
        const isQuotaErr =
          err instanceof Error && err.message.includes('Gesprächsminuten sind aufgebraucht');

        if (!isPermissionErr && !isQuotaErr && scheduleSilentRetry()) {
          return;
        }

        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Mikrofon konnte nicht aktiviert werden. Bitte prüfen Sie die Berechtigung.'
        );
        setSessionState('error');
        teardownMediaAndSocket();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      flushSilentTurns,
      isInPersonScene,
      level,
      onQuotaExhausted,
      playPcmChunk,
      roomAudioEnabled,
      scenario,
      stopScheduledPlayback,
      teardownMediaAndSocket,
    ]
  );

  const startLiveEncounter = useCallback(() => {
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    stopReplayPlayback();
    stopShadowRecorder();
    teardownMediaAndSocket();
    revokeAllAudioUrls();

    setErrorMessage(null);
    setEvaluation(null);
    setDebriefLocked(false);
    setWasQuotaCutoff(false);
    setCompletedObjectiveIds([]);
    setActivePanelSpeaker('hr');
    setScreenSharePayload(null);
    setIsScreenShareVisible(false);
    setDealState(scenario.initialDeal ?? null);
    setShadowResults({});
    setShadowErrors({});
    setShadowScoringIdx(null);
    setRecordedTurns([]);
    setCallSeconds(0);
    setLiveCaptionText('');
    setRepeatNotice(false);
    setFrictionNotice(null);
    setTeleprompterHints(buildSeedHints(scenario));

    silentTurnsRef.current = [];
    liveSessionIdRef.current = null;
    serverTranscriptRef.current = null;
    transcriptResolveRef.current = null;
    lastPartnerUtteranceRef.current = '';
    lastHintsUtteranceRef.current = '';
    pendingInputRef.current = '';
    pendingOutputRef.current = '';
    pendingUserChunksRef.current = [];
    preRollChunksRef.current = [];
    userSpokeInTurnRef.current = false;
    hasEndedRef.current = false;

    void connectLiveAttempt(1);
  }, [connectLiveAttempt, revokeAllAudioUrls, scenario, stopReplayPlayback, stopShadowRecorder, teardownMediaAndSocket]);

  useEffect(() => {
    isUnmountedRef.current = false;
    stopReplayPlayback();
    stopShadowRecorder();
    teardownMediaAndSocket();
    revokeAllAudioUrls();
    setErrorMessage(null);
    setEvaluation(null);
    setDebriefLocked(false);
    setWasQuotaCutoff(false);
    setCompletedObjectiveIds([]);
    setActivePanelSpeaker('hr');
    setScreenSharePayload(null);
    setIsScreenShareVisible(false);
    setDealState(scenario.initialDeal ?? null);
    setShadowResults({});
    setShadowErrors({});
    setShadowScoringIdx(null);
    setRecordedTurns([]);
    setCallSeconds(0);
    setLiveCaptionText('');
    setRepeatNotice(false);
    setFrictionNotice(null);
    setTeleprompterHints(buildSeedHints(scenario));
    setSessionState('lobby');

    return () => {
      isUnmountedRef.current = true;
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
      }
      if (repeatTimerRef.current) {
        window.clearTimeout(repeatTimerRef.current);
      }
      if (frictionTimerRef.current) {
        window.clearTimeout(frictionTimerRef.current);
      }
      stopReplayPlayback();
      stopShadowRecorder();
      teardownMediaAndSocket();
      revokeAllAudioUrls();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario.id, level]);

  const handleRepeatLastQuestion = () => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'repeat' }));
    setRepeatNotice(true);
    if (repeatTimerRef.current) {
      window.clearTimeout(repeatTimerRef.current);
    }
    repeatTimerRef.current = window.setTimeout(() => {
      setRepeatNotice(false);
    }, 2600);
  };

  const handleToggleNotesDrawer = () => {
    setShowNotesDrawer((prev) => {
      const next = !prev;
      if (next) {
        const latestUtterance =
          lastPartnerUtteranceRef.current || pendingOutputRef.current.trim();
        if (latestUtterance) {
          refreshTeleprompterHints(latestUtterance);
        }
      }
      return next;
    });
  };

  const handleEndAndEvaluate = async (quotaCutoff = false) => {
    if (hasEndedRef.current) return;
    hasEndedRef.current = true;
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (frictionTimerRef.current) {
      window.clearTimeout(frictionTimerRef.current);
      frictionTimerRef.current = null;
    }
    setFrictionNotice(null);
    if (!isInPersonScene) {
      playCallHangupChime();
    }
    if (quotaCutoff) {
      setWasQuotaCutoff(true);
    }
    flushSilentTurns();

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          transcriptResolveRef.current = null;
          resolve();
        }, 350);
        transcriptResolveRef.current = () => {
          window.clearTimeout(timer);
          resolve();
        };
        try {
          ws.send(JSON.stringify({ type: 'end' }));
        } catch {
          window.clearTimeout(timer);
          transcriptResolveRef.current = null;
          resolve();
        }
      });
    }

    teardownMediaAndSocket();
    setShowNotesDrawer(false);
    setSessionState('ended');

    let capturedTurns = [...silentTurnsRef.current];
    if (
      serverTranscriptRef.current &&
      serverTranscriptRef.current.some((t) => t.role === 'user') &&
      capturedTurns.filter((t) => t.role === 'user').length === 0
    ) {
      capturedTurns = serverTranscriptRef.current.map((t, idx) => ({
        id: `srv-${idx}-${t.timestamp ?? Date.now()}`,
        role: t.role,
        german: t.german,
        timestamp: t.timestamp ?? Date.now(),
      }));
    }

    setRecordedTurns(capturedTurns);
    const userTurnCount = capturedTurns.filter((t) => t.role === 'user').length;

    const persistSession = (evalData?: SessionEvaluation) => {
      if (capturedTurns.length === 0) return;
      onSaveSession({
        id: sessionId,
        scenarioId: scenario.id,
        scenarioTitle: scenario.title,
        category: scenario.category,
        level,
        completedObjectives: completedObjectiveIds.length,
        totalObjectives: scenario.objectives.length,
        turnCount: Math.max(1, userTurnCount),
        timestamp: Date.now(),
        turns: capturedTurns.map(({ audioUrl: _omit, ...rest }) => rest),
        evaluation: evalData,
      });
    };

    if (capturedTurns.length === 0 || (userTurnCount === 0 && !liveSessionIdRef.current)) {
      if (quotaCutoff) {
        setDebriefLocked(true);
      }
      return;
    }

    setIsEvaluating(true);
    try {
      const res = await authFetch('/api/simulate/debrief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scenario: {
            title: scenario.title,
            category: scenario.category,
            register: scenario.register,
            objectives: scenario.objectives,
            cvJobContext: scenario.cvJobContext,
          },
          level,
          liveSessionId: liveSessionIdRef.current ?? undefined,
          turns: capturedTurns.map((t) => ({ role: t.role, german: t.german })),
          completedObjectiveIds,
        }),
      });
      if (res.status === 402) {
        persistSession(undefined);
        setDebriefLocked(true);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Auswertung fehlgeschlagen.');
      }

      const evalData = data as SessionEvaluation;
      setEvaluation(evalData);
      persistSession(evalData);
    } catch (err) {
      persistSession(undefined);
      setErrorMessage(err instanceof Error ? err.message : 'Auswertung fehlgeschlagen.');
    } finally {
      setIsEvaluating(false);
    }
  };

  const handleToggleUserReplay = (key: string, audioUrl?: string) => {
    if (!audioUrl) return;
    if (playingReplayKey === key) {
      stopReplayPlayback();
      return;
    }
    stopReplayPlayback();
    const audio = new Audio(audioUrl);
    replayAudioElRef.current = audio;
    setPlayingReplayKey(key);
    audio.onended = () => {
      if (replayAudioElRef.current === audio) {
        replayAudioElRef.current = null;
      }
      setPlayingReplayKey((curr) => (curr === key ? null : curr));
    };
    audio.onerror = () => {
      if (replayAudioElRef.current === audio) {
        replayAudioElRef.current = null;
      }
      setPlayingReplayKey((curr) => (curr === key ? null : curr));
    };
    audio.play().catch(() => {
      setPlayingReplayKey(null);
    });
  };

  const handleToggleNativeTts = async (key: string, text: string) => {
    if (playingReplayKey === key) {
      stopReplayPlayback();
      return;
    }
    stopReplayPlayback();
    setLoadingTtsKey(key);
    try {
      setPlayingReplayKey(key);
      await playGermanTts(text, scenario.voiceName, scenario.voiceStyle, () => {
        setPlayingReplayKey((curr) => (curr === key ? null : curr));
      });
    } catch {
      setPlayingReplayKey(null);
    } finally {
      setLoadingTtsKey(null);
    }
  };

  const handleTriggerOrToggleScreenShare = () => {
    if (screenSharePayload) {
      setIsScreenShareVisible((v) => !v);
      return;
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'trigger_screen_share' }));
    }
  };

  const handleToggleShadowRecord = async (idx: number, targetGerman: string) => {
    if (shadowRecordingIdx === idx) {
      if (shadowRecorderRef.current && shadowRecorderRef.current.state !== 'inactive') {
        shadowRecorderRef.current.stop();
      }
      return;
    }

    stopReplayPlayback();
    stopShadowRecorder();
    setShadowErrors((prev) => {
      const next = { ...prev };
      delete next[idx];
      return next;
    });

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setShadowErrors((prev) => ({
        ...prev,
        [idx]: 'Browser unterstützt keine Mikrofonaufnahme.',
      }));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isUnmountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      shadowStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      shadowChunksRef.current = [];
      shadowRecorderRef.current = recorder;
      setShadowRecordingIdx(idx);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          shadowChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const blobType = recorder.mimeType || 'audio/webm';
        const recordedBlob = new Blob(shadowChunksRef.current, { type: blobType });
        shadowChunksRef.current = [];
        shadowRecorderRef.current = null;
        if (shadowStreamRef.current) {
          shadowStreamRef.current.getTracks().forEach((t) => t.stop());
          shadowStreamRef.current = null;
        }
        setShadowRecordingIdx(null);

        if (recordedBlob.size < 400) {
          setShadowErrors((prev) => ({
            ...prev,
            [idx]: 'Aufnahme war zu kurz — bitte sprechen Sie den Satz laut nach.',
          }));
          return;
        }

        setShadowScoringIdx(idx);
        try {
          const audioBase64 = await blobToBase64(recordedBlob);
          const transRes = await authFetch('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioBase64, mimeType: blobType }),
          });
          if (transRes.status === 402) {
            throw new Error('Für weitere Sprach-Checks Gesprächsminuten freischalten.');
          }
          const transData = (await transRes.json()) as { text?: string; error?: string };
          if (!transRes.ok || !transData.text?.trim()) {
            throw new Error(transData.error || 'Sprache konnte nicht erkannt werden.');
          }

          const scoreRes = await authFetch('/api/simulate/shadow-score', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              targetGerman,
              spokenGerman: transData.text.trim(),
              register: scenario.register,
            }),
          });
          const scoreData = (await scoreRes.json()) as ShadowEvaluation & { error?: string };
          if (!scoreRes.ok) {
            throw new Error(scoreData.error || 'Bewertung fehlgeschlagen.');
          }
          setShadowResults((prev) => ({ ...prev, [idx]: scoreData }));
        } catch (err) {
          setShadowErrors((prev) => ({
            ...prev,
            [idx]: err instanceof Error ? err.message : 'Auswertung fehlgeschlagen.',
          }));
        } finally {
          setShadowScoringIdx((curr) => (curr === idx ? null : curr));
        }
      };

      recorder.start();
    } catch {
      stopShadowRecorder();
      setShadowErrors((prev) => ({
        ...prev,
        [idx]: 'Mikrofonzugriff für Shadow-Check nicht verfügbar.',
      }));
    }
  };

  const activeSpeakerDisplayName =
    scenario.isPanelMode && activePanelSpeaker === 'lead'
      ? scenario.secondaryPartnerName || 'Dr. Markus Hoffmann'
      : scenario.partnerName;

  const recordedUserTurns = recordedTurns.filter((t) => t.role === 'user');

  const statusLabel =
    sessionState === 'lobby'
      ? 'Vorbereitung · Mikrofon- & Audio-Check'
      : sessionState === 'connecting'
        ? 'Verbindung wird hergestellt…'
        : sessionState === 'live'
          ? isPartnerSpeaking
            ? `${activeSpeakerDisplayName} spricht…`
            : isMuted
              ? 'Mikrofon stummgeschaltet'
              : isInPersonScene
                ? `${scenario.partnerName} steht bei Ihnen und hört zu`
                : scenario.isPanelMode
                  ? 'Panel hört zu (HR & Fachleitung)'
                  : `${scenario.partnerName} hört zu`
          : sessionState === 'error'
            ? 'Verbindung unterbrochen'
            : 'Bereit';

  return (
    <div className="mx-auto max-w-[1360px] px-6 py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => {
              stopReplayPlayback();
              teardownMediaAndSocket();
              onBack();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Übersicht</span>
          </button>

          <div>
            <h1 className="font-display text-lg font-semibold text-slate-950 leading-tight">
              {scenario.title}
            </h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span>{scenario.companyName || scenario.location}</span>
              <span aria-hidden="true">·</span>
              <span>{isInPersonScene ? 'Vor Ort (persönlich)' : 'Video-Konferenz'}</span>
              <span aria-hidden="true">·</span>
              <span>{scenario.register}</span>
              {!isInPersonScene && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Stil: {formatStrictnessLabel(scenario.strictness)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatRegionLabel(scenario.region)}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">GER {level}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Sprachniveau"
            className="flex items-center gap-1 rounded-lg bg-slate-100 p-1"
          >
            {(['A2', 'B1', 'B2', 'C1'] as CefrLevel[]).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => onChangeLevel(lvl)}
                className={`rounded-md px-2.5 py-1 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  level === lvl
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              stopReplayPlayback();
              teardownMediaAndSocket();
              onSwitchToTextMode();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Keyboard className="h-3.5 w-3.5" />
            <span>Schreibmodus</span>
          </button>
        </div>
      </div>

      {sessionState !== 'ended' ? (
        <section
          aria-label={isInPersonScene ? 'Vor-Ort-Begegnung' : 'Live-Videokonferenz'}
          className="relative overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 text-white min-h-[640px] flex flex-col justify-between shadow-lg"
        >
          {/* Photorealistic environment backdrop */}
          <img
            src={scenario.imagePath}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            className={`absolute inset-0 h-full w-full object-cover ${
              isInPersonScene ? 'opacity-65' : 'opacity-30 blur-[3px] scale-105'
            }`}
          />
          <div
            aria-hidden="true"
            className={`absolute inset-0 ${
              isInPersonScene
                ? 'bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-slate-950/65'
                : 'bg-gradient-to-b from-slate-950/80 via-slate-950/70 to-slate-950/95'
            }`}
          />

          {/* Top Call Status Bar */}
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-4 px-6 pt-5 text-xs text-slate-200">
            <div className="flex items-center gap-3">
              {isInPersonScene ? (
                <MapPin className="h-4 w-4 text-sky-400 shrink-0" />
              ) : (
                <Video className="h-4 w-4 text-sky-400 shrink-0" />
              )}
              <div className="flex items-center gap-2">
                {sessionState === 'live' && (
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isPartnerSpeaking ? 'bg-emerald-400 animate-pulse' : 'bg-sky-400'
                    }`}
                  />
                )}
                <span className="font-medium text-white">{statusLabel}</span>
              </div>
              {sessionState === 'live' && (
                <div className="flex items-center gap-2">
                  <span className="rounded-md border border-white/15 bg-slate-900/70 px-2 py-0.5 font-mono text-[11px] tabular-nums text-slate-300">
                    {formatTimer(callSeconds)}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                      liveBalanceSeconds <= 45
                        ? 'border-amber-400/50 bg-amber-950/75 text-amber-200'
                        : 'border-white/15 bg-slate-900/70 text-slate-300'
                    }`}
                  >
                    <Clock className="h-3 w-3" />
                    <span>Restzeit {formatTimer(liveBalanceSeconds)}</span>
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {(scenario.callerBadge || scenario.companyName) && !isInPersonScene && (
                <span className="rounded-md border border-white/15 bg-slate-900/75 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                  {scenario.callerBadge || `${scenario.companyName} — Video-Erstgespräch`}
                </span>
              )}

              {repeatNotice && (
                <span className="rounded-md border border-sky-400/40 bg-sky-950/80 px-2.5 py-1 text-[11px] text-sky-200">
                  Wiederholung angefragt…
                </span>
              )}

              {frictionNotice && (
                <div
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-950/90 px-3 py-1 text-[11px] font-medium text-amber-100 shadow-md backdrop-blur-md"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                  <span>{frictionNotice}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => setRoomAudioEnabled((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-slate-950/60 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-900/80 transition-colors cursor-pointer"
              >
                {roomAudioEnabled ? (
                  <Volume2 className="h-3.5 w-3.5 text-sky-400" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                )}
                <span>
                  {roomAudioEnabled
                    ? isInPersonScene
                      ? 'Umgebungston an'
                      : 'Büroton an'
                    : isInPersonScene
                      ? 'Umgebungston aus'
                      : 'Büroton aus'}
                </span>
              </button>
            </div>
          </div>

          {/* Center Speaker Stage + Objectives Checklist + Self-View Tile + Optional Live Captions */}
          <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 py-6 text-center">
            {/* Collapsible Top-Right Call Objectives Checklist ("Gesprächsziele") */}
            {scenario.objectives.length > 0 && !showNotesDrawer && sessionState !== 'lobby' && (
              <div
                aria-label="Gesprächsziele"
                className="mb-5 w-full max-w-xs text-left lg:mb-0 lg:absolute lg:top-3 lg:right-6 z-20"
              >
                <div className="overflow-hidden rounded-xl border border-white/15 bg-slate-900/85 backdrop-blur-md shadow-lg">
                  <button
                    type="button"
                    onClick={() => setShowObjectivesPanel((v) => !v)}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-xs font-medium text-white hover:bg-white/5 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          completedObjectiveIds.length === scenario.objectives.length
                            ? 'bg-emerald-400'
                            : 'bg-sky-400'
                        }`}
                      />
                      <span>Gesprächsziele</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-slate-300">
                      <span>
                        {completedObjectiveIds.length}/{scenario.objectives.length} Ziele erreicht
                      </span>
                      {showObjectivesPanel ? (
                        <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                      )}
                    </span>
                  </button>

                  {showObjectivesPanel && (
                    <ul className="space-y-2 border-t border-white/10 px-3.5 py-2.5">
                      {scenario.objectives.map((obj) => {
                        const done = completedObjectiveIds.includes(obj.id);
                        return (
                          <li
                            key={obj.id}
                            className={`flex items-start gap-2 text-[11px] leading-snug transition-colors ${
                              done ? 'text-emerald-200 font-medium' : 'text-slate-300'
                            }`}
                          >
                            {done ? (
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            ) : (
                              <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                            )}
                            <span>{obj.label}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {/* Negotiation Target Deal Meter ("Verhandlungsstand") */}
            {scenario.isNegotiation && dealState && sessionState !== 'lobby' && (
              <div
                aria-label="Verhandlungsstand"
                className="mb-5 w-full max-w-xs text-left lg:mb-0 lg:absolute lg:top-3 lg:left-6 z-20"
              >
                <div
                  className={`rounded-xl border p-3.5 backdrop-blur-md shadow-lg ${
                    dealState.won
                      ? 'border-emerald-400/50 bg-emerald-950/85'
                      : 'border-white/15 bg-slate-900/85'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
                      <TrendingUp className="h-3.5 w-3.5 text-sky-400" />
                      <span>Deal-Meter (Verhandlung)</span>
                    </span>
                    {dealState.won && (
                      <span className="text-[11px] font-semibold text-emerald-300">
                        Ziel erreicht!
                      </span>
                    )}
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-1.5">
                      <span className="text-slate-400">Brutto/Jahr</span>
                      <p className="mt-0.5 font-mono font-semibold text-white tabular-nums">
                        {dealState.salaryEuro.toLocaleString('de-DE')} €
                      </p>
                      <span className="text-[10px] text-sky-300">
                        Ziel: {dealState.targetSalaryEuro.toLocaleString('de-DE')} €
                      </span>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-1.5">
                      <span className="text-slate-400">Urlaub</span>
                      <p className="mt-0.5 font-mono font-semibold text-white tabular-nums">
                        {dealState.vacationDays} Tage
                      </p>
                      <span className="text-[10px] text-sky-300">
                        Ziel: {dealState.targetVacationDays} Tage
                      </span>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-1.5">
                      <span className="text-slate-400">Homeoffice</span>
                      <p className="mt-0.5 font-mono font-semibold text-white tabular-nums">
                        {dealState.remoteDays} T/W
                      </p>
                      <span className="text-[10px] text-sky-300">
                        Ziel: {dealState.targetRemoteDays} T/W
                      </span>
                    </div>
                    <div className="rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-1.5">
                      <span className="text-slate-400">Überstunden</span>
                      <p className="mt-0.5 font-medium text-white truncate">
                        {dealState.overtimeRule === 'freizeitausgleich'
                          ? 'Freizeitausgleich'
                          : 'Abgegolten'}
                      </p>
                      <span className="text-[10px] text-sky-300">Ziel: Ausgleich</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Main Speaker Stage: Optional Screen-Share Split-View + Single or Dual-Tile Panel Mode */}
            {screenSharePayload && isScreenShareVisible && sessionState === 'live' ? (
              <div className="grid w-full max-w-5xl grid-cols-1 gap-5 lg:grid-cols-12 items-center">
                <div className="lg:col-span-7 rounded-2xl border border-sky-400/35 bg-slate-900/95 p-5 text-left shadow-2xl backdrop-blur-md">
                  <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
                    <div className="flex items-center gap-2">
                      <Monitor className="h-4 w-4 text-sky-400 shrink-0" />
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                          Bildschirmfreigabe ·{' '}
                          {screenSharePayload.mode === 'cv'
                            ? 'Lebenslauf-Walkthrough'
                            : 'Fallstudie'}
                        </p>
                        <h3 className="text-sm font-semibold text-white">
                          {screenSharePayload.title}
                        </h3>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsScreenShareVisible(false)}
                      className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/15 cursor-pointer shrink-0"
                    >
                      Freigabe schließen
                    </button>
                  </div>

                  <p className="mt-3 text-xs font-medium text-slate-300">
                    {screenSharePayload.subtitle}
                  </p>
                  <div className="mt-2.5 rounded-xl border border-white/10 bg-slate-950/80 p-3.5 text-xs leading-relaxed text-slate-100">
                    {screenSharePayload.body}
                  </div>
                  {screenSharePayload.bullets.length > 0 && (
                    <ul className="mt-3 space-y-1.5 text-xs text-slate-200">
                      {screenSharePayload.bullets.map((bullet, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-sky-400 shrink-0" />
                          <span>{bullet}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="lg:col-span-5 flex flex-col items-center gap-3">
                  {scenario.isPanelMode ? (
                    <div className="grid grid-cols-2 gap-3 w-full">
                      {[
                        {
                          id: 'hr' as const,
                          name: scenario.partnerName,
                          role: scenario.partnerRole,
                          src: scenario.portraitPath,
                        },
                        {
                          id: 'lead' as const,
                          name: scenario.secondaryPartnerName || 'Dr. Markus Hoffmann',
                          role: scenario.secondaryPartnerRole || 'Abteilungsleiter',
                          src:
                            scenario.secondaryPortraitPath ||
                            '/src/assets/images/portrait_hoffmann_1796501470257.jpg',
                        },
                      ].map((person) => {
                        const isSpeakingNow = isPartnerSpeaking && activePanelSpeaker === person.id;
                        return (
                          <div
                            key={person.id}
                            className={`relative overflow-hidden rounded-xl border p-2 bg-slate-900/80 transition-all ${
                              isSpeakingNow
                                ? 'border-emerald-400 ring-2 ring-emerald-400/60'
                                : activePanelSpeaker === person.id
                                  ? 'border-sky-400/50'
                                  : 'border-white/15 opacity-85'
                            }`}
                          >
                            <img
                              src={person.src}
                              alt={`${person.name}, ${person.role}`}
                              referrerPolicy="no-referrer"
                              className="h-36 w-full rounded-lg object-cover object-top"
                            />
                            <p className="mt-2 text-xs font-semibold text-white truncate">
                              {person.name}
                            </p>
                            <p className="text-[10px] text-slate-300 truncate">{person.role}</p>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="relative">
                      <div
                        aria-hidden="true"
                        className={`absolute -inset-2 rounded-2xl transition-all duration-300 ${
                          isPartnerSpeaking
                            ? 'bg-emerald-400/20 ring-2 ring-emerald-400/80'
                            : 'bg-white/5 ring-1 ring-white/15'
                        }`}
                      />
                      <img
                        src={scenario.portraitPath}
                        alt={`${scenario.partnerName}, ${scenario.partnerRole}`}
                        referrerPolicy="no-referrer"
                        className="relative h-48 w-48 rounded-2xl object-cover object-top shadow-2xl"
                      />
                    </div>
                  )}
                </div>
              </div>
            ) : scenario.isPanelMode ? (
              <>
                <div className="flex flex-wrap items-center justify-center gap-6">
                  {[
                    {
                      id: 'hr' as const,
                      name: scenario.partnerName,
                      role: scenario.partnerRole,
                      src: scenario.portraitPath,
                    },
                    {
                      id: 'lead' as const,
                      name: scenario.secondaryPartnerName || 'Dr. Markus Hoffmann',
                      role: scenario.secondaryPartnerRole || 'Abteilungsleiter',
                      src:
                        scenario.secondaryPortraitPath ||
                        '/src/assets/images/portrait_hoffmann_1796501470257.jpg',
                    },
                  ].map((person) => {
                    const isActiveTile = activePanelSpeaker === person.id;
                    const isSpeakingTile = isPartnerSpeaking && isActiveTile;
                    return (
                      <div key={person.id} className="flex flex-col items-center">
                        <div className="relative">
                          <div
                            aria-hidden="true"
                            className={`absolute -inset-2 rounded-3xl transition-all duration-300 ${
                              isSpeakingTile
                                ? 'bg-emerald-400/20 ring-2 ring-emerald-400/80 shadow-[0_0_36px_rgba(52,211,153,0.35)]'
                                : isActiveTile
                                  ? 'bg-sky-400/10 ring-1 ring-sky-400/50'
                                  : 'bg-white/5 ring-1 ring-white/15 opacity-85'
                            }`}
                          />
                          <img
                            src={person.src}
                            alt={`${person.name}, ${person.role}`}
                            referrerPolicy="no-referrer"
                            className="relative h-48 w-48 sm:h-56 sm:w-56 rounded-2xl object-cover object-top shadow-2xl"
                          />
                          {sessionState === 'live' && (
                            <div
                              className={`absolute bottom-2.5 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium backdrop-blur-md ${
                                isSpeakingTile
                                  ? 'bg-emerald-950/90 text-emerald-200 border border-emerald-400/40'
                                  : 'bg-slate-950/75 text-slate-300 border border-white/15'
                              }`}
                            >
                              <span>{isSpeakingTile ? 'Spricht…' : 'Hört zu'}</span>
                            </div>
                          )}
                        </div>
                        <p className="mt-3 text-sm font-semibold text-white">{person.name}</p>
                        <p className="text-xs text-slate-300">{person.role}</p>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-4">
                  <h2 className="inline-flex items-center gap-2 font-display text-xl font-semibold text-white">
                    <Users className="h-4 w-4 text-sky-400" />
                    <span>
                      {sessionState === 'lobby'
                        ? `Bereit für das Panel-Interview mit ${scenario.partnerName} & ${
                            scenario.secondaryPartnerName || 'Dr. Markus Hoffmann'
                          }?`
                        : 'Panel-Gespräch (HR & Fachleitung)'}
                    </span>
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-300">
                    {scenario.companyName || scenario.location}
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="relative">
                  <div
                    aria-hidden="true"
                    className={`absolute -inset-2.5 rounded-3xl transition-all duration-300 ${
                      isPartnerSpeaking
                        ? 'bg-emerald-400/20 ring-2 ring-emerald-400/80 shadow-[0_0_42px_rgba(52,211,153,0.35)]'
                        : 'bg-white/5 ring-1 ring-white/15'
                    }`}
                  />
                  <img
                    src={scenario.portraitPath}
                    alt={`${scenario.partnerName}, ${scenario.partnerRole}`}
                    referrerPolicy="no-referrer"
                    className={`relative object-cover object-top shadow-2xl ${
                      isInPersonScene
                        ? 'h-64 w-64 sm:h-72 sm:w-72 rounded-3xl'
                        : 'h-60 w-60 sm:h-72 sm:w-72 rounded-2xl'
                    }`}
                  />

                  {sessionState === 'live' && (
                    <div
                      className={`absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-medium backdrop-blur-md transition-colors ${
                        isPartnerSpeaking
                          ? 'bg-emerald-950/85 text-emerald-200 border border-emerald-400/40'
                          : 'bg-slate-950/75 text-slate-300 border border-white/15'
                      }`}
                    >
                      <span className="flex items-end gap-0.5 h-3">
                        {[0.45, 0.9, 0.65].map((w, i) => (
                          <span
                            key={i}
                            style={{
                              height: isPartnerSpeaking ? `${Math.round(w * 12)}px` : '3px',
                            }}
                            className={`w-0.5 rounded-full transition-all duration-150 ${
                              isPartnerSpeaking ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
                            }`}
                          />
                        ))}
                      </span>
                      <span>{isPartnerSpeaking ? 'Spricht…' : 'Hört zu'}</span>
                    </div>
                  )}
                </div>

                <div className="mt-5">
                  <h2 className="font-display text-2xl font-semibold text-white">
                    {sessionState === 'lobby'
                      ? isInPersonScene
                        ? `Bereit für die Situation mit ${scenario.partnerName}?`
                        : `Bereit für das Gespräch mit ${scenario.partnerName}?`
                      : scenario.partnerName}
                  </h2>
                  <p className="mt-0.5 text-sm text-slate-300">
                    {scenario.partnerRole} · {scenario.companyName || scenario.location}
                  </p>
                </div>
              </>
            )}

            {sessionState === 'lobby' && (
              <div className="mt-6 w-full max-w-md rounded-2xl border border-white/15 bg-slate-900/85 p-5 text-left backdrop-blur-md shadow-xl">
                <p className="text-xs leading-relaxed text-slate-300">{scenario.briefing}</p>

                <div className="mt-4 rounded-xl border border-white/10 bg-slate-950/70 px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-white">Mikrofon-Check</span>
                    <span className="text-[11px] text-slate-400">
                      {isMuted
                        ? 'Stummgeschaltet'
                        : micLevel > 0.08
                          ? 'Pegel optimal'
                          : 'Bitte kurz sprechen…'}
                    </span>
                  </div>
                  <div className="mt-2 flex h-3 items-end gap-1">
                    {[0.25, 0.45, 0.7, 0.95, 1, 0.85, 0.65, 0.45, 0.25].map((weight, i) => {
                      const barHeight = isMuted
                        ? 3
                        : Math.max(3, Math.round(micLevel * 12 * weight + 3));
                      return (
                        <span
                          key={i}
                          style={{ height: `${barHeight}px` }}
                          className={`flex-1 rounded-full transition-all duration-75 ${
                            isMuted
                              ? 'bg-slate-600'
                              : micLevel > 0.08
                                ? 'bg-emerald-400'
                                : 'bg-sky-500/60'
                          }`}
                        />
                      );
                    })}
                  </div>
                  {lobbyMicError && (
                    <p className="mt-2 text-[11px] text-amber-300">{lobbyMicError}</p>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    className={`inline-flex h-10 items-center gap-2 rounded-lg border px-3.5 text-xs font-medium transition-colors cursor-pointer ${
                      isMuted
                        ? 'border-amber-400/50 bg-amber-500/20 text-amber-100'
                        : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    {isMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                    <span>{isMuted ? 'Mikrofon aus' : 'Mikrofon an'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={startLiveEncounter}
                    className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-sky-600 px-5 text-xs sm:text-sm font-medium text-white hover:bg-sky-500 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Video className="h-4 w-4" />
                    <span>Jetzt beitreten</span>
                  </button>
                </div>
              </div>
            )}

            {sessionState === 'connecting' && (
              <div className="mt-4 flex items-center gap-2 text-sm text-slate-200">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>Audio wird verbunden…</span>
              </div>
            )}

            {sessionState === 'error' && errorMessage && (
              <div className="mt-4 max-w-md rounded-xl border border-rose-400/30 bg-rose-950/75 px-4 py-3 text-xs text-rose-100">
                <p>{errorMessage}</p>
                <button
                  type="button"
                  onClick={startLiveEncounter}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-xs font-medium text-slate-950 hover:bg-slate-100 cursor-pointer"
                >
                  <Mic className="h-3.5 w-3.5" />
                  <span>Erneut verbinden</span>
                </button>
              </div>
            )}

            {/* Toggleable German Closed Captions */}
            {showCaptions && sessionState === 'live' && (
              <div
                aria-live="polite"
                className="mt-5 max-w-2xl rounded-xl border border-white/15 bg-slate-950/85 px-4 py-2.5 text-sm leading-relaxed text-slate-100 backdrop-blur-md"
              >
                {liveCaptionText ? (
                  <span>
                    <strong className="font-medium text-sky-300">
                      {activeSpeakerDisplayName}:{' '}
                    </strong>
                    {liveCaptionText}
                  </span>
                ) : (
                  <span className="text-xs text-slate-400">
                    Deutsche Untertitel aktiv — Text erscheint beim Sprechen…
                  </span>
                )}
              </div>
            )}

            {/* Corner Self-View / Mic Meter Tile */}
            {sessionState === 'live' && (
              <div
                aria-label="Selbstansicht und Mikrofonpegel"
                className="mt-5 sm:mt-0 sm:absolute sm:bottom-5 sm:right-6 flex items-center gap-3 rounded-xl border border-white/15 bg-slate-900/90 px-3.5 py-2.5 text-left shadow-lg backdrop-blur-md"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-800 text-slate-300 shrink-0">
                  {isMuted ? (
                    <MicOff className="h-4 w-4 text-amber-400" />
                  ) : (
                    <User className="h-4 w-4 text-sky-300" />
                  )}
                </div>

                <div className="min-w-[132px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-white">Sie</span>
                    <span className="text-[10px] text-slate-400">
                      {isMuted
                        ? 'Stumm'
                        : micLevel > 0.08
                          ? 'Überträgt klar'
                          : 'Bereit'}
                    </span>
                  </div>
                  <div className="mt-1.5 flex h-3 items-end gap-1">
                    {[0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.25].map((weight, i) => {
                      const barHeight = isMuted
                        ? 3
                        : Math.max(3, Math.round(micLevel * 12 * weight + 3));
                      return (
                        <span
                          key={i}
                          style={{ height: `${barHeight}px` }}
                          className={`flex-1 rounded-full transition-all duration-75 ${
                            isMuted
                              ? 'bg-slate-600'
                              : micLevel > 0.08
                                ? 'bg-emerald-400'
                                : 'bg-sky-500/60'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Discreet Slide-Over Teleprompter Drawer ("Notizen / Hilfe") */}
          {showNotesDrawer && (
            <aside
              aria-label="Notizen und Hilfe"
              className="absolute inset-y-0 right-0 z-30 flex w-full max-w-sm flex-col border-l border-white/15 bg-slate-950/95 text-left text-slate-100 shadow-2xl backdrop-blur-md"
            >
              <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
                <div>
                  <div className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-sky-400" />
                    <h3 className="font-display text-sm font-semibold text-white">
                      Notizen / Hilfe
                    </h3>
                    {isRefreshingHints && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Diskrete Stichpunkte passend zur letzten Frage
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNotesDrawer(false)}
                  aria-label="Notizen schließen"
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
                {/* Sticky-Note Cheat Sheet: 3 Concise Keywords + 1 Power Verb */}
                <div className="rounded-xl border border-amber-400/30 bg-amber-950/35 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                      Spickzettel: 3 Stichworte
                    </span>
                    {(lastPartnerUtteranceRef.current || pendingOutputRef.current.trim()) && (
                      <button
                        type="button"
                        disabled={isRefreshingHints}
                        onClick={() =>
                          refreshTeleprompterHints(
                            lastPartnerUtteranceRef.current || pendingOutputRef.current.trim(),
                            true
                          )
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-200 hover:text-white disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Aktualisieren</span>
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {(teleprompterHints.stickyKeywords && teleprompterHints.stickyKeywords.length > 0
                      ? teleprompterHints.stickyKeywords
                      : scenario.topSkills?.slice(0, 3) ?? []
                    ).map((kw, idx) => (
                      <span
                        key={idx}
                        className="rounded-md border border-amber-300/35 bg-amber-400/15 px-2.5 py-1 text-xs font-semibold text-amber-100"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>

                  {teleprompterHints.powerVerb && (
                    <div className="border-t border-amber-400/20 pt-2.5 flex items-baseline justify-between gap-2">
                      <span className="text-[10px] font-medium uppercase tracking-wider text-amber-200/80">
                        Power-Verb
                      </span>
                      <span className="font-mono text-xs font-semibold text-white">
                        {teleprompterHints.powerVerb}
                      </span>
                    </div>
                  )}
                </div>

                {scenario.topSkills && scenario.topSkills.length > 0 && (
                  <div>
                    <span className="text-[11px] font-medium uppercase tracking-wider text-slate-300">
                      Kernkompetenzen aus der Anzeige
                    </span>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {scenario.topSkills.map((skill, idx) => (
                        <span
                          key={idx}
                          className="rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-100"
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {teleprompterHints.keyVocabulary.length > 0 && (
                  <div className="border-t border-white/10 pt-4">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-emerald-300">
                      Schlüsselbegriffe für Ihre Antwort
                    </span>
                    <div className="mt-2.5 space-y-2">
                      {teleprompterHints.keyVocabulary.map((vocab, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-white/10 bg-white/5 px-3 py-2"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-xs font-semibold text-white">
                              {vocab.german}
                            </span>
                            <span className="text-[10px] text-slate-400">{vocab.hint}</span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-300">{vocab.english}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowStarterSentences((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 py-1 text-left text-[11px] font-medium uppercase tracking-wider text-sky-300 hover:text-sky-200 cursor-pointer"
                  >
                    <span>Satzanfänge als Notfallhilfe</span>
                    {showStarterSentences ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showStarterSentences && (
                    <div className="mt-2.5 space-y-2.5">
                      {teleprompterHints.starterPhrases.map((phrase, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-white/10 bg-white/5 p-3"
                        >
                          <p className="text-xs font-medium leading-relaxed text-white">
                            „{phrase.german}“
                          </p>
                          <p className="mt-1 text-[11px] text-slate-400">{phrase.english}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {scenario.cvJobContext && (
                  <div className="border-t border-white/10 pt-4">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                      Ihre hinterlegten Stichpunkte
                    </span>
                    <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
                      {scenario.cvJobContext}
                    </p>
                  </div>
                )}
              </div>
            </aside>
          )}

          {/* Standard Teleconference Bottom Call Controls Bar */}
          <div className="relative z-20 border-t border-white/10 bg-slate-950/85 px-4 py-4 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {sessionState === 'lobby' ? (
                <span className="text-xs text-slate-400">
                  Prüfen Sie oben Ihr Mikrofon und klicken Sie auf „Jetzt beitreten“, sobald Sie bereit sind.
                </span>
              ) : sessionState === 'error' ? (
                <button
                  type="button"
                  onClick={startLiveEncounter}
                  className="inline-flex h-11 items-center gap-2 rounded-lg bg-sky-600 px-6 text-sm font-medium text-white hover:bg-sky-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Mic className="h-4 w-4" />
                  <span>Erneut verbinden</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    className={`inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isMuted
                        ? 'border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                        : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    {isMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    <span>{isMuted ? 'Mikrofon aus' : 'Mikrofon an'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRepeatLastQuestion}
                    disabled={sessionState !== 'live'}
                    title="Entschuldigung, die Verbindung war kurz schlecht…"
                    className="inline-flex h-11 items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 text-xs sm:text-sm font-medium text-white hover:bg-white/20 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="h-4 w-4" />
                    <span>Frage wiederholen</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowCaptions((c) => !c)}
                    className={`inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      showCaptions
                        ? 'border-sky-400/50 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30'
                        : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    <Captions className="h-4 w-4" />
                    <span>{showCaptions ? 'Untertitel: An' : 'Untertitel: Aus'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleNotesDrawer}
                    className={`inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      showNotesDrawer
                        ? 'border-sky-400/50 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30'
                        : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    <FileText className="h-4 w-4" />
                    <span>Notizen / Hilfe</span>
                  </button>

                  {!isInPersonScene && !scenario.isWarmupDrill && !scenario.isNegotiation && (
                    <button
                      type="button"
                      onClick={handleTriggerOrToggleScreenShare}
                      disabled={sessionState !== 'live'}
                      className={`inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer ${
                        isScreenShareVisible
                          ? 'border-sky-400/50 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30'
                          : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                      }`}
                    >
                      <Monitor className="h-4 w-4" />
                      <span>
                        {screenSharePayload
                          ? isScreenShareVisible
                            ? 'Freigabe ausblenden'
                            : 'Freigabe zeigen'
                          : 'Fallstudie teilen'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={startLiveEncounter}
                    className="inline-flex h-11 items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 text-xs sm:text-sm font-medium text-white hover:bg-white/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="h-4 w-4" />
                    <span>Neu starten</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleEndAndEvaluate(false)}
                    className="inline-flex h-11 items-center gap-2 rounded-lg bg-rose-600 px-5 text-xs sm:text-sm font-medium text-white hover:bg-rose-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <PhoneOff className="h-4 w-4" />
                    <span>Gespräch beenden</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      ) : (
        /* Post-Call "HR Debrief" Scorecard */
        <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
            <div>
              <p className="text-xs font-medium text-sky-700">
                Gespräch beendet · Dauer {formatTimer(callSeconds)}
              </p>
              <h2 className="mt-1 font-display text-2xl font-semibold text-slate-950">
                HR-Debrief &amp; Auswertung: {scenario.title}
              </h2>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={startLiveEncounter}
                className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-xs font-medium text-white hover:bg-sky-800 cursor-pointer"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>Neues Gespräch starten</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  stopReplayPlayback();
                  onBack();
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Zur Übersicht
              </button>
            </div>
          </div>

          {isEvaluating ? (
            <div className="flex items-center gap-3 py-12 text-sm text-slate-600">
              <Loader2 className="h-5 w-5 animate-spin text-sky-700" />
              <span>Ihr gesprochenes Deutsch, Register und Formulierungen werden ausgewertet…</span>
            </div>
          ) : evaluation ? (
            <div className="mt-6 space-y-8">
              {wasQuotaCutoff && planTier === 'free' && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5 text-xs text-amber-950">
                  <div>
                    <p className="font-semibold">
                      Ihre 4 kostenlosen Testminuten wurden genutzt — hier ist Ihre HR-Auswertung
                    </p>
                    <p className="mt-0.5 text-amber-900">
                      Ihr Register-Check und Ihre ersten Formulierungs-Upgrades stehen sofort bereit. Schalten Sie alle Satzbau-Checks &amp; +60–150 Gesprächsminuten frei.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onQuotaExhausted('debrief_locked')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>Minuten &amp; Vollanalyse freischalten</span>
                  </button>
                </div>
              )}

              {/* HR Hiring Committee Verdict Card (Replaces School Grades for DACH Realism) */}
              {evaluation.hiringVerdict && (
                <div
                  className={`rounded-xl border p-5 ${
                    evaluation.hiringVerdict.status === 'Einladung zur 2. Runde'
                      ? 'border-emerald-200 bg-emerald-50/60'
                      : evaluation.hiringVerdict.status.startsWith('Wackelkandidat')
                        ? 'border-amber-200 bg-amber-50/60'
                        : 'border-rose-200 bg-rose-50/60'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Interne HR-Notiz &amp; Komitee-Urteil
                      </span>
                      <h3 className="mt-1 font-display text-lg font-semibold text-slate-950">
                        {evaluation.hiringVerdict.status}
                      </h3>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                        evaluation.hiringVerdict.status === 'Einladung zur 2. Runde'
                          ? 'bg-emerald-100 text-emerald-900'
                          : evaluation.hiringVerdict.status.startsWith('Wackelkandidat')
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-rose-100 text-rose-900'
                      }`}
                    >
                      {evaluation.hiringVerdict.status === 'Einladung zur 2. Runde' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      )}
                      <span>{evaluation.hiringVerdict.status}</span>
                    </span>
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-slate-800">
                    {evaluation.hiringVerdict.recruiterNote}
                  </p>
                  <p className="mt-2 border-t border-slate-200/70 pt-2.5 text-xs leading-relaxed text-slate-600">
                    <strong className="font-medium text-slate-800">DACH-Kultur-Check: </strong>
                    {evaluation.hiringVerdict.dachCulturalFeedback}
                  </p>
                </div>
              )}

              {/* Top Diagnostic Row: Register Check + Filler Words */}
              {(evaluation.registerCheck || evaluation.fillerWordCheck) && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {evaluation.registerCheck && (
                    <div
                      className={`rounded-xl border p-4 ${
                        evaluation.registerCheck.status === 'konsequent'
                          ? 'border-emerald-200 bg-emerald-50/50'
                          : 'border-amber-200 bg-amber-50/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          Register &amp; Etikette ({scenario.register})
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-medium ${
                            evaluation.registerCheck.status === 'konsequent'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {evaluation.registerCheck.status === 'konsequent' ? (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {evaluation.registerCheck.status === 'konsequent'
                              ? 'Konsequent eingehalten'
                              : 'Registerwechsel erkannt'}
                          </span>
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-slate-700">
                        {evaluation.registerCheck.verdict}
                      </p>
                      {evaluation.registerCheck.flaggedSlips.length > 0 && (
                        <ul className="mt-2 space-y-1 text-xs text-amber-900">
                          {evaluation.registerCheck.flaggedSlips.map((slip, idx) => (
                            <li key={idx}>• {slip}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {evaluation.fillerWordCheck && (
                    <div
                      className={`rounded-xl border p-4 ${
                        evaluation.fillerWordCheck.count === 0
                          ? 'border-emerald-200 bg-emerald-50/50'
                          : 'border-amber-200 bg-amber-50/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          Füllwörter &amp; Sprachwechsel
                        </span>
                        <span
                          className={`font-mono text-xs font-medium tabular-nums ${
                            evaluation.fillerWordCheck.count === 0
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {evaluation.fillerWordCheck.count === 0
                            ? '0 englische Ausrutscher'
                            : `${evaluation.fillerWordCheck.count} englische Füllwörter`}
                        </span>
                      </div>
                      {evaluation.fillerWordCheck.detectedFillers.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {evaluation.fillerWordCheck.detectedFillers.map((word, idx) => (
                            <span
                              key={idx}
                              className="rounded border border-amber-300 bg-white px-2 py-0.5 font-mono text-[11px] text-amber-900"
                            >
                              „{word}“
                            </span>
                          ))}
                        </div>
                      )}
                      <p className="mt-2 text-xs leading-relaxed text-slate-700">
                        {evaluation.fillerWordCheck.tip}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Phrasing Upgrades & Replay Moments (Free tier sees first 1–2 upgrades clearly) */}
              {evaluation.phrasingUpgrades && evaluation.phrasingUpgrades.length > 0 && (
                <div className="border-t border-slate-200 pt-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-slate-950">
                      Stärkere Formulierungen &amp; Replay Moments
                    </h3>
                    <span className="text-xs text-slate-500">
                      Eigene Sprachaufnahme direkt mit der Muttersprachler-Version vergleichen
                    </span>
                  </div>

                  <div className="mt-4 space-y-4">
                    {(planTier === 'free'
                      ? evaluation.phrasingUpgrades.slice(0, 2)
                      : evaluation.phrasingUpgrades
                    ).map((upgrade, idx) => {
                      const matchedUserTurn =
                        recordedUserTurns[upgrade.turnIndex] ?? recordedUserTurns[idx];
                      const userKey = `user-${idx}`;
                      const nativeKey = `native-${idx}`;
                      const isPlayingUser = playingReplayKey === userKey;
                      const isPlayingNative = playingReplayKey === nativeKey;
                      const isLoadingNative = loadingTtsKey === nativeKey;
                      const isShadowRecording = shadowRecordingIdx === idx;
                      const isShadowScoring = shadowScoringIdx === idx;
                      const shadowResult = shadowResults[idx];
                      const shadowError = shadowErrors[idx];

                      return (
                        <div
                          key={idx}
                          className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                        >
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div className="rounded-lg border border-slate-200 bg-white p-3.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-medium text-slate-500">
                                  Was Sie gesagt haben
                                </span>
                                {matchedUserTurn?.audioUrl ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleUserReplay(userKey, matchedUserTurn.audioUrl)
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                                  >
                                    {isPlayingUser ? (
                                      <Square className="h-3 w-3 fill-current text-rose-600" />
                                    ) : (
                                      <Play className="h-3 w-3 fill-current text-slate-700" />
                                    )}
                                    <span>
                                      {isPlayingUser ? 'Stopp' : 'Eigene Aufnahme'}
                                    </span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-slate-400">
                                    Transkript
                                  </span>
                                )}
                              </div>
                              <p className="mt-2 text-sm leading-relaxed text-slate-700">
                                „{upgrade.userSaid}“
                              </p>
                            </div>

                            <div className="rounded-lg border border-sky-200 bg-sky-50/40 p-3.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] font-medium text-sky-800">
                                  Muttersprachler-Upgrade
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isLoadingNative}
                                    onClick={() =>
                                      handleToggleNativeTts(nativeKey, upgrade.nativeUpgrade)
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-white px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-50 disabled:opacity-50 cursor-pointer"
                                  >
                                    {isLoadingNative ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : isPlayingNative ? (
                                      <Square className="h-3 w-3 fill-current text-rose-600" />
                                    ) : (
                                      <Volume2 className="h-3.5 w-3.5 text-sky-700" />
                                    )}
                                    <span>
                                      {isPlayingNative ? 'Stopp' : 'Vorlesen'}
                                    </span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isShadowScoring}
                                    onClick={() =>
                                      handleToggleShadowRecord(idx, upgrade.nativeUpgrade)
                                    }
                                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                                      isShadowRecording
                                        ? 'border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100'
                                        : 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                                    }`}
                                  >
                                    {isShadowScoring ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : isShadowRecording ? (
                                      <Square className="h-3 w-3 fill-current text-rose-600" />
                                    ) : (
                                      <Mic className="h-3 w-3 text-emerald-700" />
                                    )}
                                    <span>
                                      {isShadowScoring
                                        ? 'Wird geprüft…'
                                        : isShadowRecording
                                          ? 'Aufnahme stoppen'
                                          : 'Nachsprechen'}
                                    </span>
                                  </button>
                                </div>
                              </div>
                              <p className="mt-2 text-sm font-medium leading-relaxed text-slate-950">
                                „{upgrade.nativeUpgrade}“
                              </p>
                            </div>
                          </div>

                          <p className="mt-2.5 text-xs leading-relaxed text-slate-600">
                            {upgrade.explanation}
                          </p>

                          {shadowError && (
                            <p className="mt-2 text-xs text-rose-700">{shadowError}</p>
                          )}

                          {shadowResult && (
                            <div className="mt-3 rounded-lg border border-emerald-200 bg-white p-3 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900">
                                  Shadow &amp; Re-Speak Auswertung
                                </span>
                                <span
                                  className={`rounded-md px-2 py-0.5 font-mono text-xs font-bold tabular-nums ${
                                    shadowResult.score >= 80
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : shadowResult.score >= 60
                                        ? 'bg-sky-100 text-sky-900'
                                        : 'bg-amber-100 text-amber-900'
                                  }`}
                                >
                                  {shadowResult.score} % Übereinstimmung
                                </span>
                              </div>
                              <p className="mt-1.5 text-slate-500">
                                Erkannt: <span className="text-slate-800">„{shadowResult.spokenTranscript}“</span>
                              </p>
                              <p className="mt-1 text-slate-700">{shadowResult.accuracyNote}</p>
                              <p className="mt-1 text-slate-600">
                                <strong className="font-medium text-slate-800">Sprechmelodie: </strong>
                                {shadowResult.cadenceNote}
                              </p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Deeper Grammar Insights (Visible for paid tiers, blurred/locked preview on free tier) */}
              {evaluation.grammarWordOrderNotes && evaluation.grammarWordOrderNotes.length > 0 && (
                planTier === 'free' ? (
                  <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 p-5">
                    <div
                      aria-hidden="true"
                      className="select-none pointer-events-none blur-[5px] opacity-75 space-y-2.5"
                    >
                      <h3 className="text-xs font-semibold text-slate-900">
                        Satzbau &amp; Grammatik-Checks (Hauptsatz / Nebensatz &amp; Fälle)
                      </h3>
                      <ul className="space-y-1.5 text-xs leading-relaxed text-slate-700">
                        {evaluation.grammarWordOrderNotes.map((note, idx) => (
                          <li key={idx}>• {note}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/70 p-6 text-center backdrop-blur-[2px]">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-800">
                        <Lock className="h-3.5 w-3.5" />
                        <span>Tiefergehende Grammatik- &amp; Satzbau-Analyse</span>
                      </div>
                      <p className="mt-1 max-w-md text-xs text-slate-700">
                        Schalten Sie alle Hauptsatz-/Nebensatz-Korrekturen, Fall-Analysen und weitere Gesprächsminuten frei.
                      </p>
                      <button
                        type="button"
                        onClick={() => onQuotaExhausted('debrief_locked')}
                        className="mt-3 inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-xs font-medium text-white hover:bg-sky-800 cursor-pointer"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        <span>Alle Grammatik-Insights freischalten</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                    <h3 className="text-xs font-semibold text-slate-900">
                      Satzbau &amp; Grammatik-Checks (Hauptsatz / Nebensatz &amp; Fälle)
                    </h3>
                    <ul className="mt-2.5 space-y-1.5 text-xs leading-relaxed text-slate-700">
                      {evaluation.grammarWordOrderNotes.map((note, idx) => (
                        <li key={idx}>• {note}</li>
                      ))}
                    </ul>
                  </div>
                )
              )}

              {/* VocabularyDeck Bridge: Save Learned Interview Phrases */}
              {evaluation.keyVocabularyLearned && evaluation.keyVocabularyLearned.length > 0 && (
                <div className="border-t border-slate-200 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-display text-base font-semibold text-slate-950">
                        Wichtige Redemittel aus diesem Gespräch
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Direkt in Ihr Wortschatz-Deck übernehmen und später trainieren
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        evaluation.keyVocabularyLearned?.forEach((item, idx) => {
                          onSaveVocab({
                            id: `v-live-${Date.now()}-${idx}`,
                            german: item.german,
                            grammarHint: item.grammarHint,
                            english: item.english,
                            example: item.example,
                            scenarioTitle: scenario.title,
                          });
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs font-medium text-sky-900 hover:bg-sky-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <BookmarkCheck className="h-3.5 w-3.5 text-sky-700" />
                      <span>Alle Redemittel im Deck speichern</span>
                    </button>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                    {evaluation.keyVocabularyLearned.map((item, idx) => {
                      const alreadySaved = savedVocab.some(
                        (v) => v.german.trim().toLowerCase() === item.german.trim().toLowerCase()
                      );
                      return (
                        <div
                          key={idx}
                          className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-slate-950">
                                {item.german}
                              </p>
                              <p className="mt-0.5 text-xs text-slate-500">
                                {item.grammarHint} · {item.english}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={alreadySaved}
                              onClick={() =>
                                onSaveVocab({
                                  id: `v-live-${Date.now()}-${idx}`,
                                  german: item.german,
                                  grammarHint: item.grammarHint,
                                  english: item.english,
                                  example: item.example,
                                  scenarioTitle: scenario.title,
                                })
                              }
                              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium shrink-0 cursor-pointer ${
                                alreadySaved
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-white border border-slate-200 text-sky-700 hover:bg-sky-50'
                              }`}
                            >
                              {alreadySaved ? (
                                <>
                                  <BookmarkCheck className="h-3.5 w-3.5" />
                                  <span>Gespeichert</span>
                                </>
                              ) : (
                                <>
                                  <Bookmark className="h-3.5 w-3.5" />
                                  <span>Merken</span>
                                </>
                              )}
                            </button>
                          </div>
                          <p className="mt-2 text-xs italic text-slate-600">„{item.example}“</p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* GER Assessment Summary + 4-Criterion Rubric */}
              <div className="grid grid-cols-1 gap-8 border-t border-slate-200 pt-6 lg:grid-cols-12">
                <div className="lg:col-span-5 space-y-5">
                  <div>
                    <span className="text-xs text-slate-500">Eingeschätztes Sprachniveau</span>
                    <p className="mt-1 font-display text-3xl font-bold font-mono text-slate-950">
                      {evaluation.estimatedCefr}
                    </p>
                  </div>
                  <p className="text-sm leading-relaxed text-slate-700">{evaluation.summary}</p>
                  <div className="border-t border-slate-100 pt-4">
                    <h3 className="text-xs font-medium text-slate-700">Stärken</h3>
                    <ul className="mt-2 space-y-1.5 text-sm text-slate-600">
                      {evaluation.strengths.map((s, i) => (
                        <li key={i}>• {s}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="border-t border-slate-100 pt-4">
                    <h3 className="text-xs font-medium text-slate-700">Nächster Übungsschritt</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                      {evaluation.nextStepAdvice}
                    </p>
                  </div>
                </div>

                <div className="lg:col-span-7 space-y-4 lg:border-l lg:border-slate-200 lg:pl-8">
                  <h3 className="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
                    <ClipboardCheck className="h-4 w-4 text-sky-700" />
                    <span>Bewertungsraster</span>
                  </h3>
                  <div className="divide-y divide-slate-100">
                    {evaluation.rubric.map((item, idx) => (
                      <div key={idx} className="py-3.5 first:pt-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {item.criterion}
                          </span>
                          <span
                            className={`text-xs font-medium ${
                              item.rating === 'Stark'
                                ? 'text-emerald-700'
                                : item.rating === 'Solide'
                                  ? 'text-sky-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {item.rating}
                          </span>
                        </div>
                        <p className="mt-1 text-sm leading-relaxed text-slate-600">
                          {item.feedback}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : debriefLocked ? (
            <div className="mt-6 space-y-6">
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="max-w-xl">
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900">
                      <Lock className="h-3.5 w-3.5" />
                      <span>Kostenlose Testminuten beendet · Transkript im Fortschritt gespeichert</span>
                    </div>
                    <h3 className="mt-1.5 font-display text-lg font-semibold text-slate-950">
                      Vollständige Grammatik-, Register- &amp; Formulierungskorrekturen freischalten
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-slate-700">
                      Sie haben {recordedUserTurns.length} eigene Gesprächsbeiträge gesprochen. Mit dem Relocation Pass oder Career Pro erhalten Sie sofort das komplette HR-Debrief mit Hauptsatz-/Nebensatz-Korrekturen, Sie/du-Prüfung und Muttersprachler-Upgrades.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onQuotaExhausted('debrief_locked')}
                    className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-xs font-medium text-white hover:bg-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>Vollständiges Debrief freischalten</span>
                  </button>
                </div>
              </div>

              {recordedTurns.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-5">
                  <h4 className="text-xs font-semibold text-slate-800">
                    Erfasstes Gesprächsprotokoll ({recordedTurns.length} Beiträge)
                  </h4>
                  <div className="mt-3 space-y-2.5 max-h-72 overflow-y-auto">
                    {recordedTurns.map((turn) => (
                      <div key={turn.id} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs">
                        <span className="font-semibold text-slate-900">
                          {turn.role === 'partner' ? scenario.partnerName : 'Sie'}:{' '}
                        </span>
                        <span className="text-slate-700">{turn.german}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-6 text-sm text-slate-600">
              {errorMessage ||
                'Das Gespräch wurde beendet, bevor gesprochene Sätze erfasst werden konnten. Starten Sie jederzeit ein neues Gespräch.'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
