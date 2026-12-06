import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Lightbulb,
  Loader2,
  Mic,
  RotateCcw,
  Send,
  Square,
  Volume2,
} from 'lucide-react';
import type {
  CefrLevel,
  ChatTurn,
  PaywallReason,
  SavedSession,
  Scenario,
  SessionEvaluation,
  SuggestedReply,
  TeleprompterHints,
  VocabItem,
} from '../types.ts';
import { blobToBase64, playGermanTts, stopActiveAudio } from '../utils/audio.ts';
import { authFetch } from '../utils/authClient.ts';

interface SimulationStageProps {
  scenario: Scenario;
  level: CefrLevel;
  onChangeLevel: (level: CefrLevel) => void;
  savedVocab: VocabItem[];
  onSaveVocab: (item: VocabItem) => void;
  onSaveSession: (session: SavedSession) => void;
  onQuotaExhausted: (reason: PaywallReason) => void;
  onSwitchToVoiceMode?: () => void;
  onBack: () => void;
}

const UMLAUTS = ['ä', 'ö', 'ü', 'ß', 'Ä', 'Ö', 'Ü'];

export function SimulationStage({
  scenario,
  level,
  onChangeLevel,
  savedVocab,
  onSaveVocab,
  onSaveSession,
  onQuotaExhausted,
  onSwitchToVoiceMode,
  onBack,
}: SimulationStageProps) {
  const [sessionId] = useState(() => `session-${Date.now()}`);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [completedObjectiveIds, setCompletedObjectiveIds] = useState<string[]>([]);
  const [suggestedReplies, setSuggestedReplies] = useState<SuggestedReply[]>(() =>
    scenario.starterPhrases.slice(0, 3)
  );
  const [sessionVocab, setSessionVocab] = useState<VocabItem[]>([]);
  const [isLoadingHints, setIsLoadingHints] = useState(false);
  const [lastHintPartnerTurnId, setLastHintPartnerTurnId] = useState<string | null>(null);

  const [input, setInput] = useState('');
  const [showTranslations, setShowTranslations] = useState(true);
  const [autoPlayAudio, setAutoPlayAudio] = useState(false);
  const [showHints, setShowHints] = useState(false);
  const [deckTab, setDeckTab] = useState<'coach' | 'vocab' | 'evaluation'>('coach');

  const [isStarting, setIsStarting] = useState(true);
  const [isSending, setIsSending] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<SessionEvaluation | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [playingTurnId, setPlayingTurnId] = useState<string | null>(null);
  const [loadingAudioId, setLoadingAudioId] = useState<string | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);

  const startConversation = async (targetLevel: CefrLevel) => {
    stopActiveAudio();
    setIsStarting(true);
    setErrorMsg(null);
    setTurns([]);
    setCompletedObjectiveIds([]);
    setSuggestedReplies(scenario.starterPhrases.slice(0, 3));
    setSessionVocab([]);
    setLastHintPartnerTurnId(null);
    setShowHints(false);
    setEvaluation(null);
    setDeckTab('coach');

    try {
      const res = await authFetch('/api/simulate/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario, level: targetLevel }),
      });

      const data = await res.json();
      if (res.status === 402) {
        onQuotaExhausted('quota_exhausted');
        throw new Error(data.error || 'Ihre Gesprächsminuten sind aufgebraucht.');
      }
      if (!res.ok) {
        throw new Error(data.error || 'Could not start simulation.');
      }

      const initialTurn: ChatTurn = {
        id: `turn-${Date.now()}`,
        role: 'partner',
        german: data.partnerReplyGerman,
        english: data.partnerReplyEnglish,
        timestamp: Date.now(),
      };

      setTurns([initialTurn]);

      if (autoPlayAudio) {
        handlePlayAudio(initialTurn.id, initialTurn.german);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Fehler beim Starten der Simulation.');
    } finally {
      setIsStarting(false);
    }
  };

  useEffect(() => {
    startConversation(level);
    return () => {
      stopActiveAudio();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario.id, level]);

  useEffect(() => {
    scrollAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns.length, isSending]);

  const handlePlayAudio = async (id: string, text: string) => {
    if (playingTurnId === id) {
      stopActiveAudio();
      setPlayingTurnId(null);
      return;
    }

    setLoadingAudioId(id);
    setErrorMsg(null);
    try {
      setPlayingTurnId(id);
      await playGermanTts(text, scenario.voiceName, scenario.voiceStyle, () => {
        setPlayingTurnId((curr) => (curr === id ? null : curr));
      });
    } catch (err) {
      setPlayingTurnId(null);
      setErrorMsg(err instanceof Error ? err.message : 'Audio konnte nicht abgespielt werden.');
    } finally {
      setLoadingAudioId(null);
    }
  };

  const insertUmlaut = (char: string) => {
    const el = textareaRef.current;
    if (!el) {
      setInput((prev) => prev + char);
      return;
    }
    const start = el.selectionStart ?? input.length;
    const end = el.selectionEnd ?? input.length;
    const next = input.slice(0, start) + char + input.slice(end);
    setInput(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + char.length, start + char.length);
    });
  };

  const handleToggleRecording = async () => {
    setMicError(null);

    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError('Ihr Browser unterstützt keine Mikrofonaufnahme.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 400) return;

        setIsTranscribing(true);
        try {
          const audioBase64 = await blobToBase64(blob);
          const res = await authFetch('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioBase64, mimeType }),
          });
          const data = await res.json();
          if (res.status === 402) {
            onQuotaExhausted('quota_exhausted');
            throw new Error(data.error || 'Ihre Gesprächsminuten sind aufgebraucht.');
          }
          if (!res.ok) {
            throw new Error(data.error || 'Transkription fehlgeschlagen.');
          }
          if (data.text) {
            setInput((prev) => (prev ? `${prev} ${data.text}` : data.text));
            textareaRef.current?.focus();
          }
        } catch (err) {
          setMicError(err instanceof Error ? err.message : 'Spracherkennung fehlgeschlagen.');
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      setMicError('Mikrofonzugriff wurde verweigert oder ist nicht verfügbar.');
      setIsRecording(false);
    }
  };

  const handleSendMessage = async (overrideText?: string) => {
    const textToSend = (overrideText ?? input).trim();
    if (!textToSend || isSending || isStarting) return;

    setErrorMsg(null);
    setShowHints(false);
    if (!overrideText) setInput('');

    const userTurnId = `turn-u-${Date.now()}`;
    const provisionalUserTurn: ChatTurn = {
      id: userTurnId,
      role: 'user',
      german: textToSend,
      timestamp: Date.now(),
    };

    const historySnapshot = turns.map((t) => ({ role: t.role, german: t.german }));
    setTurns((prev) => [...prev, provisionalUserTurn]);
    setIsSending(true);

    try {
      const res = await authFetch('/api/simulate/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scenario,
          level,
          history: historySnapshot,
          userMessage: textToSend,
          alreadyCompletedObjectiveIds: completedObjectiveIds,
        }),
      });

      const data = await res.json();
      if (res.status === 402) {
        onQuotaExhausted('quota_exhausted');
        throw new Error(data.error || 'Ihre Gesprächsminuten sind aufgebraucht.');
      }
      if (!res.ok) {
        throw new Error(data.error || 'Antwort konnte nicht verarbeitet werden.');
      }

      const partnerTurn: ChatTurn = {
        id: `turn-p-${Date.now()}`,
        role: 'partner',
        german: data.partnerReplyGerman,
        english: data.partnerReplyEnglish,
        timestamp: Date.now(),
      };

      setTurns((prev) => [...prev, partnerTurn]);

      if (Array.isArray(data.completedObjectiveIds)) {
        setCompletedObjectiveIds(data.completedObjectiveIds);
      }

      if (autoPlayAudio) {
        handlePlayAudio(partnerTurn.id, partnerTurn.german);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Netzwerkfehler bei der Simulation.');
    } finally {
      setIsSending(false);
    }
  };

  const handleToggleHints = async () => {
    if (showHints) {
      setShowHints(false);
      return;
    }
    setShowHints(true);

    const partnerTurns = turns.filter((t) => t.role === 'partner');
    const latestPartner = partnerTurns[partnerTurns.length - 1];
    if (!latestPartner || latestPartner.id === lastHintPartnerTurnId) {
      return;
    }

    setIsLoadingHints(true);
    try {
      const res = await authFetch('/api/simulate/hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
          lastPartnerUtterance: latestPartner.german,
          recentHistory: turns.slice(-6).map((t) => ({ role: t.role, german: t.german })),
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as TeleprompterHints;
      setLastHintPartnerTurnId(latestPartner.id);
      if (Array.isArray(data.starterPhrases) && data.starterPhrases.length > 0) {
        setSuggestedReplies(data.starterPhrases.slice(0, 3));
      }
      if (Array.isArray(data.keyVocabulary) && data.keyVocabulary.length > 0) {
        const exampleLine = data.starterPhrases?.[0]?.german || latestPartner.german;
        const mapped: VocabItem[] = data.keyVocabulary.map((v, idx) => ({
          id: `v-hint-${Date.now()}-${idx}`,
          german: v.german,
          grammarHint: v.hint,
          english: v.english,
          example: exampleLine,
          scenarioTitle: scenario.title,
        }));
        setSessionVocab((prev) => {
          const seen = new Set(prev.map((x) => x.german.toLowerCase()));
          const uniqueNew = mapped.filter((x) => !seen.has(x.german.toLowerCase()));
          return [...uniqueNew, ...prev];
        });
      }
    } catch {
      // keep fallback starter phrases on error
    } finally {
      setIsLoadingHints(false);
    }
  };

  const handleEvaluate = async () => {
    const userTurnsCount = turns.filter((t) => t.role === 'user').length;
    if (userTurnsCount === 0 || isEvaluating) return;

    setIsEvaluating(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/simulate/debrief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scenario,
          level,
          turns: turns.map((t) => ({ role: t.role, german: t.german })),
          completedObjectiveIds,
        }),
      });
      const data = await res.json();
      if (res.status === 402) {
        onQuotaExhausted('debrief_locked');
        throw new Error(data.error || 'Auswertung erfordert aktive Gesprächsminuten.');
      }
      if (!res.ok) {
        throw new Error(data.error || 'Auswertung fehlgeschlagen.');
      }

      setEvaluation(data as SessionEvaluation);
      setDeckTab('evaluation');

      onSaveSession({
        id: sessionId,
        scenarioId: scenario.id,
        scenarioTitle: scenario.title,
        category: scenario.category,
        level,
        completedObjectives: completedObjectiveIds.length,
        totalObjectives: scenario.objectives.length,
        turnCount: userTurnsCount,
        timestamp: Date.now(),
        turns,
        evaluation: data as SessionEvaluation,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Auswertung fehlgeschlagen.');
    } finally {
      setIsEvaluating(false);
    }
  };

  const isVocabSaved = (german: string) =>
    savedVocab.some((v) => v.german.trim().toLowerCase() === german.trim().toLowerCase());

  return (
    <div className="mx-auto max-w-[1360px] px-6 py-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Szenarien</span>
          </button>

          <div className="flex items-center gap-3">
            <img
              src={scenario.imagePath}
              alt={scenario.title}
              referrerPolicy="no-referrer"
              className="hidden sm:block h-11 w-14 rounded-lg object-cover border border-slate-200 shrink-0"
            />
            <div>
              <h1 className="font-display text-lg font-semibold text-slate-950 leading-tight">
                {scenario.title}
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                <span>{scenario.location}</span>
                <span aria-hidden="true">·</span>
                <span>{scenario.partnerName} ({scenario.partnerRole})</span>
                <span aria-hidden="true">·</span>
                <span>{scenario.register}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Aktives Sprachniveau"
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
            onClick={() => startConversation(level)}
            disabled={isStarting || isSending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Neu starten</span>
          </button>

          {onSwitchToVoiceMode && (
            <button
              type="button"
              onClick={onSwitchToVoiceMode}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Mic className="h-3.5 w-3.5" />
              <span>Sprachmodus</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleEvaluate}
            disabled={turns.filter((t) => t.role === 'user').length === 0 || isEvaluating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isEvaluating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ClipboardCheck className="h-3.5 w-3.5" />
            )}
            <span>Gespräch auswerten</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <section
          aria-label="Dialogbühne"
          className="lg:col-span-7 xl:col-span-8 flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-slate-700">
                Missionsziele ({completedObjectiveIds.length}/{scenario.objectives.length} erreicht)
              </span>

              <div className="flex items-center gap-4 text-xs">
                <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showTranslations}
                    onChange={(e) => setShowTranslations(e.target.checked)}
                    className="rounded border-slate-300 text-sky-700 focus:ring-sky-700"
                  />
                  <span>Übersetzung</span>
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPlayAudio}
                    onChange={(e) => setAutoPlayAudio(e.target.checked)}
                    className="rounded border-slate-300 text-sky-700 focus:ring-sky-700"
                  />
                  <span>Auto-Audio</span>
                </label>
              </div>
            </div>

            <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {scenario.objectives.map((obj) => {
                const done = completedObjectiveIds.includes(obj.id);
                return (
                  <div
                    key={obj.id}
                    className={`flex items-start gap-2 text-xs ${
                      done ? 'text-emerald-800 font-medium' : 'text-slate-600'
                    }`}
                  >
                    {done ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    ) : (
                      <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                    <span>{obj.label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="min-h-[380px] max-h-[540px] overflow-y-auto px-5 py-5 space-y-5 bg-[#F8FAFC]/50">
            {isStarting && (
              <div className="flex items-center gap-3 py-8 text-sm text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin text-sky-700" />
                <span>{scenario.partnerName} eröffnet das Gespräch auf Niveau {level}…</span>
              </div>
            )}

            {turns.map((turn) => {
              if (turn.role === 'partner') {
                const isPlaying = playingTurnId === turn.id;
                const isLoadingAudio = loadingAudioId === turn.id;
                return (
                  <div key={turn.id} className="flex flex-col items-start max-w-[88%]">
                    <div className="mb-1 flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-medium text-slate-700">{scenario.partnerName}</span>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5 text-slate-900">
                      <p className="text-[15px] leading-relaxed">{turn.german}</p>
                      {showTranslations && turn.english && (
                        <p className="mt-2 border-t border-slate-100 pt-2 text-xs leading-relaxed text-slate-500">
                          {turn.english}
                        </p>
                      )}
                      <div className="mt-2.5 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => handlePlayAudio(turn.id, turn.german)}
                          disabled={isLoadingAudio}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:text-sky-800 disabled:opacity-50 cursor-pointer"
                        >
                          {isLoadingAudio ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                          <span>{isPlaying ? 'Stopp' : 'Anhören'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={turn.id} className="flex flex-col items-end">
                  <div className="mb-1 text-xs text-slate-500">Sie</div>
                  <div className="max-w-[86%] rounded-xl bg-sky-700 px-4 py-3 text-left text-white">
                    <p className="text-[15px] leading-relaxed">{turn.german}</p>
                  </div>
                </div>
              );
            })}

            {isSending && (
              <div className="flex items-center gap-2.5 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-700" />
                <span>{scenario.partnerName} antwortet…</span>
              </div>
            )}

            <div ref={scrollAnchorRef} />
          </div>

          {(errorMsg || micError) && (
            <div className="flex items-center justify-between gap-3 border-t border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900">
              <span>{errorMsg || micError}</span>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setMicError(null);
                  if (turns.length === 0) startConversation(level);
                }}
                className="font-medium underline cursor-pointer shrink-0"
              >
                {turns.length === 0 ? 'Erneut versuchen' : 'Schließen'}
              </button>
            </div>
          )}

          {showHints && (
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-3">
              <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-700">
                <span className="inline-flex items-center gap-1.5">
                  <span>Antworthilfe (klicken zum Übernehmen)</span>
                  {isLoadingHints && <Loader2 className="h-3 w-3 animate-spin text-sky-700" />}
                </span>
                <button
                  type="button"
                  onClick={() => setShowHints(false)}
                  className="text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Ausblenden
                </button>
              </div>
              <div className="space-y-2">
                {suggestedReplies.map((reply, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setInput(reply.german);
                      setShowHints(false);
                      textareaRef.current?.focus();
                    }}
                    className="block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-left hover:border-sky-300 hover:bg-sky-50/50 transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-medium text-slate-900">{reply.german}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">{reply.english}</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-slate-200 bg-white p-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {UMLAUTS.map((char) => (
                  <button
                    key={char}
                    type="button"
                    onClick={() => insertUmlaut(char)}
                    className="h-7 min-w-7 rounded border border-slate-200 bg-slate-50 px-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    title={`Sonderzeichen ${char} einfügen`}
                  >
                    {char}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleToggleHints}
                disabled={turns.length === 0 || isLoadingHints}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-40 cursor-pointer"
              >
                {isLoadingHints ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Lightbulb className="h-3.5 w-3.5" />
                )}
                <span>{showHints ? 'Hilfe schließen' : 'Antworthilfe'}</span>
              </button>
            </div>

            <div className="flex items-end gap-2.5">
              <textarea
                ref={textareaRef}
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
                placeholder={
                  isTranscribing
                    ? 'Sprachaufnahme wird transkribiert…'
                    : 'Antworten Sie auf Deutsch… (Enter zum Senden)'
                }
                className="flex-1 resize-none rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
              />

              <button
                type="button"
                onClick={handleToggleRecording}
                disabled={isTranscribing || isStarting}
                aria-label={isRecording ? 'Aufnahme stoppen' : 'Auf Deutsch sprechen'}
                className={`inline-flex h-11 items-center gap-1.5 rounded-lg border px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isRecording
                    ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {isTranscribing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isRecording ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
                <span className="hidden sm:inline">
                  {isTranscribing ? 'Erkenne…' : isRecording ? 'Stopp' : 'Sprechen'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleSendMessage()}
                disabled={!input.trim() || isSending || isStarting}
                className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-sky-700 px-4 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="h-4 w-4" />
                <span>Senden</span>
              </button>
            </div>
          </div>
        </section>

        <aside
          aria-label="Sprachcoach und Wortschatz"
          className="lg:col-span-5 xl:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="border-b border-slate-200 bg-slate-50/70 p-2">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setDeckTab('coach')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  deckTab === 'coach'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Live-Coaching
              </button>
              <button
                type="button"
                onClick={() => setDeckTab('vocab')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  deckTab === 'vocab'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Wortschatz ({sessionVocab.length})
              </button>
              <button
                type="button"
                onClick={() => setDeckTab('evaluation')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  deckTab === 'evaluation'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Auswertung
              </button>
            </div>
          </div>

          <div className="p-5 max-h-[680px] overflow-y-auto">
            {deckTab === 'coach' && (
              <div className="space-y-5">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-950">
                    Ausgangslage
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    {scenario.briefing}
                  </p>
                </div>

                {scenario.topSkills && scenario.topSkills.length > 0 && (
                  <div className="border-t border-slate-200 pt-4">
                    <h3 className="text-xs font-medium text-slate-700">
                      Schlüsselkompetenzen
                    </h3>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {scenario.topSkills.map((skill, idx) => (
                        <span
                          key={idx}
                          className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="border-t border-slate-200 pt-4">
                  <h3 className="text-xs font-medium text-slate-700">
                    Aktuelle Redemittel &amp; Einstieg
                  </h3>
                  <div className="mt-3 space-y-2.5">
                    {(suggestedReplies.length > 0 ? suggestedReplies : scenario.starterPhrases).map(
                      (phrase, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setInput(phrase.german);
                            textareaRef.current?.focus();
                          }}
                          className="block w-full rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-left hover:border-sky-300 hover:bg-sky-50/40 transition-colors cursor-pointer"
                        >
                          <p className="text-xs font-medium text-slate-900">
                            {phrase.german}
                          </p>
                          <p className="mt-1 text-[11px] text-slate-500">
                            {phrase.english}
                          </p>
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-4 text-xs leading-relaxed text-slate-500">
                  Für flüssige Antworten im Live-Tempo bleibt der Dialogschritt schlank. Die vollständige Satzbau-, Register- und Formulierungsanalyse erhalten Sie am Ende über „Gespräch auswerten“.
                </div>
              </div>
            )}

            {deckTab === 'vocab' && (
              <div>
                <p className="text-xs text-slate-500">
                  Wichtige Ausdrücke aus diesem Dialog zum Anhören und Speichern.
                </p>

                {sessionVocab.length === 0 ? (
                  <p className="mt-6 text-sm text-slate-500">
                    Noch keine Vokabeln geladen. Starten Sie den Dialog, um passende Begriffe zu sammeln.
                  </p>
                ) : (
                  <div className="mt-4 divide-y divide-slate-100">
                    {sessionVocab.map((item) => {
                      const saved = isVocabSaved(item.german);
                      return (
                        <div key={item.id} className="py-3.5 first:pt-0">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-semibold text-slate-950">
                                {item.german}
                              </p>
                              <p className="text-xs text-slate-500">
                                {item.grammarHint} · {item.english}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handlePlayAudio(`v-${item.id}`, item.german)}
                                aria-label={`${item.german} anhören`}
                                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700 cursor-pointer"
                              >
                                <Volume2 className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onSaveVocab(item)}
                                disabled={saved}
                                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                                  saved
                                    ? 'text-emerald-700 bg-emerald-50'
                                    : 'text-sky-700 hover:bg-sky-50'
                                }`}
                              >
                                {saved ? (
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
                          </div>
                          <p className="mt-1.5 text-xs italic text-slate-600">
                            „{item.example}“
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {deckTab === 'evaluation' && (
              <div>
                {!evaluation ? (
                  <div className="py-4">
                    <h2 className="font-display text-base font-semibold text-slate-950">
                      Gesamtauswertung
                    </h2>
                    <p className="mt-2 text-sm leading-relaxed text-slate-600">
                      Führen Sie mindestens eine Gesprächsrunde auf Deutsch und klicken Sie anschließend oben auf „Gespräch auswerten“, um ein strukturiertes Sprachprofil nach GER-Kriterien zu erhalten.
                    </p>
                    <button
                      type="button"
                      onClick={handleEvaluate}
                      disabled={turns.filter((t) => t.role === 'user').length === 0 || isEvaluating}
                      className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                    >
                      {isEvaluating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ClipboardCheck className="h-3.5 w-3.5" />
                      )}
                      <span>Jetzt auswerten</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-5">
                    <div className="flex items-baseline justify-between border-b border-slate-200 pb-3">
                      <div>
                        <span className="text-xs text-slate-500">Eingeschätztes Niveau</span>
                        <p className="font-display text-2xl font-bold text-slate-950 font-mono">
                          {evaluation.estimatedCefr}
                        </p>
                      </div>
                      <span className="text-xs text-slate-500 tabular-nums">
                        Ziele: {completedObjectiveIds.length}/{scenario.objectives.length}
                      </span>
                    </div>

                    <p className="text-sm leading-relaxed text-slate-700">
                      {evaluation.summary}
                    </p>

                    {evaluation.registerCheck && (
                      <div
                        className={`rounded-lg border p-3 text-xs ${
                          evaluation.registerCheck.status === 'konsequent'
                            ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900'
                            : 'border-amber-200 bg-amber-50/50 text-amber-900'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold">
                          {evaluation.registerCheck.status === 'konsequent' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-700" />
                          )}
                          <span>Register-Check ({scenario.register})</span>
                        </div>
                        <p className="mt-1 leading-relaxed">{evaluation.registerCheck.verdict}</p>
                      </div>
                    )}

                    {evaluation.grammarWordOrderNotes && evaluation.grammarWordOrderNotes.length > 0 && (
                      <div className="border-t border-slate-200 pt-4">
                        <h3 className="text-xs font-medium text-slate-700">
                          Satzbau &amp; Grammatik
                        </h3>
                        <ul className="mt-1.5 space-y-1 text-xs text-slate-600">
                          {evaluation.grammarWordOrderNotes.map((note, idx) => (
                            <li key={idx}>• {note}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {evaluation.phrasingUpgrades && evaluation.phrasingUpgrades.length > 0 && (
                      <div className="border-t border-slate-200 pt-4 space-y-2.5">
                        <h3 className="text-xs font-medium text-slate-700">
                          Stärkere Formulierungen
                        </h3>
                        {evaluation.phrasingUpgrades.slice(0, 3).map((u, idx) => (
                          <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 text-xs">
                            <p className="text-slate-500">„{u.userSaid}“</p>
                            <p className="mt-1 font-medium text-slate-900">→ „{u.nativeUpgrade}“</p>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="space-y-3 border-t border-slate-200 pt-4">
                      <h3 className="text-xs font-medium text-slate-700">
                        Bewertungsraster
                      </h3>
                      {evaluation.rubric.map((item, idx) => (
                        <div key={idx} className="border-b border-slate-100 pb-3 last:border-b-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900">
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
                          <p className="mt-1 text-xs leading-relaxed text-slate-600">
                            {item.feedback}
                          </p>
                        </div>
                      ))}
                    </div>

                    <div className="border-t border-slate-200 pt-4">
                      <h3 className="text-xs font-medium text-slate-700">Stärken</h3>
                      <ul className="mt-1.5 space-y-1 text-xs text-slate-600">
                        {evaluation.strengths.map((s, i) => (
                          <li key={i}>• {s}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="border-t border-slate-200 pt-4">
                      <h3 className="text-xs font-medium text-slate-700">
                        Nächster Übungsschritt
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600">
                        {evaluation.nextStepAdvice}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
