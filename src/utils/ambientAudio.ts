export type AmbienceKind = 'office' | 'transit' | 'airport' | 'indoor' | 'none';

export function getAmbienceKind(scenarioId: string, category: string): AmbienceKind {
  if (category === 'Beruf & Interview') return 'office';
  if (scenarioId.includes('ubahn')) return 'transit';
  if (scenarioId.includes('flight')) return 'airport';
  return 'indoor';
}

export interface RoomAmbienceHandle {
  stop: () => void;
  setMuted: (muted: boolean) => void;
}

/**
 * Generates ultra-subtle Web Audio room/office/station ambience (3–5% gain)
 * so calls feel physically situated rather than dead silent between turns.
 */
export function startRoomAmbience(
  ctx: AudioContext,
  kind: AmbienceKind
): RoomAmbienceHandle {
  if (kind === 'none') {
    return { stop: () => {}, setMuted: () => {} };
  }

  const bufferSize = ctx.sampleRate * 4;
  const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const output = noiseBuffer.getChannelData(0);

  // Pink-ish filtered noise for natural air/room tone
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < bufferSize; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    output[i] = (b0 + b1 + b2 + white * 0.1848) * 0.04;
  }

  // Add sparse ultra-faint distant keyboard clicks for modern office bed
  if (kind === 'office') {
    for (let k = 0; k < 9; k++) {
      const idx = Math.floor((k * 0.41 + Math.random() * 0.2) * ctx.sampleRate);
      if (idx + 64 < bufferSize) {
        for (let s = 0; s < 48; s++) {
          output[idx + s] += (Math.random() * 2 - 1) * 0.015 * Math.exp(-s / 10);
        }
      }
    }
  }

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  noise.loop = true;

  const filter = ctx.createBiquadFilter();
  const masterGain = ctx.createGain();

  if (kind === 'office') {
    filter.type = 'lowpass';
    filter.frequency.value = 320;
    masterGain.gain.value = 0.038;
  } else if (kind === 'transit') {
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    masterGain.gain.value = 0.05;
  } else if (kind === 'airport') {
    filter.type = 'bandpass';
    filter.frequency.value = 460;
    filter.Q.value = 0.7;
    masterGain.gain.value = 0.045;
  } else {
    filter.type = 'lowpass';
    filter.frequency.value = 260;
    masterGain.gain.value = 0.035;
  }

  const baseGain = masterGain.gain.value;
  noise.connect(filter);
  filter.connect(masterGain);
  masterGain.connect(ctx.destination);
  noise.start();

  return {
    stop: () => {
      try {
        noise.stop();
        noise.disconnect();
        filter.disconnect();
        masterGain.disconnect();
      } catch {
        // already stopped
      }
    },
    setMuted: (muted: boolean) => {
      masterGain.gain.setTargetAtTime(muted ? 0 : baseGain, ctx.currentTime, 0.08);
    },
  };
}

/**
 * Plays a realistic 2-ring German/European video-call dial tone during handshake.
 */
export function playCallDialTone(ctx: AudioContext): void {
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const now = ctx.currentTime;
    const rings = [0, 0.72];

    rings.forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(425, now + offset);

      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.045, now + offset + 0.04);
      gain.gain.setValueAtTime(0.045, now + offset + 0.34);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.42);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.45);
    });
  } catch {
    // ignore Web Audio autoplay errors cleanly
  }
}

/**
 * Plays a crisp descending Teams/Zoom hang-up chime when ending the call.
 */
export function playCallHangupChime(): void {
  try {
    const AudioCtx = window.AudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 587.33, start: 0, dur: 0.11 },
      { freq: 440.0, start: 0.11, dur: 0.18 },
    ];

    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.06, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    });

    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 550);
  } catch {
    // ignore Web Audio failure
  }
}

/**
 * Plays a brief, subtle audio packet jitter artifact during simulated call friction.
 */
export function playBriefConnectionGlitch(ctx: AudioContext): void {
  try {
    const bufferSize = Math.floor(ctx.sampleRate * 0.22);
    const buf = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (i % 180 < 30 ? (Math.random() * 2 - 1) * 0.12 : 0) * Math.exp(-i / (bufferSize * 0.7));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.25;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  } catch {
    // ignore
  }
}

/**
 * Builds an audio chain on the output AudioContext that gives in-person voices
 * subtle near-field room presence (gentle early reflection + slight natural pan)
 * instead of flat mono telephone playback.
 */
export function createInPersonVoiceOutputNode(
  ctx: AudioContext,
  enabled: boolean
): { input: AudioNode; cleanup: () => void } {
  if (!enabled) {
    return { input: ctx.destination, cleanup: () => {} };
  }

  const inputGain = ctx.createGain();
  inputGain.gain.value = 1;

  // Subtle stereo placement as if standing slightly right-of-center beside/across from you
  const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  if (panner) {
    panner.pan.value = 0.12;
  }

  // Ultra-subtle 18ms room early reflection
  const delay = ctx.createDelay(0.1);
  delay.delayTime.value = 0.018;
  const wetFilter = ctx.createBiquadFilter();
  wetFilter.type = 'lowpass';
  wetFilter.frequency.value = 2200;
  const wetGain = ctx.createGain();
  wetGain.gain.value = 0.12;

  if (panner) {
    inputGain.connect(panner);
    panner.connect(ctx.destination);
  } else {
    inputGain.connect(ctx.destination);
  }

  inputGain.connect(delay);
  delay.connect(wetFilter);
  wetFilter.connect(wetGain);
  wetGain.connect(ctx.destination);

  return {
    input: inputGain,
    cleanup: () => {
      try {
        inputGain.disconnect();
        panner?.disconnect();
        delay.disconnect();
        wetFilter.disconnect();
        wetGain.disconnect();
      } catch {
        // ignore
      }
    },
  };
}
