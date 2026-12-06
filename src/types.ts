export type CefrLevel = 'A2' | 'B1' | 'B2' | 'C1';

export type InterviewStrictness = 'friendly' | 'standard' | 'challenging';

export type DachRegion = 'munich' | 'hamburg' | 'vienna' | 'zurich';

export type PlanTier = 'free' | 'relocation' | 'career_pro';

export type PaywallReason =
  | 'quota_exhausted'
  | 'custom_job'
  | 'challenging_mode'
  | 'panel_mode'
  | 'debrief_locked'
  | 'top_up';

export type ScenarioCategory =
  | 'Alltag & Reisen'
  | 'Beruf & Interview'
  | 'Behörden & Alltag';

export type VoiceName = 'Kore' | 'Charon' | 'Puck' | 'Fenrir' | 'Zephyr';

export type PanelSpeakerId = 'hr' | 'lead';

export interface ScenarioObjective {
  id: string;
  label: string;
}

export interface KeyPhrase {
  german: string;
  english: string;
}

export interface FaceLandmarks {
  leftEye: { x: number; y: number };
  rightEye: { x: number; y: number };
  mouth: { x: number; y: number; width: number };
  chinY: number;
  zoom?: number;
}

export interface NegotiationDealState {
  salaryEuro: number;
  targetSalaryEuro: number;
  vacationDays: number;
  targetVacationDays: number;
  remoteDays: number;
  targetRemoteDays: number;
  overtimeRule: 'abgegolten' | 'freizeitausgleich';
  won: boolean;
  summaryNote?: string;
}

export interface ScreenSharePayload {
  title: string;
  mode: 'cv' | 'case';
  subtitle: string;
  body: string;
  bullets: string[];
}

export interface ShadowEvaluation {
  score: number;
  spokenTranscript: string;
  accuracyNote: string;
  cadenceNote: string;
}

export interface CoachPromoCode {
  code: string;
  coachOrg: string;
  planTier: Exclude<PlanTier, 'free'>;
  seatsTotal: number;
  seatsRemaining: number;
  createdAt: number;
}

export interface CoachAssignment {
  id: string;
  clientName: string;
  scenarioTitle: string;
  companyName?: string;
  level: CefrLevel;
  register: 'Sie-Form' | 'Du-Form';
  customContext?: string;
  createdAt: number;
}

export interface Scenario {
  id: string;
  title: string;
  subtitle: string;
  category: ScenarioCategory;
  recommendedLevels: string;
  register: 'Sie-Form' | 'Du-Form' | 'Du / Sie';
  location: string;
  partnerName: string;
  partnerRole: string;
  voiceName: VoiceName;
  voiceStyle: string;
  imagePath: string;
  portraitPath: string;
  faceLandmarks?: FaceLandmarks;
  briefing: string;
  objectives: ScenarioObjective[];
  starterPhrases: KeyPhrase[];
  isCustom?: boolean;
  customContext?: string;
  cvJobContext?: string;
  strictness?: InterviewStrictness;
  region?: DachRegion;
  companyName?: string;
  callerBadge?: string;
  topSkills?: string[];
  isPanelMode?: boolean;
  secondaryPartnerName?: string;
  secondaryPartnerRole?: string;
  secondaryPortraitPath?: string;
  isWarmupDrill?: boolean;
  isNegotiation?: boolean;
  screenShareEnabled?: boolean;
  initialDeal?: NegotiationDealState;
}

export interface SuggestedReply {
  german: string;
  english: string;
}

export interface TeleprompterVocab {
  german: string;
  hint: string;
  english: string;
}

export interface TeleprompterHints {
  stickyKeywords?: string[];
  powerVerb?: string;
  starterPhrases: SuggestedReply[];
  keyVocabulary: TeleprompterVocab[];
}

export interface VocabItem {
  id: string;
  german: string;
  grammarHint: string;
  english: string;
  example: string;
  scenarioTitle: string;
  savedAt?: number;
}

export interface TurnCoaching {
  verdict: 'perfekt' | 'gut' | 'korrektur';
  verdictLabel: string;
  originalGerman: string;
  correctedGerman: string;
  grammarNote: string;
  registerNote: string;
}

export interface ChatTurn {
  id: string;
  role: 'partner' | 'user';
  german: string;
  english?: string;
  timestamp: number;
  audioUrl?: string;
  coaching?: TurnCoaching;
  vocabItems?: VocabItem[];
}

export interface RubricCriterion {
  criterion: string;
  rating: 'Stark' | 'Solide' | 'Ausbaufähig';
  feedback: string;
}

export interface RegisterCheck {
  status: 'konsequent' | 'gemischt';
  verdict: string;
  flaggedSlips: string[];
}

export interface FillerWordCheck {
  count: number;
  detectedFillers: string[];
  tip: string;
}

export interface PhrasingUpgrade {
  turnIndex: number;
  userSaid: string;
  nativeUpgrade: string;
  explanation: string;
}

export interface DebriefVocabItem {
  german: string;
  grammarHint: string;
  english: string;
  example: string;
}

export interface HiringVerdict {
  status:
    | 'Einladung zur 2. Runde'
    | 'Wackelkandidat (Sprachlich unsicher)'
    | 'Absage (Zu vage / Register-Fehler)';
  recruiterNote: string;
  dachCulturalFeedback: string;
}

export interface SessionEvaluation {
  summary: string;
  estimatedCefr: CefrLevel;
  strengths: string[];
  focusAreas: string[];
  rubric: RubricCriterion[];
  nextStepAdvice: string;
  hiringVerdict?: HiringVerdict;
  registerCheck?: RegisterCheck;
  fillerWordCheck?: FillerWordCheck;
  phrasingUpgrades?: PhrasingUpgrade[];
  grammarWordOrderNotes?: string[];
  keyVocabularyLearned?: DebriefVocabItem[];
}

export interface SavedSession {
  id: string;
  scenarioId: string;
  scenarioTitle: string;
  category: ScenarioCategory;
  level: CefrLevel;
  completedObjectives: number;
  totalObjectives: number;
  turnCount: number;
  timestamp: number;
  turns: ChatTurn[];
  evaluation?: SessionEvaluation;
}
