import { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import type { SavedSession } from '../types.ts';

interface ProgressViewProps {
  sessions: SavedSession[];
  vocabCount: number;
  onDeleteSession: (id: string) => void;
  onExploreScenarios: () => void;
}

export function ProgressView({
  sessions,
  vocabCount,
  onDeleteSession,
  onExploreScenarios,
}: ProgressViewProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const totalTurns = sessions.reduce((acc, s) => acc + s.turnCount, 0);
  const totalObjectives = sessions.reduce((acc, s) => acc + s.completedObjectives, 0);

  return (
    <main className="mx-auto max-w-[1360px] px-6 py-10">
      <div className="border-b border-slate-200 pb-6">
        <p className="text-xs font-medium text-sky-700">Lernverlauf &amp; Transkripte</p>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-slate-950">
          Ihr Fortschritt auf Deutsch
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Ausgewertete Gespräche, erreichte Missionsziele und vollständige Gesprächsprotokolle.
        </p>

        <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4 border-t border-slate-100 pt-6">
          <div>
            <span className="text-xs text-slate-500">Ausgewertete Gespräche</span>
            <p className="mt-1 font-display text-2xl font-semibold text-slate-950 tabular-nums">
              {sessions.length}
            </p>
          </div>
          <div>
            <span className="text-xs text-slate-500">Gesprochene / geschriebene Züge</span>
            <p className="mt-1 font-display text-2xl font-semibold text-slate-950 tabular-nums">
              {totalTurns}
            </p>
          </div>
          <div>
            <span className="text-xs text-slate-500">Erreichte Missionsziele</span>
            <p className="mt-1 font-display text-2xl font-semibold text-slate-950 tabular-nums">
              {totalObjectives}
            </p>
          </div>
          <div>
            <span className="text-xs text-slate-500">Gespeicherte Vokabeln</span>
            <p className="mt-1 font-display text-2xl font-semibold text-slate-950 tabular-nums">
              {vocabCount}
            </p>
          </div>
        </div>
      </div>

      {sessions.length === 0 ? (
        <div className="mt-10 rounded-xl border border-slate-200 bg-white p-10 text-center">
          <h2 className="font-display text-lg font-semibold text-slate-950">
            Noch keine ausgewerteten Gespräche
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
            Beenden Sie eine Simulation mit „Gespräch auswerten“, um Ihr Sprachprofil und das vollständige Transkript hier zu speichern.
          </p>
          <button
            type="button"
            onClick={onExploreScenarios}
            className="mt-5 rounded-lg bg-sky-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
          >
            Erste Simulation starten
          </button>
        </div>
      ) : (
        <div className="mt-8 space-y-4">
          {sessions.map((session) => {
            const isExpanded = expandedId === session.id;
            const dateStr = new Date(session.timestamp).toLocaleDateString('de-DE', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            });

            return (
              <article
                key={session.id}
                className="rounded-xl border border-slate-200 bg-white p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                      <span>{session.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">Zielniveau {session.level}</span>
                      {session.evaluation && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-medium text-sky-700 tabular-nums">
                            Einschätzung {session.evaluation.estimatedCefr}
                          </span>
                          {session.evaluation.hiringVerdict && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-slate-800">
                                {session.evaluation.hiringVerdict.status}
                              </span>
                            </>
                          )}
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{dateStr}</span>
                    </div>
                    <h2 className="mt-1 font-display text-lg font-semibold text-slate-950">
                      {session.scenarioTitle}
                    </h2>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-600 tabular-nums">
                      Ziele: {session.completedObjectives}/{session.totalObjectives}
                    </span>

                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : session.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <span>{isExpanded ? 'Weniger' : 'Protokoll & Auswertung'}</span>
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteSession(session.id)}
                      aria-label="Eintrag löschen"
                      className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-5 border-t border-slate-200 pt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="lg:col-span-7 space-y-3">
                      <h3 className="text-xs font-medium text-slate-700">
                        Gesprächsverlauf
                      </h3>
                      <div className="space-y-2.5">
                        {session.turns.map((t) => (
                          <div key={t.id} className="text-sm">
                            <span className="font-medium text-slate-900">
                              {t.role === 'partner' ? 'Partner: ' : 'Sie: '}
                            </span>
                            <span className="text-slate-700">{t.german}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {session.evaluation && (
                      <div className="lg:col-span-5 border-t lg:border-t-0 lg:border-l border-slate-200 pt-4 lg:pt-0 lg:pl-6 space-y-3">
                        <h3 className="text-xs font-medium text-slate-700">
                          Bewertung
                        </h3>
                        {session.evaluation.hiringVerdict && (
                          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                            <p className="font-semibold text-slate-900">
                              {session.evaluation.hiringVerdict.status}
                            </p>
                            <p className="leading-relaxed text-slate-700">
                              {session.evaluation.hiringVerdict.recruiterNote}
                            </p>
                          </div>
                        )}
                        <p className="text-xs leading-relaxed text-slate-600">
                          {session.evaluation.summary}
                        </p>
                        <div className="space-y-2">
                          {session.evaluation.rubric.map((r, i) => (
                            <div key={i} className="flex items-center justify-between text-xs">
                              <span className="text-slate-700">{r.criterion}</span>
                              <span className="font-medium text-slate-900">{r.rating}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
