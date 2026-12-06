import { authFetch } from './authClient.ts';

let activeAudio: HTMLAudioElement | null = null;
let activeCleanup: (() => void) | null = null;

export function stopActiveAudio() {
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.src = '';
    activeAudio = null;
  }
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

export async function playGermanTts(
  text: string,
  voiceName?: string,
  style?: string,
  onEnd?: () => void
): Promise<void> {
  stopActiveAudio();

  const res = await authFetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voiceName, style }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: 'Speech synthesis failed.' }));
    throw new Error(errBody.error || 'Speech synthesis failed.');
  }

  const data = (await res.json()) as { audioBase64: string; mimeType: string };
  const audio = new Audio(`data:${data.mimeType};base64,${data.audioBase64}`);
  activeAudio = audio;
  activeCleanup = onEnd ?? null;

  return new Promise((resolve, reject) => {
    audio.onended = () => {
      if (activeAudio === audio) {
        activeAudio = null;
        activeCleanup = null;
      }
      onEnd?.();
      resolve();
    };
    audio.onerror = () => {
      if (activeAudio === audio) {
        activeAudio = null;
        activeCleanup = null;
      }
      onEnd?.();
      reject(new Error('Could not play generated German audio.'));
    };
    audio.play().catch((err) => {
      if (activeAudio === audio) {
        activeAudio = null;
        activeCleanup = null;
      }
      onEnd?.();
      reject(err);
    });
  });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}
