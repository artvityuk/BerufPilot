import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  ClipboardCheck,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Send,
  Users,
} from 'lucide-react';
import type {
  CefrLevel,
  CoachAssignment,
  CoachPromoCode,
  SavedSession,
} from '../types.ts';
import { authFetch, syncAuthQuota } from '../utils/authClient.ts';

interface CoachPortalViewProps {
  savedSessions: SavedSession[];
  onLaunchAssignedScenario: (assignment: CoachAssignment) => void;
  onQuotaSynced: () => void;
  onOpenPaywall: () => void;
}

export function CoachPortalView({
  savedSessions,
  onLaunchAssignedScenario,
  onQuotaSynced,
  onOpenPaywall,
}: CoachPortalViewProps) {
  const [promos, setPromos] = useState<CoachPromoCode[]>([]);
  const [assignments, setAssignments] = useState<CoachAssignment[]>([]);
  const [isCoachAuthorized, setIsCoachAuthorized] = useState(false);
  const [coachAdminKey, setCoachAdminKey] = useState('');
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Mint 10-seat promo code state
  const [coachOrg, setCoachOrg] = useState('');
  const [promoTier, setPromoTier] = useState<'relocation' | 'career_pro'>('career_pro');
  const [mintingCode, setMintingCode] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Redeem code state
  const [redeemInput, setRedeemInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemFeedback, setRedeemFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Assign custom scenario state
  const [clientName, setClientName] = useState('');
  const [scenarioTitle, setScenarioTitle] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [level, setLevel] = useState<CefrLevel>('B1');
  const [register, setRegister] = useState<'Sie-Form' | 'Du-Form'>('Sie-Form');
  const [customContext, setCustomContext] = useState('');
  const [creatingAssignment, setCreatingAssignment] = useState(false);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);

  const buildCoachHeaders = useCallback(
    (withJson = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (withJson) {
        headers['Content-Type'] = 'application/json';
      }
      if (coachAdminKey.trim()) {
        headers['x-coach-admin-key'] = coachAdminKey.trim();
      }
      return headers;
    },
    [coachAdminKey]
  );

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const res = await authFetch('/api/coach/overview', {
        headers: buildCoachHeaders(false),
      });
      const data = (await res.json()) as {
        promos?: CoachPromoCode[];
        assignments?: CoachAssignment[];
        isCoachAuthorized?: boolean;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Coach-Daten konnten nicht geladen werden.');
      }
      setPromos(Array.isArray(data.promos) ? data.promos : []);
      setAssignments(Array.isArray(data.assignments) ? data.assignments : []);
      setIsCoachAuthorized(Boolean(data.isCoachAuthorized));
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : 'Verbindung zum Coach-Portal fehlgeschlagen.'
      );
    } finally {
      setLoadingOverview(false);
    }
  }, [buildCoachHeaders]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleMintCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setMintError(null);
    if (coachOrg.trim().length < 2) {
      setMintError('Bitte Namen der Agentur oder Sprachschule eingeben.');
      return;
    }
    setMintingCode(true);
    try {
      const res = await authFetch('/api/coach/codes', {
        method: 'POST',
        headers: buildCoachHeaders(true),
        body: JSON.stringify({ coachOrg: coachOrg.trim(), planTier: promoTier }),
      });
      const data = (await res.json()) as { promo?: CoachPromoCode; error?: string };
      if (!res.ok || !data.promo) {
        throw new Error(data.error || 'Teamcode konnte nicht erstellt werden.');
      }
      setPromos((prev) => [data.promo!, ...prev]);
      setCoachOrg('');
      setRedeemInput(data.promo.code);
    } catch (err) {
      setMintError(err instanceof Error ? err.message : 'Fehler beim Generieren.');
    } finally {
      setMintingCode(false);
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => {
        setCopiedCode((curr) => (curr === code ? null : curr));
      }, 1800);
    } catch {
      setRedeemInput(code);
    }
  };

  const handleRedeemCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setRedeemFeedback(null);
    const cleaned = redeemInput.trim().toUpperCase();
    if (!cleaned) {
      setRedeemFeedback({ ok: false, message: 'Bitte einen gültigen Teamcode eingeben.' });
      return;
    }
    setRedeeming(true);
    try {
      const res = await authFetch('/api/coach/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: cleaned }),
      });
      const data = (await res.json()) as {
        redeemed?: boolean;
        coachOrg?: string;
        planTier?: string;
        remainingSeconds?: number;
        seatsRemaining?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Code konnte nicht eingelöst werden.');
      }
      await syncAuthQuota();
      onQuotaSynced();
      await loadOverview();
      const mins = Math.round((data.remainingSeconds ?? 0) / 60);
      setRedeemFeedback({
        ok: true,
        message: `Kontingent von „${data.coachOrg}“ aktiviert (${
          data.planTier === 'career_pro' ? 'Career Pro' : 'Relocation'
        } · ${mins} Min. verfügbar · noch ${data.seatsRemaining} Plätze frei).`,
      });
      setRedeemInput('');
    } catch (err) {
      setRedeemFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Einlösung fehlgeschlagen.',
      });
    } finally {
      setRedeeming(false);
    }
  };

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssignmentError(null);
    if (!clientName.trim() || !scenarioTitle.trim()) {
      setAssignmentError('Bitte Klientennamen und Szenario-Titel angeben.');
      return;
    }
    setCreatingAssignment(true);
    try {
      const res = await authFetch('/api/coach/assignments', {
        method: 'POST',
        headers: buildCoachHeaders(true),
        body: JSON.stringify({
          clientName: clientName.trim(),
          scenarioTitle: scenarioTitle.trim(),
          companyName: companyName.trim() || undefined,
          level,
          register,
          customContext: customContext.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { assignment?: CoachAssignment; error?: string };
      if (!res.ok || !data.assignment) {
        throw new Error(data.error || 'Zuweisung konnte nicht gespeichert werden.');
      }
      setAssignments((prev) => [data.assignment!, ...prev]);
      setClientName('');
      setScenarioTitle('');
      setCompanyName('');
      setCustomContext('');
    } catch (err) {
      setAssignmentError(err instanceof Error ? err.message : 'Zuweisung fehlgeschlagen.');
    } finally {
      setCreatingAssignment(false);
    }
  };

  const interviewSessions = savedSessions.filter((s) => s.evaluation);

  return (
    <main className="mx-auto max-w-[1360px] px-6 py-10 space-y-10">
      <section className="border-b border-slate-200 pb-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium tracking-wide text-sky-700">
              B2B · Relocation-Agenturen &amp; Sprachschulen
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-slate-950">
              Coach-Portal &amp; Team-Kontingente
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
              Erstellen Sie 10-Platz-Teamcodes für Expats, weisen Sie passgenaue Interview-Übungen zu und prüfen Sie die internen HR-Komitee-Urteile Ihrer Klienten.
            </p>
          </div>

          {!isCoachAuthorized && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
              <input
                type="password"
                value={coachAdminKey}
                onChange={(e) => setCoachAdminKey(e.target.value)}
                placeholder="Coach-Admin-Schlüssel (optional)"
                aria-label="Coach-Admin-Schlüssel"
                className="w-52 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void loadOverview()}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
              >
                Prüfen
              </button>
            </div>
          )}
        </div>
      </section>

      {overviewError && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {overviewError}
        </div>
      )}

      {/* Row 1: Team Promo Codes (Mint 10-seat batch) & Redeem Code */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-sky-700" />
              <h2 className="font-display text-lg font-semibold text-slate-950">
                10-Platz-Teamcode generieren
              </h2>
            </div>
            {!isCoachAuthorized && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                <Lock className="h-3 w-3" />
                <span>Career Pro / Admin</span>
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Für Sprachkurse, Karriere-Coaches und Onboarding-Teams im DACH-Raum.
          </p>

          {!isCoachAuthorized && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-950">
              <span>
                Das Erstellen von 10er-Kontingenten erfordert Career Pro oder einen Coach-Admin-Schlüssel.
              </span>
              <button
                type="button"
                onClick={onOpenPaywall}
                className="font-semibold text-sky-800 underline cursor-pointer whitespace-nowrap shrink-0"
              >
                Career Pro freischalten
              </button>
            </div>
          )}

          <form onSubmit={handleMintCode} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-12">
            <input
              type="text"
              value={coachOrg}
              onChange={(e) => setCoachOrg(e.target.value)}
              placeholder="z. B. ExpatRelocate München oder Sprachschule Nord"
              className="sm:col-span-6 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
            />
            <select
              value={promoTier}
              onChange={(e) =>
                setPromoTier(e.target.value === 'relocation' ? 'relocation' : 'career_pro')
              }
              aria-label="Tarifpaket"
              className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-sky-700 focus:outline-none"
            >
              <option value="career_pro">Career Pro (150 Min.)</option>
              <option value="relocation">Relocation (60 Min.)</option>
            </select>
            <button
              type="submit"
              disabled={mintingCode}
              className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              {mintingCode ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>Code erstellen</span>
            </button>
          </form>

          {mintError && <p className="mt-2 text-xs text-rose-700">{mintError}</p>}

          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-700">
              <span>Aktive Team-Kontingente</span>
              {loadingOverview && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
            </div>

            {promos.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">
                {isCoachAuthorized
                  ? 'Noch kein Teamcode erstellt. Generieren Sie oben ein 10er-Kontingent für Ihre Organisation.'
                  : 'Aktive Teamcodes sind nur für autorisierte Coaches oder Career-Pro-Konten sichtbar.'}
              </p>
            ) : (
              <div className="mt-3 space-y-2.5 max-h-60 overflow-y-auto">
                {promos.map((promo) => (
                  <div
                    key={promo.code}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-950">
                          {promo.code}
                        </span>
                        <span className="text-[11px] font-medium text-sky-700">
                          {promo.planTier === 'career_pro' ? 'Career Pro' : 'Relocation'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {promo.coachOrg} ·{' '}
                        <span className="font-mono tabular-nums">
                          {promo.seatsRemaining}/{promo.seatsTotal} Plätze frei
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopyCode(promo.code)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        {copiedCode === promo.code ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            <span>Kopiert</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Kopieren</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRedeemInput(promo.code)}
                        className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 cursor-pointer"
                      >
                        Übernehmen
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-sky-700" />
              <h2 className="font-display text-lg font-semibold text-slate-950">
                Team- / Coach-Code einlösen
              </h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Lösen Sie einen Agentur- oder Schulcode ein, um sofort 60 bzw. 150 Gesprächsminuten sowie Panel-Modus &amp; Grammatik-Insights freizuschalten.
            </p>

            <form onSubmit={handleRedeemCode} className="mt-4 space-y-3">
              <input
                type="text"
                value={redeemInput}
                onChange={(e) => setRedeemInput(e.target.value)}
                placeholder="z. B. DACH-A1B2C3-10"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 font-mono text-xs uppercase text-slate-900 placeholder:normal-case placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
              />
              <button
                type="submit"
                disabled={redeeming}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {redeeming ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>Kontingent jetzt aktivieren</span>
              </button>
            </form>

            {redeemFeedback && (
              <div
                className={`mt-4 rounded-lg border px-3.5 py-2.5 text-xs ${
                  redeemFeedback.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                {redeemFeedback.message}
              </div>
            )}
          </div>

          <div className="mt-6 border-t border-slate-100 pt-4 text-[11px] text-slate-500">
            Tipp: Nach Einlösung aktualisiert sich Ihr Minutenguthaben oben rechts automatisch auf Relocation oder Career Pro.
          </div>
        </div>
      </section>

      {/* Row 2: Assign Custom Scenario & Client Evaluations */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-sky-700" />
            <h2 className="font-display text-lg font-semibold text-slate-950">
              Szenario an Klienten zuweisen
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Bereiten Sie konkrete Arbeitgeber-Gespräche vor, die Ihr Klient direkt starten kann.
          </p>

          <form onSubmit={handleCreateAssignment} className="mt-4 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="text"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Klientenname (z. B. Ana García)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
              />
              <input
                type="text"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="Zielunternehmen (optional)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <input
                type="text"
                value={scenarioTitle}
                onChange={(e) => setScenarioTitle(e.target.value)}
                placeholder="Gesprächstitel (z. B. Produktmanager-Erstgespräch)"
                className="sm:col-span-6 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
              />
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value as CefrLevel)}
                aria-label="Zielniveau"
                className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-sky-700 focus:outline-none"
              >
                <option value="A2">GER A2</option>
                <option value="B1">GER B1</option>
                <option value="B2">GER B2</option>
                <option value="C1">GER C1</option>
              </select>
              <select
                value={register}
                onChange={(e) =>
                  setRegister(e.target.value === 'Du-Form' ? 'Du-Form' : 'Sie-Form')
                }
                aria-label="Anrede"
                className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-sky-700 focus:outline-none"
              >
                <option value="Sie-Form">Sie-Form</option>
                <option value="Du-Form">Du-Form</option>
              </select>
            </div>

            <textarea
              rows={2}
              value={customContext}
              onChange={(e) => setCustomContext(e.target.value)}
              placeholder="Coach-Briefing / Schwerpunkte (z. B. Lücke 2024 souverän erklären, Gehaltsrahmen 75.000 €)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none"
            />

            {assignmentError && <p className="text-xs text-rose-700">{assignmentError}</p>}

            <button
              type="submit"
              disabled={creatingAssignment}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {creatingAssignment ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>Aufgabe zuweisen</span>
            </button>
          </form>

          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-xs font-medium text-slate-700">Zugewiesene Übungen</h3>
            {assignments.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">Noch keine Klienten-Aufgaben angelegt.</p>
            ) : (
              <div className="mt-3 space-y-2.5 max-h-64 overflow-y-auto">
                {assignments.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {item.clientName} — {item.scenarioTitle}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {item.companyName ? `${item.companyName} · ` : ''}
                        GER {item.level} · {item.register}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onLaunchAssignedScenario(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-900 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-900 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <span>Jetzt üben</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-sky-700" />
            <h2 className="font-display text-lg font-semibold text-slate-950">
              Auswertungen &amp; HR-Komitee-Urteile
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Gespeicherte Simulationen mit eingestuftem GER-Niveau und internem Recruiter-Vermerk.
          </p>

          {interviewSessions.length === 0 ? (
            <div className="mt-6 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-6 text-center text-xs text-slate-500">
              Noch keine abgeschlossenen Interviews mit HR-Debrief auf diesem Gerät. Sobald ein Gespräch beendet wird, erscheint hier das Komitee-Urteil.
            </div>
          ) : (
            <div className="mt-4 space-y-3 max-h-[430px] overflow-y-auto">
              {interviewSessions.slice(0, 10).map((session) => {
                const verdict = session.evaluation?.hiringVerdict;
                return (
                  <div
                    key={session.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-slate-950">
                          {session.scenarioTitle}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {new Date(session.timestamp).toLocaleDateString('de-DE')} · Ziel {session.level} · Geschätzt{' '}
                          <span className="font-mono font-semibold text-slate-800">
                            {session.evaluation?.estimatedCefr}
                          </span>
                        </p>
                      </div>
                      {verdict && (
                        <span
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                            verdict.status === 'Einladung zur 2. Runde'
                              ? 'bg-emerald-100 text-emerald-900'
                              : verdict.status.startsWith('Wackelkandidat')
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-rose-100 text-rose-900'
                          }`}
                        >
                          {verdict.status}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-slate-700">
                      {verdict?.recruiterNote || session.evaluation?.summary}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
