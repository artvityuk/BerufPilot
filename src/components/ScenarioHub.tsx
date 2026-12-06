import { useState } from 'react';
import { ArrowRight, Briefcase, Building2, ChevronDown, ChevronUp, FileText, Lock, MessageSquare, PhoneCall, Plane, Sparkles, Stethoscope, TrainFront, Zap } from 'lucide-react';
import type { CefrLevel, DachRegion, InterviewStrictness, PaywallReason, PlanTier, Scenario, ScenarioCategory } from '../types.ts';

interface ScenarioHubProps {
  scenarios: Scenario[];
  selectedLevel: CefrLevel;
  onSelectLevel: (level: CefrLevel) => void;
  selectedStrictness: InterviewStrictness;
  onSelectStrictness: (strictness: InterviewStrictness) => void;
  selectedRegion: DachRegion;
  onSelectRegion: (region: DachRegion) => void;
  selectedCategory: 'Alle' | ScenarioCategory;
  onSelectCategory: (cat: 'Alle' | ScenarioCategory) => void;
  cvJobContext: string;
  onChangeCvJobContext: (val: string) => void;
  isFirstVisit: boolean;
  planTier: PlanTier;
  freeCustomPreviewUsed: boolean;
  onStartScenario: (scenario: Scenario) => void;
  onStartInstantDemo: () => void;
  onStartWarmupDrill: () => void;
  onOpenCustomModal: (preset?: 'interview' | 'travel') => void;
  onOpenPaywall: (reason: PaywallReason) => void;
}

const LEVELS: Array<{ id: CefrLevel; hint: string }> = [
  { id: 'A2', hint: 'Alltagsbasis' },
  { id: 'B1', hint: 'Selbstständig' },
  { id: 'B2', hint: 'Fließend & Beruf' },
  { id: 'C1', hint: 'Verhandlungssicher' },
];

const STRICTNESS_MODES: Array<{ id: InterviewStrictness; label: string; hint: string }> = [
  { id: 'friendly', label: 'Entspannt', hint: 'Warm & geduldig' },
  { id: 'standard', label: 'Standard', hint: 'Ausgewogen' },
  { id: 'challenging', label: 'Anspruchsvoll', hint: 'Direkt & kritisch' },
];

const DACH_REGIONS: Array<{ id: DachRegion; label: string; hint: string }> = [
  { id: 'munich', label: 'München', hint: 'Grüß Gott · Süddeutsch' },
  { id: 'hamburg', label: 'Hamburg', hint: 'Moin · Norddeutsch' },
  { id: 'vienna', label: 'Wien', hint: 'Grüß Gott · Österreich' },
  { id: 'zurich', label: 'Zürich', hint: 'Grüezi · Schweiz' },
];

const CATEGORIES: Array<'Alle' | ScenarioCategory> = [
  'Beruf & Interview',
  'Alltag & Reisen',
  'Behörden & Alltag',
  'Alle',
];

function FallbackIcon({ scenarioId }: { scenarioId: string }) {
  if (scenarioId.includes('ubahn')) return <TrainFront className="h-8 w-8 text-slate-400" />;
  if (scenarioId.includes('flight')) return <Plane className="h-8 w-8 text-slate-400" />;
  if (scenarioId.includes('job') || scenarioId.includes('hr') || scenarioId.includes('startup') || scenarioId.includes('contract')) {
    return <Briefcase className="h-8 w-8 text-slate-400" />;
  }
  if (scenarioId.includes('doctor')) return <Stethoscope className="h-8 w-8 text-slate-400" />;
  if (scenarioId.includes('buergeramt')) return <Building2 className="h-8 w-8 text-slate-400" />;
  return <MessageSquare className="h-8 w-8 text-slate-400" />;
}

