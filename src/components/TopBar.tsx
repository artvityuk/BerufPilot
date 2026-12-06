import { Clock } from 'lucide-react';
import type { PlanTier } from '../types.ts';

export type AppView = 'hub' | 'interview' | 'vocab' | 'progress' | 'coach';

interface TopBarProps {
  activeView: AppView;
  inSimulation: boolean;
  remainingSeconds: number;
  planTier: PlanTier;
  onNavigate: (view: AppView) => void;
  onOpenCustomModal: () => void;
  onOpenPaywall: () => void;
}

function formatBalanceBadge(seconds: number, planTier: PlanTier): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (planTier === 'free') {
    const m = Math.floor(safe / 60)
      .toString()
      .padStart(2, '0');
    const s = (safe % 60).toString().padStart(2, '0');
    return `${m}:${s} Free · Upgrade`;
  }
  const mins = Math.max(1, Math.ceil(safe / 60));
  return `${mins} Min.`;
}

export function TopBar({
  activeView,
  inSimulation,
  remainingSeconds,
  planTier,
  onNavigate,
  onOpenCustomModal,
  onOpenPaywall,
}: TopBarProps) {
  const navItems: Array<{ id: AppView; label: string }> = [
    { id: 'interview', label: 'Vorstellungsgespräch' },
    { id: 'hub', label: 'Alltag & Reisen' },
    { id: 'vocab', label: 'Wortschatz' },
    { id: 'progress', label: 'Fortschritt' },
    { id: 'coach', label: 'Coach-Portal' },
  ];

  const isLow = remainingSeconds < 90;

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-8 px-6 py-4">
        <button
          type="button"
          onClick={() => onNavigate('interview')}
          className="font-display text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 hover:text-sky-700 transition-colors cursor-pointer"
        >
          BerufPilot
        </button>

        <nav
          aria-label="Primary Navigation"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
        >
          {navItems.map((item) => {
            const isActive = !inSimulation && activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive
                    ? 'text-slate-950 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[17px] h-0.5 bg-sky-700"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onOpenPaywall}
            title="Verbleibende Gesprächszeit — Klicken zum Aufladen (60 oder 150 Min.)"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 font-mono text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isLow
                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : planTier === 'free'
                  ? 'border-emerald-300 bg-emerald-50/75 text-emerald-900 hover:bg-emerald-100'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-900'
            }`}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>{formatBalanceBadge(remainingSeconds, planTier)}</span>
          </button>

          <button
            type="button"
            onClick={onOpenCustomModal}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Eigenes Interview
          </button>
        </div>
      </div>

      <nav
        aria-label="Mobile Navigation"
        className="flex md:hidden items-center gap-5 overflow-x-auto border-t border-slate-100 px-6 py-2.5 text-xs font-medium text-slate-600"
      >
        {navItems.map((item) => {
          const isActive = !inSimulation && activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className={`whitespace-nowrap shrink-0 cursor-pointer ${
                isActive ? 'text-sky-700 font-semibold' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
