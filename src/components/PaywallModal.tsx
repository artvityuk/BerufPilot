import { useState } from 'react';
import { ArrowRight, Check, Clock, Loader2, Lock, X } from 'lucide-react';
import type { PaywallReason, PlanTier } from '../types.ts';
import { authFetch } from '../utils/authClient.ts';

interface PaywallModalProps {
  reason: PaywallReason;
  remainingSeconds: number;
  planTier: PlanTier;
  onClose: () => void;
}

function formatRemaining(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60)
    .toString()
    .padStart(2, '0');
  const s = (Math.max(0, seconds) % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function getReasonCopy(reason: PaywallReason): { title: string; subtitle: string } {
  switch (reason) {
    case 'quota_exhausted':
      return {
        title: 'Ihre kostenlosen Gesprächsminuten sind aufgebraucht',
        subtitle:
          'Laden Sie Gesprächszeit auf, um das Live-Interview direkt fortzusetzen und Ihre vollständige Auswertung freizuschalten.',
      };
    case 'custom_job':
      return {
        title: 'Weitere Stellenanzeigen & CV-Interviews freischalten',
        subtitle:
          'Ihre kostenlose Test-Vorschau für eigene Stellenanzeigen wurde genutzt. Schalten Sie unbegrenzte Job-Imports und 60–150 Minuten Live-Training frei.',
      };
    case 'challenging_mode':
      return {
        title: 'Anspruchsvoller Corporate-Modus (Frankfurt HR)',
        subtitle:
          'Trainieren Sie harte Rückfragen zu Gehalt, Lebenslauf-Lücken und Kündigungsfristen im anspruchsvollen Interviewer-Modus.',
      };
    case 'panel_mode':
      return {
        title: 'Panel-Interview & Bildschirmfreigabe freischalten',
        subtitle:
          'Trainieren Sie 2.-Runde-Entscheidergespräche mit HR + Fachleitung sowie geteilten Fallstudien und Shadow-Aussprache-Checks.',
      };
    case 'debrief_locked':
      return {
        title: 'Vollständige Grammatik- & Register-Analyse freischalten',
        subtitle:
          'Ihr Gesprächsprotokoll wurde gespeichert. Schalten Sie detaillierte Hauptsatz-/Nebensatz-Korrekturen, Sie/du-Checks und Muttersprachler-Upgrades frei.',
      };
    case 'top_up':
    default:
      return {
        title: 'Gesprächsminuten & Pro-Funktionen aufladen',
        subtitle:
          'Trainieren Sie reale deutsche HR-Erstgespräche und Gehaltsverhandlungen mit Live-Audio, Stellenanzeigen-Import und HR-Debrief.',
      };
  }
}

export function PaywallModal({
  reason,
  remainingSeconds,
  planTier,
  onClose,
}: PaywallModalProps) {
  const [loadingPlan, setLoadingPlan] = useState<'relocation' | 'career_pro' | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const copy = getReasonCopy(reason);

  const handleCheckout = async (selectedPlan: 'relocation' | 'career_pro') => {
    setCheckoutError(null);
    setLoadingPlan(selectedPlan);
    try {
      const res = await authFetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planTier: selectedPlan }),
      });
      const data = (await res.json()) as { checkoutUrl?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Checkout konnte nicht gestartet werden.');
      }
      if (data.checkoutUrl && data.checkoutUrl.startsWith('https://')) {
        window.location.assign(data.checkoutUrl);
      } else {
        throw new Error('Ungültige Weiterleitungs-URL vom Zahlungsanbieter.');
      }
    } catch (err) {
      setCheckoutError(
        err instanceof Error ? err.message : 'Verbindung zu Stripe fehlgeschlagen.'
      );
    } finally {
      setLoadingPlan(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="paywall-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-5">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-sky-700">
              <Lock className="h-3.5 w-3.5" />
              <span>BerufPilot Pass</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-mono tabular-nums text-slate-600">
                <Clock className="h-3 w-3" />
                Restzeit: {formatRemaining(remainingSeconds)} (
                {planTier === 'free'
                  ? 'Free'
                  : planTier === 'career_pro'
                    ? 'Career Pro'
                    : 'Relocation'}
                )
              </span>
            </div>
            <h2
              id="paywall-modal-title"
              className="mt-2 font-display text-2xl font-semibold tracking-tight text-slate-950 [text-wrap:balance]"
            >
              {copy.title}
            </h2>
            <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
              {copy.subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Modal schließen"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
          <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-6">
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-display text-lg font-semibold text-slate-950">
                  Relocation Pass
                </h3>
                <span className="font-mono text-2xl font-bold tabular-nums text-slate-950">
                  $14.99
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Einmalzahlung · 60 Minuten Live-Gesprächszeit
              </p>

              <ul className="mt-5 space-y-2.5 border-t border-slate-200 pt-4 text-xs text-slate-700">
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>+60 Minuten echtes Deutsch-Audio-Training (ca. 10–12 Interviews)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>Unbegrenzter Stellenanzeigen-Import &amp; Lebenslauf-Abgleich</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>Vollständiges HR-Debrief inkl. Satzbau- &amp; Register-Audit</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>Alle Interviewer-Stile (inkl. Anspruchsvoll)</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => handleCheckout('relocation')}
              disabled={loadingPlan !== null}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {loadingPlan === 'relocation' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <span>Relocation Pass wählen</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-sky-700 bg-white p-6 shadow-sm">
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <span className="text-[11px] font-semibold text-sky-700">
                    Beliebt für Bewerbungsphasen
                  </span>
                  <h3 className="font-display text-lg font-semibold text-slate-950">
                    Career Pro
                  </h3>
                </div>
                <span className="font-mono text-2xl font-bold tabular-nums text-slate-950">
                  $24.99
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Einmalzahlung · 150 Minuten Live-Gesprächszeit
              </p>

              <ul className="mt-5 space-y-2.5 border-t border-slate-200 pt-4 text-xs text-slate-700">
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>+150 Minuten Live-Audio-Training (ca. 25–30 volle Gespräche)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>Panel-Interview (HR + Fachleitung) &amp; Fallstudien-Bildschirmfreigabe</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>Unbegrenzte Muttersprachler-Upgrades &amp; Shadow-Sprechchecks</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                  <span>Direkte Übernahme neuer Redemittel in Ihr Wortschatz-Deck</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => handleCheckout('career_pro')}
              disabled={loadingPlan !== null}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {loadingPlan === 'career_pro' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <span>Career Pro wählen</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>
        </div>

        {checkoutError && (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
            {checkoutError}
          </div>
        )}

        <div className="mt-5 flex items-center justify-between gap-4 border-t border-slate-100 pt-4 text-xs text-slate-500">
          <span>Sichere Zahlungsabwicklung über Stripe · Keine automatische Verlängerung</span>
          <button
            type="button"
            onClick={onClose}
            className="font-medium text-slate-700 hover:text-slate-950 cursor-pointer whitespace-nowrap shrink-0"
          >
            Später fortfahren
          </button>
        </div>
      </div>
    </div>
  );
}
