import { useState } from 'react';
import { Loader2, Lock, Sparkles, X } from 'lucide-react';
import type {
  InterviewStrictness,
  KeyPhrase,
  PaywallReason,
  PlanTier,
  Scenario,
  ScenarioCategory,
  ScenarioObjective,
} from '../types.ts';
import { authFetch } from '../utils/authClient.ts';

interface CustomScenarioModalProps {
  initialPreset?: 'interview' | 'travel';
  defaultStrictness?: InterviewStrictness;
  planTier: PlanTier;
  freeCustomPreviewUsed: boolean;
  onQuotaExhausted: (reason: PaywallReason) => void;
  onClose: () => void;
  onCreate: (scenario: Scenario) => void;
}

interface PrepareInterviewResponse {
  companyName: string;
  callerBadge: string;
  roleTitle: string;
  location: string;
  partnerName: string;
  partnerRole: string;
  topSkills: string[];
  objectives: ScenarioObjective[];
  briefing: string;
  starterPhrases: KeyPhrase[];
  strictness: InterviewStrictness;
  register: 'Sie-Form' | 'Du-Form';
}

const TEMPLATES = [
  {
    id: 'tpl-interview-tech',
    label: 'Software Engineering (München · Sie-Form)',
    title: 'Vorstellungsgespräch: Senior Software Engineer',
    category: 'Beruf & Interview' as ScenarioCategory,
    register: 'Sie-Form' as const,
    location: 'München · Fachabteilung',
    partnerName: 'Dr. Markus Hoffmann',
    partnerRole: 'Engineering Manager',
    details:
      'Bewerbung als Expat auf eine Stelle als Senior Software Engineer in München. Themen: Architektur-Entscheidung aus dem letzten Projekt, Zusammenarbeit auf Deutsch im Team, Umzug / Kündigungsfrist und Gehaltsvorstellung.',
  },
  {
    id: 'tpl-interview-pm',
    label: 'Produkt / Operations (Berlin · Du-Form)',
    title: 'Vorstellungsgespräch: Product & Operations Lead',
    category: 'Beruf & Interview' as ScenarioCategory,
    register: 'Du-Form' as const,
    location: 'Berlin-Kreuzberg · Scale-up',
    partnerName: 'Jonas Richter',
    partnerRole: 'Head of Product',
    details:
      'Kennenlerngespräch auf Deutsch für internationale Bewerber im Berliner Tech-Umfeld. Themen: Priorisierung bei knappen Ressourcen, direkte deutsche Feedbackkultur, Wechselgrund nach Deutschland.',
  },
  {
    id: 'tpl-interview-finance',
    label: 'Controlling / Consulting (Frankfurt · Sie-Form)',
    title: 'Vorstellungsgespräch: Business & Finance',
    category: 'Beruf & Interview' as ScenarioCategory,
    register: 'Sie-Form' as const,
    location: 'Frankfurt am Main · Corporate',
    partnerName: 'Frau Sandra Klein',
    partnerRole: 'Recruiting & Fachbereich',
    details:
      'Strukturiertes deutsches Bewerbungsgespräch für Expats im Bereich Finance / Consulting. Themen: Analytisches Fallbeispiel, Umgang mit engen Fristen, Reisebereitschaft und Bruttojahresgehalt.',
  },
  {
    id: 'tpl-ice',
    label: 'Deutsche Bahn: ICE-Anschluss verpasst',
    title: 'Deutsche Bahn: ICE-Anschluss verpasst',
    category: 'Alltag & Reisen' as ScenarioCategory,
    register: 'Sie-Form' as const,
    location: 'München Hauptbahnhof · DB Reisezentrum',
    partnerName: 'Herr Krüger',
    partnerRole: 'DB-Serviceberater',
    details:
      'Ihr ICE hat 55 Minuten Verspätung. Sie möchten die Zugbindung aufheben lassen, eine neue Sitzplatzreservierung bekommen und nach Fahrgastrechten / Erstattung fragen.',
  },
];

