export type AmbienceKind = 'transit' | 'airport' | 'indoor' | 'none';

export function getAmbienceKind(scenarioId: string, category: string): AmbienceKind {
  if (category === 'Beruf & Interview') return 'none';
  if (scenarioId.includes('ubahn')) return 'transit';
  if (scenarioId.includes('flight')) return 'airport';
  return 'indoor';
}

export interface RoomAmbienceHandle {
  stop: () => void;
  setMuted: (muted: boolean) => void;
}

/**
 * Generates ultra-subtle Web Audio room/station ambience so in-person scenarios
 * feel physically situated rather than sounding like a sterile phone call.
 */
export function startRoomAmbience(
  ctx: AudioContext,
  kind: AmbienceKind
): RoomAmbienceHandle {
  if (kind === 'none') {
    return { stop: () => {}, setMuted: () => {} };
  }

  const bufferSize = ctx.sampleRate * 3;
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

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  noise.loop = true;

  const filter = ctx.createBiquadFilter();
  const masterGain = ctx.createGain();

  if (kind === 'transit') {
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    masterGain.gain.value = 0.08;
  } else if (kind === 'airport') {
    filter.type = 'bandpass';
    filter.frequency.value = 460;
    filter.Q.value = 0.7;
    masterGain.gain.value = 0.055;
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
