import { useState } from 'react';
import { CustomScenarioModal } from './components/CustomScenarioModal.tsx';
import { LiveVoiceStage } from './components/LiveVoiceStage.tsx';
import { ProgressView } from './components/ProgressView.tsx';
import { ScenarioHub } from './components/ScenarioHub.tsx';
import { SimulationStage } from './components/SimulationStage.tsx';
import { TopBar } from './components/TopBar.tsx';
import type { AppView } from './components/TopBar.tsx';
import { VocabularyDeck } from './components/VocabularyDeck.tsx';
import { SCENARIOS } from './data/scenarios.ts';
import type {
  CefrLevel,
  InterviewStrictness,
  SavedSession,
  Scenario,
  ScenarioCategory,
  VocabItem,
} from './types.ts';
import {
  deleteSavedSession,
  loadSavedSessions,
  loadSavedVocab,
  removeVocabItem,
  saveCompletedSession,
  saveVocabItem,
} from './utils/storage.ts';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('interview');
  const [selectedLevel, setSelectedLevel] = useState<CefrLevel>('B1');
  const [selectedStrictness, setSelectedStrictness] =
    useState<InterviewStrictness>('standard');
  const [selectedCategory, setSelectedCategory] = useState<'Alle' | ScenarioCategory>('Beruf & Interview');

  const [activeScenario, setActiveScenario] = useState<Scenario | null>(null);
  const [simulationMode, setSimulationMode] = useState<'voice' | 'text'>('voice');
  const [customModalPreset, setCustomModalPreset] = useState<'interview' | 'travel' | null>(null);
  const [cvJobContext, setCvJobContext] = useState('');

  const [savedVocab, setSavedVocab] = useState<VocabItem[]>(() => loadSavedVocab());
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => loadSavedSessions());

  const handleNavigate = (view: AppView) => {
    setActiveScenario(null);
    setActiveView(view);
    if (view === 'interview') {
      setSelectedCategory('Beruf & Interview');
    } else if (view === 'hub') {
      setSelectedCategory('Alltag & Reisen');
    }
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
    setSimulationMode('voice');
    const enrichedScenario: Scenario = {
      ...scenario,
      strictness:
        scenario.category === 'Beruf & Interview'
          ? scenario.strictness ?? selectedStrictness
          : scenario.strictness,
      cvJobContext:
        scenario.category === 'Beruf & Interview' &&
        cvJobContext.trim() &&
        !scenario.cvJobContext
          ? cvJobContext.trim()
          : scenario.cvJobContext,
    };
    setActiveScenario(enrichedScenario);
  };

  const handleCreateCustomScenario = (scenario: Scenario) => {
    setCustomModalPreset(null);
    setSimulationMode('voice');
    setActiveScenario(scenario);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      <TopBar
        activeView={activeView}
        inSimulation={Boolean(activeScenario)}
        onNavigate={handleNavigate}
        onOpenCustomModal={() =>
          setCustomModalPreset(activeView === 'interview' ? 'interview' : 'travel')
        }
      />

      <div className="flex-1">
        {activeScenario ? (
          simulationMode === 'voice' ? (
            <LiveVoiceStage
              scenario={activeScenario}
              level={selectedLevel}
              onChangeLevel={setSelectedLevel}
              onSaveSession={handleSaveSession}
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
        ) : (
          <ScenarioHub
            scenarios={SCENARIOS}
            selectedLevel={selectedLevel}
            onSelectLevel={setSelectedLevel}
            selectedStrictness={selectedStrictness}
            onSelectStrictness={setSelectedStrictness}
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
            cvJobContext={cvJobContext}
            onChangeCvJobContext={setCvJobContext}
            onStartScenario={handleStartScenario}
            onOpenCustomModal={(preset) => setCustomModalPreset(preset ?? 'travel')}
          />
        )}
      </div>

      {customModalPreset && (
        <CustomScenarioModal
          initialPreset={customModalPreset}
          defaultStrictness={selectedStrictness}
          onClose={() => setCustomModalPreset(null)}
          onCreate={handleCreateCustomScenario}
        />
      )}
    </div>
  );
}