function ScenarioImage({ scenario }: { scenario: Scenario }) {
  const [failed, setFailed] = useState(false);

  if (failed || !scenario.imagePath) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-100 via-slate-50 to-sky-50 p-6 text-center">
        <FallbackIcon scenarioId={scenario.id} />
        <span className="text-xs font-medium text-slate-500">{scenario.location}</span>
      </div>
    );
  }

  return (
    <img
      src={scenario.imagePath}
      alt={`${scenario.title} — ${scenario.location}`}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
    />
  );
}

export function ScenarioHub({
  scenarios,
  selectedLevel,
  onSelectLevel,
  selectedStrictness,
  onSelectStrictness,
  selectedRegion,
  onSelectRegion,
  selectedCategory,
  onSelectCategory,
  cvJobContext,
  onChangeCvJobContext,
  isFirstVisit,
  planTier,
  freeCustomPreviewUsed,
  onStartScenario,
  onStartInstantDemo,
  onStartWarmupDrill,
  onOpenCustomModal,
  onOpenPaywall,
}: ScenarioHubProps) {
  const [showCvDrawer, setShowCvDrawer] = useState(false);

  const filtered = scenarios.filter((s) =>
    selectedCategory === 'Alle' ? true : s.category === selectedCategory
  );

  const isInterviewFocus = selectedCategory === 'Beruf & Interview';

  return (
    <main className="mx-auto max-w-[1360px] px-6 py-10">
      <section className="border-b border-slate-200 pb-8">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-7">
            <p className="text-xs font-medium tracking-wide text-sky-700">
              {isInterviewFocus
                ? 'Video-Interview-Training für Expats in Deutschland'
                : 'Alltags- und Behördengespräche für Expats'}
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl [text-wrap:balance] max-w-2xl">
              {isInterviewFocus
                ? 'Vorstellungsgespräche mit Muttersprachlern sicher bestehen.'
                : 'Reale Situationen auf Deutsch frei und ohne Text meistern.'}
            </h1>
            <p className="mt-3 max-w-2xl text-base leading-relaxed text-slate-600">
              {isInterviewFocus
                ? 'Trainieren Sie echte Bewerbungsgespräche im realitätsnahen Video-Call — nach dem 4-Phasen-Erstgespräch mit optionaler Notizhilfe, ruhiger Sprechpause und HR-Debrief.'
                : 'Sprechen Sie direkt mit realen Gesprächspartnern über U-Bahn-Kontrollen, Flugumbuchungen, Arztbesuche, Wohnungen und Bürgeramt-Termine — ganz ohne Text.'}
            </p>
          </div>

          <div className="lg:col-span-5 flex flex-col gap-4 lg:items-end">
            <div className="w-full lg:w-auto">
              <div className="mb-1.5 flex items-center justify-between gap-4 text-xs text-slate-500">
                <span>Sprachniveau wählen (GER)</span>
                <span className="font-mono tabular-nums text-slate-700">
                  {LEVELS.find((l) => l.id === selectedLevel)?.hint}
                </span>
              </div>
              <div
                role="group"
                aria-label="Sprachniveau"
                className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1"
              >
                {LEVELS.map((lvl) => {
                  const active = selectedLevel === lvl.id;
                  return (
                    <button
                      key={lvl.id}
                      type="button"
                      onClick={() => onSelectLevel(lvl.id)}
                      className={`rounded-md px-3.5 py-2 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {lvl.id}
                    </button>
                  );
                })}
              </div>
            </div>
            {isInterviewFocus && (
              <>
                <div className="w-full lg:w-auto">
                  <div className="mb-1.5 flex items-center justify-between gap-4 text-xs text-slate-500">
                    <span>Interviewer-Stil</span>
                    <span className="text-slate-700">
                      {STRICTNESS_MODES.find((m) => m.id === selectedStrictness)?.hint}
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label="Interviewer-Stil"
                    className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1"
                  >
                    {STRICTNESS_MODES.map((mode) => {
                      const active = selectedStrictness === mode.id;
                      const locked = planTier === 'free' && mode.id === 'challenging';
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() =>
                            locked
                              ? onOpenPaywall('challenging_mode')
                              : onSelectStrictness(mode.id)
                          }
                          className={`inline-flex items-center justify-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-white text-slate-950 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {locked && <Lock className="h-3 w-3 text-slate-400" />}
                          <span>{mode.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="w-full lg:w-auto">
                  <div className="mb-1.5 flex items-center justify-between gap-4 text-xs text-slate-500">
                    <span>DACH-Region &amp; Tonfall</span>
                    <span className="text-slate-700">
                      {DACH_REGIONS.find((r) => r.id === selectedRegion)?.hint}
                    </span>
                  </div>
                  <div
                    role="group"
                    aria-label="DACH-Region"
                    className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1"
                  >
                    {DACH_REGIONS.map((reg) => {
                      const active = selectedRegion === reg.id;
                      return (
                        <button
                          key={reg.id}
                          type="button"
                          onClick={() => onSelectRegion(reg.id)}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active
                              ? 'bg-white text-slate-950 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {reg.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
          <div
            role="tablist"
            aria-label="Kategorien"
            className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
          >
            {CATEGORIES.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  role="tab"
                  aria-selected={active}
                  type="button"
                  onClick={() => onSelectCategory(cat)}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {isInterviewFocus && (
              <>
                <button
                  type="button"
                  onClick={() => setShowCvDrawer((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-300 hover:text-sky-800 transition-colors cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5 text-sky-700" />
                  <span>
                    {cvJobContext.trim()
                      ? 'Lebenslauf / Stelle hinterlegt'
                      : 'Lebenslauf / Stelle einfügen (optional)'}
                  </span>
                  {showCvDrawer ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenCustomModal('interview')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 transition-colors cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5 text-sky-700" />
                  <span>Aus Stellenanzeige generieren</span>
                </button>

                <button
                  type="button"
                  onClick={onStartWarmupDrill}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 transition-colors cursor-pointer"
                >
                  <Zap className="h-3.5 w-3.5 text-amber-600" />
                  <span>5-Minuten Warm-Up vor dem echten Call</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => onOpenCustomModal(isInterviewFocus ? 'interview' : 'travel')}
              className="inline-flex items-center gap-2 text-sm font-medium text-sky-700 hover:text-sky-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>
                {isInterviewFocus
                  ? 'Für eine bestimmte Stelle üben'
                  : 'Eigene Situation oder Jobrolle definieren'}
              </span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        {isInterviewFocus && showCvDrawer && (
          <div className="mt-5 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="hub-cv-context"
                className="text-xs font-medium text-slate-800"
              >
                Stichpunkte aus Lebenslauf oder Stellenanzeige (passt Rückfragen &amp; Vokabelhilfe automatisch an)
              </label>
              {cvJobContext.trim() && (
                <button
                  type="button"
                  onClick={() => onChangeCvJobContext('')}
                  className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Zurücksetzen
                </button>
              )}
            </div>
            {planTier === 'free' && freeCustomPreviewUsed && (
              <div className="mt-2.5 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span>Kostenlose Stellen- &amp; Lebenslauf-Anpassung bereits genutzt.</span>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenPaywall('custom_job')}
                  className="font-semibold text-amber-950 underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  Unbegrenzt freischalten
                </button>
              </div>
            )}
            <textarea
              id="hub-cv-context"
              rows={3}
              value={cvJobContext}
              onChange={(e) => onChangeCvJobContext(e.target.value)}
              placeholder="z. B. 5 Jahre Erfahrung im Produktmanagement (B2B SaaS), Umzug aus Spanien nach München, Lücke 2024 für Deutschkurs, Stellenfokus: Stakeholder-Kommunikation &amp; Agile…"
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
            />
          </div>
        )}
      </section>

      {isFirstVisit && (
        <section
          aria-label="Sofort-Demo"
          className="mt-8 rounded-2xl border border-sky-200 bg-gradient-to-r from-sky-50 via-white to-slate-50 p-6 sm:p-7"
        >
          <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-start gap-4">
              <img
                src="/src/assets/images/portrait_hr_klein_1796501679915.jpg"
                alt="Sabine Weber, Senior HR Partner"
                referrerPolicy="no-referrer"
                className="hidden sm:block h-16 w-16 rounded-xl object-cover border border-sky-200 shrink-0"
              />
              <div>
                <p className="text-xs font-semibold text-sky-800">
                  Ohne Anmeldung testen · 4 Minuten Live-Audio inklusive
                </p>
                <h2 className="mt-1 font-display text-xl font-semibold text-slate-950">
                  Kostenloses 4-Minuten-HR-Erstgespräch jetzt sofort testen
                </h2>
                <p className="mt-1 max-w-2xl text-sm text-slate-600">
                  Starten Sie direkt den Video-Call mit Sabine Weber (Senior HR Partner, München) — mit Tech-Check, Selbstvorstellung und direktem Sprachfeedback auf Niveau {selectedLevel}.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onStartInstantDemo}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-sky-700 px-5 py-3 text-sm font-medium text-white shadow-xs hover:bg-sky-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <PhoneCall className="h-4 w-4" />
              <span>Demo-Call mit Sabine starten</span>
            </button>
          </div>
        </section>
      )}

      <section className="mt-10">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((scenario) => (
            <article
              key={scenario.id}
              className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white transition-shadow duration-200 hover:shadow-md"
            >
              <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                <ScenarioImage scenario={scenario} />
              </div>

              <div className="flex flex-1 flex-col p-5">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                  <span>{scenario.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{scenario.recommendedLevels}</span>
                  <span aria-hidden="true">·</span>
                  <span>{scenario.register}</span>
                </div>

                <h2 className="mt-2 font-display text-lg font-semibold text-slate-950">
                  {scenario.title}
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">
                  {scenario.subtitle}
                </p>

                <div className="mt-4 border-t border-slate-100 pt-4 text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{scenario.partnerName}</span>
                  {scenario.secondaryPartnerName && (
                    <>
                      <span aria-hidden="true"> &amp; </span>
                      <span className="font-medium text-slate-700">{scenario.secondaryPartnerName}</span>
                    </>
                  )}
                  <span aria-hidden="true"> · </span>
                  <span>{scenario.location}</span>
                  {(scenario.isPanelMode || scenario.isNegotiation || scenario.screenShareEnabled) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-medium text-sky-700">
                      {scenario.isPanelMode && <span>Panel: HR + Fachleitung</span>}
                      {scenario.screenShareEnabled && <span>· Bildschirmfreigabe</span>}
                      {scenario.isNegotiation && <span>Live Deal-Meter</span>}
                    </div>
                  )}
                </div>

                <div className="mt-5">
                  <button
                    type="button"
                    onClick={() => onStartScenario(scenario)}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <span>Gespräch starten ({selectedLevel})</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </article>
          ))}

          <article className="flex flex-col justify-between rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-6">
            <div>
              <p className="text-xs text-slate-500">
                Individuelles Training · Alle Niveaus
              </p>
              <h2 className="mt-2 font-display text-lg font-semibold text-slate-950">
                Eigenes Szenario oder Job-Interview
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                Bereiten Sie sich gezielt auf Ihre echte Situation vor: z. B. ein Vorstellungsgespräch für Ihre Zielposition, eine ICE-Zugstörung oder ein Anruf bei der Ausländerbehörde.
              </p>

              <ul className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-xs text-slate-600">
                <li>01. Eigenes Thema oder Stellenausschreibung eingeben</li>
                <li>02. Sie-Form oder Du-Form flexibel wählen</li>
                <li>03. Sofortiges Grammatik- und Audio-Training</li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => onOpenCustomModal(isInterviewFocus ? 'interview' : 'travel')}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 hover:bg-slate-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Szenario erstellen</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </article>
        </div>
      </section>
    </main>
  );
}
