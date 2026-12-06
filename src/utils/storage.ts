import type { SavedSession, VocabItem } from '../types.ts';

const VOCAB_KEY = 'sprachpraxis_vocab_v1';
const SESSIONS_KEY = 'sprachpraxis_sessions_v1';

export function loadSavedVocab(): VocabItem[] {
  try {
    const raw = localStorage.getItem(VOCAB_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveVocabItem(item: VocabItem): VocabItem[] {
  const current = loadSavedVocab();
  const normalized = item.german.trim().toLowerCase();
  const exists = current.some((v) => v.german.trim().toLowerCase() === normalized);
  if (exists) return current;
  const next = [{ ...item, savedAt: Date.now() }, ...current];
  localStorage.setItem(VOCAB_KEY, JSON.stringify(next));
  return next;
}

export function removeVocabItem(id: string): VocabItem[] {
  const next = loadSavedVocab().filter((v) => v.id !== id);
  localStorage.setItem(VOCAB_KEY, JSON.stringify(next));
  return next;
}

export function loadSavedSessions(): SavedSession[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCompletedSession(session: SavedSession): SavedSession[] {
  const current = loadSavedSessions().filter((s) => s.id !== session.id);
  const next = [session, ...current].slice(0, 30);
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(next));
  return next;
}

export function deleteSavedSession(id: string): SavedSession[] {
  const next = loadSavedSessions().filter((s) => s.id !== id);
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(next));
  return next;
}

const CUSTOM_PREVIEW_KEY = 'berufpilot_custom_preview_used_v1';

export function loadCustomPreviewUsed(): boolean {
  try {
    return localStorage.getItem(CUSTOM_PREVIEW_KEY) === '1';
  } catch {
    return false;
  }
}

export function markCustomPreviewUsed(): void {
  try {
    localStorage.setItem(CUSTOM_PREVIEW_KEY, '1');
  } catch {
    // ignore storage failures
  }
}
