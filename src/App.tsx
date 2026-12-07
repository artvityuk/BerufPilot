import { useEffect, useState } from 'react';
import { CoachPortalView } from './components/CoachPortalView.tsx';
import { CustomScenarioModal } from './components/CustomScenarioModal.tsx';
import { LiveVoiceStage } from './components/LiveVoiceStage.tsx';
import { PaywallModal } from './components/PaywallModal.tsx';
import { ProgressView } from './components/ProgressView.tsx';
import { ScenarioHub } from './components/ScenarioHub.tsx';
import { SimulationStage } from './components/SimulationStage.tsx';
import { TopBar } from './components/TopBar.tsx';
import type { AppView } from './components/TopBar.tsx';
import { VocabularyDeck } from './components/VocabularyDeck.tsx';
import { SCENARIOS, WARMUP_DRILL_SCENARIO } from './data/scenarios.ts';
import type {
  CefrLevel,
  CoachAssignment,
  DachRegion,
  InterviewStrictness,
  PaywallReason,
  SavedSession,
  Scenario,
  ScenarioCategory,
  VocabItem,
} from './types.ts';
import {
  getAuthQuotaState,
  subscribeAuthQuota,
  subscribeQuotaExhausted,
  syncAuthQuota,
} from './utils/authClient.ts';
import type { AuthQuotaState } from './utils/authClient.ts';
import {
  deleteSavedSession,
  loadCustomPreviewUsed,
  loadSavedSessions,
  loadSavedVocab,
  markCustomPreviewUsed,
  removeVocabItem,
  saveCompletedSession,
  saveVocabItem,
} from './utils/storage.ts';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('interview');
  const [selectedLevel, setSelectedLevel] = useState<CefrLevel>('B1');
  const [selectedStrictness, setSelectedStrictness] =
    useState<InterviewStrictness>('standard');
  const [selectedRegion, setSelectedRegion] = useState<DachRegion>('munich');
  const [selectedCategory, setSelectedCategory] = useState<'Alle' | ScenarioCategory>('Beruf & Interview');

  const [activeScenario, setActiveScenario] = useState<Scenario | null>(null);
  const [simulationMode, setSimulationMode] = useState<'voice' | 'text'>('voice');
  const [customModalPreset, setCustomModalPreset] = useState<'interview' | 'travel' | null>(null);
  const [cvJobContext, setCvJobContext] = useState('');

  const [quota, setQuota] = useState<AuthQuotaState>(() => getAuthQuotaState());
  const [paywallReason, setPaywallReason] = useState<PaywallReason | null>(null);
  const [freeCustomPreviewUsed, setFreeCustomPreviewUsed] = useState<boolean>(() =>
    loadCustomPreviewUsed()
  );

  const [savedVocab, setSavedVocab] = useState<VocabItem[]>(() => loadSavedVocab());
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => loadSavedSessions());

  useEffect(() => {
    const unsubQuota = subscribeAuthQuota(setQuota);
    const unsubExhausted = subscribeQuotaExhausted(() => {
      setPaywallReason((curr) => curr ?? 'quota_exhausted');
    });
    void syncAuthQuota();
    return () => {
      unsubQuota();
      unsubExhausted();
    };
  }, []);

  const openPaywall = (reason: PaywallReason) => {
    setPaywallReason(reason);
  };

  const handleNavigate = (view: AppView) => {
    setActiveScenario(null);
    setActiveView(view);
    if (view === 'interview') {
      setSelectedCategory('Beruf & Interview');
    } else if (view === 'hub') {
      setSelectedCategory('Alltag & Reisen');
    }
  };

  const handleSelectStrictness = (mode: InterviewStrictness) => {
    if (quota.planTier === 'free' && mode === 'challenging') {
      openPaywall('challenging_mode');
      return;
    }
    setSelectedStrictness(mode);
  };

  const handleSaveVocab = (item: VocabItem) => {
    setSavedVocab(saveVocabItem(item));
  };

  const handleRemoveVocab = (id: string) => {
    setSavedVocab(removeVocabItem(id));
  };

  const handleSaveSession = (session: SavedSession) => {
    setSavedSessions(saveCompletedSession(session));
  };

  const handleDeleteSession = (id: string) => {
    setSavedSessions(deleteSavedSession(id));
  };

  const handleStartScenario = (scenario: Scenario) => {
    const hasCustomTailoring =
      scenario.category === 'Beruf & Interview' &&
      (Boolean(scenario.isCustom) ||
        Boolean(cvJobContext.trim()) ||
        Boolean(scenario.cvJobContext));

    if (hasCustomTailoring && quota.planTier === 'free') {
      if (freeCustomPreviewUsed) {
        openPaywall('custom_job');
        return;
      }
      markCustomPreviewUsed();
      setFreeCustomPreviewUsed(true);
    }

    setSimulationMode('voice');
    const enrichedScenario: Scenario = {
      ...scenario,
      strictness:
        scenario.category === 'Beruf & Interview'
          ? scenario.strictness ?? selectedStrictness
          : scenario.strictness,
      region:
        scenario.category === 'Beruf & Interview'
          ? scenario.region ?? selectedRegion
          : scenario.region,
      cvJobContext:
        scenario.category === 'Beruf & Interview' &&
        cvJobContext.trim() &&
        !scenario.cvJobContext
          ? cvJobContext.trim()
          : scenario.cvJobContext,
    };
    setActiveScenario(enrichedScenario);
  };

  const handleStartInstantDemo = () => {
    const hasCustomTailoring = Boolean(cvJobContext.trim());
    if (hasCustomTailoring && quota.planTier === 'free') {
      if (freeCustomPreviewUsed) {
        openPaywall('custom_job');
        return;
      }
      markCustomPreviewUsed();
      setFreeCustomPreviewUsed(true);
    }

    const starterScenario = SCENARIOS[0];
    setSimulationMode('voice');
    setActiveScenario({
      ...starterScenario,
      strictness: 'standard',
      region: selectedRegion,
      cvJobContext: cvJobContext.trim() || starterScenario.cvJobContext,
    });
  };

  const handleCreateCustomScenario = (scenario: Scenario) => {
    if (scenario.category === 'Beruf & Interview' && quota.planTier === 'free') {
      if (freeCustomPreviewUsed) {
        openPaywall('custom_job');
        return;
      }
      markCustomPreviewUsed();
      setFreeCustomPreviewUsed(true);
    }
    setCustomModalPreset(null);
    setSimulationMode('voice');
    setActiveScenario({
      ...scenario,
      region: scenario.region ?? selectedRegion,
    });
  };

  const handleLaunchAssignedScenario = (assignment: CoachAssignment) => {
    const base = SCENARIOS[0];
    setSelectedLevel(assignment.level);
    setSimulationMode('voice');
    setActiveScenario({
      ...base,
      id: `coach-${assignment.id}`,
      title: assignment.scenarioTitle,
      subtitle: `Zugewiesen für ${assignment.clientName}`,
      register: assignment.register,
      companyName: assignment.companyName,
      location: assignment.companyName
        ? `${assignment.companyName} · Coach-Zuweisung`
        : 'Deutschland · Coach-Zuweisung',
      customContext: assignment.customContext,
      region: selectedRegion,
      strictness: selectedStrictness,
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      <TopBar
        activeView={activeView}
        inSimulation={Boolean(activeScenario)}
        remainingSeconds={quota.remainingSeconds}
        planTier={quota.planTier}
        onNavigate={handleNavigate}
        onOpenCustomModal={() =>
          setCustomModalPreset(activeView === 'interview' ? 'interview' : 'travel')
        }
        onOpenPaywall={() => openPaywall('top_up')}
      />

      <div className="flex-1">
        {activeScenario ? (
          simulationMode === 'voice' ? (
            <LiveVoiceStage
              scenario={activeScenario}
              level={selectedLevel}
              remainingSeconds={quota.remainingSeconds}
              planTier={quota.planTier}
              savedVocab={savedVocab}
              onSaveVocab={handleSaveVocab}
              onChangeLevel={setSelectedLevel}
              onSaveSession={handleSaveSession}
              onQuotaExhausted={openPaywall}
              onSwitchToTextMode={() => setSimulationMode('text')}
              onBack={() => setActiveScenario(null)}
            />
          ) : (
            <SimulationStage
              scenario={activeScenario}
              level={selectedLevel}
              onChangeLevel={setSelectedLevel}
              savedVocab={savedVocab}
              onSaveVocab={handleSaveVocab}
              onSaveSession={handleSaveSession}
              onQuotaExhausted={openPaywall}
              onSwitchToVoiceMode={() => setSimulationMode('voice')}
              onBack={() => setActiveScenario(null)}
            />
          )
        ) : activeView === 'vocab' ? (
          <VocabularyDeck
            items={savedVocab}
            onRemove={handleRemoveVocab}
            onExploreScenarios={() => handleNavigate('hub')}
          />
        ) : activeView === 'progress' ? (
          <ProgressView
            sessions={savedSessions}
            vocabCount={savedVocab.length}
            onDeleteSession={handleDeleteSession}
            onExploreScenarios={() => handleNavigate('hub')}
          />
        ) : activeView === 'coach' ? (
          <CoachPortalView
            savedSessions={savedSessions}
            onLaunchAssignedScenario={handleLaunchAssignedScenario}
            onQuotaSynced={() => void syncAuthQuota()}
            onOpenPaywall={() => openPaywall('top_up')}
          />
        ) : (
          <ScenarioHub
            scenarios={SCENARIOS}
            selectedLevel={selectedLevel}
            onSelectLevel={setSelectedLevel}
            selectedStrictness={selectedStrictness}
            onSelectStrictness={handleSelectStrictness}
            selectedRegion={selectedRegion}
            onSelectRegion={setSelectedRegion}
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
            cvJobContext={cvJobContext}
            onChangeCvJobContext={setCvJobContext}
            isFirstVisit={savedSessions.length === 0}
            planTier={quota.planTier}
            freeCustomPreviewUsed={freeCustomPreviewUsed}
            onStartScenario={handleStartScenario}
            onStartInstantDemo={handleStartInstantDemo}
            onStartWarmupDrill={() => handleStartScenario(WARMUP_DRILL_SCENARIO)}
            onOpenCustomModal={(preset) => setCustomModalPreset(preset ?? 'travel')}
            onOpenPaywall={openPaywall}
          />
        )}
      </div>

      {customModalPreset && (
        <CustomScenarioModal
          initialPreset={customModalPreset}
          defaultStrictness={selectedStrictness}
          planTier={quota.planTier}
          freeCustomPreviewUsed={freeCustomPreviewUsed}
          onQuotaExhausted={openPaywall}
          onClose={() => setCustomModalPreset(null)}
          onCreate={handleCreateCustomScenario}
        />
      )}

      {paywallReason && (
        <PaywallModal
          reason={paywallReason}
          remainingSeconds={quota.remainingSeconds}
          planTier={quota.planTier}
          onClose={() => setPaywallReason(null)}
        />
      )}
    </div>
  );
}