export function CustomScenarioModal({
  initialPreset = 'interview',
  defaultStrictness = 'standard',
  planTier,
  freeCustomPreviewUsed,
  onQuotaExhausted,
  onClose,
  onCreate,
}: CustomScenarioModalProps) {
  const defaultTemplate =
    initialPreset === 'travel' ? TEMPLATES[3] : TEMPLATES[0];

  const [title, setTitle] = useState(defaultTemplate.title);
  const [category, setCategory] = useState<ScenarioCategory>(defaultTemplate.category);
  const [register, setRegister] = useState<'Sie-Form' | 'Du-Form'>(
    defaultTemplate.register
  );
  const [strictness, setStrictness] = useState<InterviewStrictness>(defaultStrictness);
  const [location, setLocation] = useState(defaultTemplate.location);
  const [partnerName, setPartnerName] = useState(defaultTemplate.partnerName);
  const [partnerRole, setPartnerRole] = useState(defaultTemplate.partnerRole);
  const [details, setDetails] = useState(defaultTemplate.details);
  const [cvJobContext, setCvJobContext] = useState('');

  // Auto-parse job posting state
  const [rawJobPosting, setRawJobPosting] = useState('');
  const [isPreparing, setIsPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState<string | undefined>(undefined);
  const [callerBadge, setCallerBadge] = useState<string | undefined>(undefined);
  const [topSkills, setTopSkills] = useState<string[]>([]);
  const [extractedObjectives, setExtractedObjectives] = useState<ScenarioObjective[] | null>(
    null
  );
  const [extractedStarters, setExtractedStarters] = useState<KeyPhrase[] | null>(null);

  const applyTemplate = (tpl: (typeof TEMPLATES)[number]) => {
    setTitle(tpl.title);
    setCategory(tpl.category);
    setRegister(tpl.register);
    setLocation(tpl.location);
    setPartnerName(tpl.partnerName);
    setPartnerRole(tpl.partnerRole);
    setDetails(tpl.details);
    setCompanyName(undefined);
    setCallerBadge(undefined);
    setTopSkills([]);
    setExtractedObjectives(null);
    setExtractedStarters(null);
  };

  const handlePrepareFromPosting = async () => {
    if (planTier === 'free' && freeCustomPreviewUsed) {
      onQuotaExhausted('custom_job');
      return;
    }

    const cleaned = rawJobPosting.trim();
    if (cleaned.length < 20) {
      setPrepareError('Bitte fügen Sie mindestens 20 Zeichen der Stellenanzeige ein.');
      return;
    }

    setPrepareError(null);
    setIsPreparing(true);
    try {
      const res = await authFetch('/api/prepare-interview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawJobPosting: cleaned,
          rawCv: cvJobContext.trim(),
          register,
          strictness,
        }),
      });
      const data = (await res.json()) as PrepareInterviewResponse & { error?: string };
      if (res.status === 402) {
        onQuotaExhausted('quota_exhausted');
        throw new Error(data.error || 'Ihre Gesprächsminuten sind aufgebraucht.');
      }
      if (!res.ok) {
        throw new Error(data.error || 'Stellenanzeige konnte nicht analysiert werden.');
      }

      setCategory('Beruf & Interview');
      setTitle(data.roleTitle || title);
      setLocation(data.location || location);
      setPartnerName(data.partnerName || partnerName);
      setPartnerRole(data.partnerRole || partnerRole);
      setDetails(data.briefing || details);
      setCompanyName(data.companyName);
      setCallerBadge(data.callerBadge);
      setTopSkills(Array.isArray(data.topSkills) ? data.topSkills.slice(0, 3) : []);
      if (Array.isArray(data.objectives) && data.objectives.length > 0) {
        setExtractedObjectives(data.objectives.slice(0, 3));
      }
      if (Array.isArray(data.starterPhrases) && data.starterPhrases.length > 0) {
        setExtractedStarters(data.starterPhrases.slice(0, 3));
      }
      if (!cvJobContext.trim()) {
        setCvJobContext(
          `Unternehmen: ${data.companyName}\nRolle: ${data.roleTitle}\nSchlüsselkompetenzen: ${(data.topSkills || []).join(', ')}`
        );
      }
    } catch (err) {
      setPrepareError(
        err instanceof Error ? err.message : 'Analyse der Stellenanzeige fehlgeschlagen.'
      );
    } finally {
      setIsPreparing(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !details.trim()) return;

    if (category === 'Beruf & Interview' && planTier === 'free') {
      if (freeCustomPreviewUsed) {
        onQuotaExhausted('custom_job');
        return;
      }
      if (strictness === 'challenging') {
        onQuotaExhausted('challenging_mode');
        return;
      }
    }

    const customScenario: Scenario = {
      id: `custom-${Date.now()}`,
      title: title.trim(),
      subtitle: details.trim().slice(0, 95) + (details.trim().length > 95 ? '...' : ''),
      category,
      recommendedLevels: 'A2–C1',
      register,
      strictness: category === 'Beruf & Interview' ? strictness : 'standard',
      location: location.trim() || 'Deutschland',
      partnerName: partnerName.trim() || 'Gesprächspartner/in',
      partnerRole: partnerRole.trim() || 'Ansprechperson',
      voiceName: category === 'Beruf & Interview' ? 'Fenrir' : 'Kore',
      voiceStyle: `Natural native German speaker acting as ${partnerRole.trim() || 'conversation partner'}`,
      imagePath:
        category === 'Beruf & Interview'
          ? '/src/assets/images/scenario_job_interview_1796501097511.jpg'
          : '/src/assets/images/scenario_frankfurt_airport_1796501097080.jpg',
      portraitPath:
        category === 'Beruf & Interview'
          ? '/src/assets/images/portrait_hoffmann_1796501470257.jpg'
          : '/src/assets/images/portrait_lindner_1796501469544.jpg',
      faceLandmarks:
        category === 'Beruf & Interview'
          ? {
              leftEye: { x: 0.500, y: 0.355 },
              rightEye: { x: 0.565, y: 0.355 },
              mouth: { x: 0.533, y: 0.435, width: 0.065 },
              chinY: 0.490,
              zoom: 1.28,
            }
          : {
              leftEye: { x: 0.445, y: 0.405 },
              rightEye: { x: 0.505, y: 0.405 },
              mouth: { x: 0.475, y: 0.470, width: 0.060 },
              chinY: 0.515,
              zoom: 1.38,
            },
      briefing: details.trim(),
      customContext: details.trim(),
      cvJobContext: cvJobContext.trim() || undefined,
      companyName: companyName?.trim() || undefined,
      callerBadge: callerBadge?.trim() || undefined,
      topSkills: topSkills.length > 0 ? topSkills : undefined,
      isCustom: true,
      objectives:
        extractedObjectives && extractedObjectives.length > 0
          ? extractedObjectives
          : [
              { id: 'custom-1', label: 'Das Anliegen klar und im passenden Register erklären' },
              { id: 'custom-2', label: 'Auf Rückfragen präzise und natürlich reagieren' },
              { id: 'custom-3', label: 'Eine konkrete Lösung oder Vereinbarung erreichen' },
            ],
      starterPhrases:
        extractedStarters && extractedStarters.length > 0
          ? extractedStarters
          : [
              {
                german:
                  register === 'Sie-Form'
                    ? 'Ja, ich kann Sie gut hören und sehen — vielen Dank für die Einladung.'
                    : 'Ja, ich hör und seh dich gut — danke für die Einladung!',
                english: 'Yes, I can hear and see you clearly — thank you for the invitation.',
              },
              {
                german:
                  register === 'Sie-Form'
                    ? 'In meiner letzten Position war ich hauptsächlich verantwortlich für...'
                    : 'In meinem letzten Projekt war ich verantwortlich für...',
                english: 'In my last role/project I was mainly responsible for...',
              },
            ],
    };

    onCreate(customScenario);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2
              id="custom-modal-title"
              className="font-display text-xl font-semibold text-slate-950"
            >
              Eigenes Interview oder Szenario festlegen
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Fügen Sie eine echte Stellenanzeige ein oder wählen Sie eine Vorlage mit passendem Gesprächsstil.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Schließen"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4">
          <span className="text-xs font-medium text-slate-500">Schnellvorlagen</span>
          <div className="mt-2 flex flex-wrap gap-2">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyTemplate(tpl)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-900 transition-colors cursor-pointer"
              >
                {tpl.label}
              </button>
            ))}
          </div>
        </div>

        {category === 'Beruf & Interview' && (
          <div className="mt-5 rounded-xl border border-sky-200 bg-sky-50/50 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-950">
                <Sparkles className="h-3.5 w-3.5 text-sky-700" />
                <span>Aus Stellenanzeige &amp; Lebenslauf automatisch vorbereiten</span>
              </span>
              {callerBadge && (
                <span className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-sky-800 border border-sky-200">
                  {callerBadge}
                </span>
              )}
            </div>
            {planTier === 'free' && freeCustomPreviewUsed && (
              <div className="mt-2.5 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span>Kostenlose Stellenanzeigen-Vorschau bereits genutzt.</span>
                </span>
                <button
                  type="button"
                  onClick={() => onQuotaExhausted('custom_job')}
                  className="font-semibold text-amber-950 underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  Unbegrenzt freischalten
                </button>
              </div>
            )}
            <textarea
              rows={3}
              value={rawJobPosting}
              onChange={(e) => setRawJobPosting(e.target.value)}
              placeholder="Fügen Sie hier die gesamte Stellenanzeige ein (z. B. Firmenname, Aufgaben, Anforderungen)… Zielunternehmen, 3 Kernkompetenzen und 3 Interviewziele werden automatisch erkannt."
              className="mt-2.5 w-full rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
            />
            {prepareError && (
              <p className="mt-1.5 text-xs text-rose-700">{prepareError}</p>
            )}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {topSkills.map((skill, idx) => (
                  <span
                    key={idx}
                    className="rounded border border-sky-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                  >
                    {skill}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={handlePrepareFromPosting}
                disabled={isPreparing || rawJobPosting.trim().length < 20}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-45 cursor-pointer"
              >
                {isPreparing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>{isPreparing ? 'Analysiere…' : 'Interview-Setup erstellen'}</span>
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="custom-title"
                className="block text-xs font-medium text-slate-700"
              >
                Zielposition / Titel
              </label>
              <input
                id="custom-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
                placeholder="z. B. Vorstellungsgespräch Produktmanagement"
              />
            </div>

            <div>
              <label
                htmlFor="custom-location"
                className="block text-xs font-medium text-slate-700"
              >
                Stadt / Kontext
              </label>
              <input
                id="custom-location"
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
                placeholder="z. B. Hamburg · Tech-Unternehmen"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="custom-category"
                className="block text-xs font-medium text-slate-700"
              >
                Kategorie
              </label>
              <select
                id="custom-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as ScenarioCategory)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
              >
                <option value="Beruf & Interview">Beruf &amp; Interview</option>
                <option value="Alltag & Reisen">Alltag &amp; Reisen</option>
                <option value="Behörden & Alltag">Behörden &amp; Alltag</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="custom-register"
                className="block text-xs font-medium text-slate-700"
              >
                Anrede / Register
              </label>
              <select
                id="custom-register"
                value={register}
                onChange={(e) => setRegister(e.target.value as 'Sie-Form' | 'Du-Form')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
              >
                <option value="Sie-Form">Sie-Form (formell)</option>
                <option value="Du-Form">Du-Form (Startup / Team)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="custom-partner"
                className="block text-xs font-medium text-slate-700"
              >
                Gesprächspartner/in
              </label>
              <input
                id="custom-partner"
                type="text"
                value={partnerName}
                onChange={(e) => setPartnerName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="custom-role"
                className="block text-xs font-medium text-slate-700"
              >
                Rolle des Interviewers / Gegenübers
              </label>
              <input
                id="custom-role"
                type="text"
                value={partnerRole}
                onChange={(e) => setPartnerRole(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
                placeholder="z. B. Personalreferentin / Abteilungsleiter"
              />
            </div>

            {category === 'Beruf & Interview' && (
              <div>
                <label
                  htmlFor="custom-strictness"
                  className="block text-xs font-medium text-slate-700"
                >
                  Interviewer-Stil
                </label>
                <select
                  id="custom-strictness"
                  value={strictness}
                  onChange={(e) => {
                    const nextVal = e.target.value as InterviewStrictness;
                    if (planTier === 'free' && nextVal === 'challenging') {
                      onQuotaExhausted('challenging_mode');
                      return;
                    }
                    setStrictness(nextVal);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
                >
                  <option value="friendly">Entspannt (warm &amp; geduldig)</option>
                  <option value="standard">Standard (strukturiert)</option>
                  <option value="challenging">
                    {planTier === 'free'
                      ? 'Anspruchsvoll (Relocation / Career Pro)'
                      : 'Anspruchsvoll (direkt & kritisch)'}
                  </option>
                </select>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="custom-details"
              className="block text-xs font-medium text-slate-700"
            >
              Stellenprofil, Erfahrung &amp; Schwerpunkte
            </label>
            <textarea
              id="custom-details"
              rows={3}
              required
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
              placeholder="Beschreiben Sie Ihre Zielrolle, Jahre an Erfahrung, Visum/Umzug oder spezielle Themen, die der deutsche Interviewer fragen soll…"
            />
          </div>

          {category === 'Beruf & Interview' && (
            <div>
              <label
                htmlFor="custom-cv-context"
                className="block text-xs font-medium text-slate-700"
              >
                Lebenslauf oder Stichpunkte (optional)
              </label>
              <textarea
                id="custom-cv-context"
                rows={3}
                value={cvJobContext}
                onChange={(e) => setCvJobContext(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
                placeholder="Fügen Sie Stichpunkte aus Ihrem Lebenslauf oder Projektbeispiele ein (für maßgeschneiderte Rückfragen &amp; Notiz-Vokabular im Gespräch)…"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-700 px-5 py-2 text-sm font-medium text-white hover:bg-sky-800 cursor-pointer"
            >
              Gespräch starten
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
