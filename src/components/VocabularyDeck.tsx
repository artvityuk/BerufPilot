import { useState } from 'react';
import { Eye, Loader2, Search, Trash2, Volume2 } from 'lucide-react';
import type { VocabItem } from '../types.ts';
import { playGermanTts } from '../utils/audio.ts';

interface VocabularyDeckProps {
  items: VocabItem[];
  onRemove: (id: string) => void;
  onExploreScenarios: () => void;
}

export function VocabularyDeck({
  items,
  onRemove,
  onExploreScenarios,
}: VocabularyDeckProps) {
  const [query, setQuery] = useState('');
  const [practiceMode, setPracticeMode] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);

  const filtered = items.filter((item) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      item.german.toLowerCase().includes(q) ||
      item.english.toLowerCase().includes(q) ||
      item.scenarioTitle.toLowerCase().includes(q)
    );
  });

  const handlePlay = async (item: VocabItem) => {
    setAudioError(null);
    setPlayingId(item.id);
    try {
      await playGermanTts(
        item.german,
        'Kore',
        'Clear standard German pronunciation for vocabulary study',
        () => setPlayingId((curr) => (curr === item.id ? null : curr))
      );
    } catch (err) {
      setPlayingId(null);
      setAudioError(err instanceof Error ? err.message : 'Audio konnte nicht abgespielt werden.');
    }
  };

  return (
    <main className="mx-auto max-w-[1360px] px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-6 border-b border-slate-200 pb-6">
        <div>
          <p className="text-xs font-medium text-sky-700">Persönlicher Lernwortschatz</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-slate-950">
            Gespeicherte Begriffe &amp; Redemittel
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Wiederholen Sie Ausdrücke aus Ihren Simulationen mit deutscher Sprachausgabe.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Wort oder Situation suchen…"
              className="rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              setPracticeMode((v) => !v);
              setRevealedIds({});
            }}
            disabled={items.length === 0}
            className={`rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              practiceMode
                ? 'bg-sky-700 text-white'
                : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-40'
            }`}
          >
            {practiceMode ? 'Listenansicht' : 'Lernkarten-Modus'}
          </button>
        </div>
      </div>

      {audioError && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          {audioError}
        </div>
      )}

      {items.length === 0 ? (
        <div className="mt-12 rounded-xl border border-slate-200 bg-white p-10 text-center">
          <h2 className="font-display text-lg font-semibold text-slate-950">
            Noch kein Wortschatz gespeichert
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
            Starten Sie eine Situation und klicken Sie im Bereich „Wortschatz“ auf „Merken“, um wichtige Wörter und Wendungen hier zu sammeln.
          </p>
          <button
            type="button"
            onClick={onExploreScenarios}
            className="mt-5 rounded-lg bg-sky-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
          >
            Zu den Situationen
          </button>
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((item) => {
            const isRevealed = !practiceMode || Boolean(revealedIds[item.id]);
            return (
              <article
                key={item.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <span className="text-xs text-slate-500">{item.scenarioTitle}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handlePlay(item)}
                        aria-label={`${item.german} anhören`}
                        className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700 cursor-pointer"
                      >
                        {playingId === item.id ? (
                          <Loader2 className="h-4 w-4 animate-spin text-sky-700" />
                        ) : (
                          <Volume2 className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(item.id)}
                        aria-label={`${item.german} entfernen`}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <h2 className="mt-2 font-display text-lg font-semibold text-slate-950">
                    {item.german}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">{item.grammarHint}</p>

                  {isRevealed ? (
                    <div className="mt-4 border-t border-slate-100 pt-3">
                      <p className="text-sm font-medium text-slate-800">{item.english}</p>
                      <p className="mt-1.5 text-xs italic text-slate-600">
                        „{item.example}“
                      </p>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedIds((prev) => ({ ...prev, [item.id]: true }))
                      }
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Bedeutung aufdecken</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
