import { useState } from 'react';
import { X } from 'lucide-react';
import type { Scenario, ScenarioCategory } from '../types.ts';

interface CustomScenarioModalProps {
  initialPreset?: 'interview' | 'travel';
  onClose: () => void;
  onCreate: (scenario: Scenario) => void;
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
  const [location, setLocation] = useState(defaultTemplate.location);
  const [partnerName, setPartnerName] = useState(defaultTemplate.partnerName);
  const [partnerRole, setPartnerRole] = useState(defaultTemplate.partnerRole);
  const [details, setDetails] = useState(defaultTemplate.details);
  const [cvJobContext, setCvJobContext] = useState('');

  const applyTemplate = (tpl: (typeof TEMPLATES)[number]) => {
    setTitle(tpl.title);
    setCategory(tpl.category);
    setRegister(tpl.register);
    setLocation(tpl.location);
    setPartnerName(tpl.partnerName);
    setPartnerRole(tpl.partnerRole);
    setDetails(tpl.details);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !details.trim()) return;

    const customScenario: Scenario = {
      id: `custom-${Date.now()}`,
      title: title.trim(),
      subtitle: details.trim().slice(0, 95) + (details.trim().length > 95 ? '...' : ''),
      category,
      recommendedLevels: 'A2–C1',
      register,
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
      isCustom: true,
      objectives: [
        { id: 'custom-1', label: 'Das Anliegen klar und im passenden Register erklären' },
        { id: 'custom-2', label: 'Auf Rückfragen präzise und natürlich reagieren' },
        { id: 'custom-3', label: 'Eine konkrete Lösung oder Vereinbarung erreichen' },
      ],
      starterPhrases: [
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
              Wählen Sie eine Vorlage oder tragen Sie Ihre Zielposition, Branche und Schwerpunkte ein.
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
                <option value="Beruf & Interview">Beruf & Interview</option>
                <option value="Alltag & Reisen">Alltag & Reisen</option>
                <option value="Behörden & Alltag">Behörden & Alltag</option>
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
                Lebenslauf oder Stellenanzeige (optional)
              </label>
              <textarea
                id="custom-cv-context"
                rows={3}
                value={cvJobContext}
                onChange={(e) => setCvJobContext(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-sky-700 focus:outline-none"
                placeholder="Fügen Sie Stichpunkte aus Ihrem Lebenslauf oder der Stellenanzeige ein (für maßgeschneiderte Rückfragen &amp; Notiz-Vokabular im Gespräch)…"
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
