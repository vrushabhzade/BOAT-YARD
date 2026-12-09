import { MUTE_KEY, storage, type GameStorage } from './storage';

// Sounds synthesised with WebAudio (design: "Audio"), so there are no assets
// to license or fetch. Browsers only allow audio after a user gesture, so the
// AudioContext is created lazily by unlock(), which the App calls from the
// Launch tap (and Ghosts from the Watch tap). Every call is a safe no-op when
// WebAudio is missing (jsdom, old web views) or throws. The mute state is
// persisted under `by:mute` and toggled from the SettingsBar shown on every
// screen. When the Replay plays which sound comes from the Run_Result
// timeline (replay/creak.ts and replay/sounds.ts); nothing here can affect
// the Simulation.

export type SoundName = 'creak' | 'splash' | 'cheer';

export type AudioEngine = {
  /** Creates or resumes the AudioContext. Call from a user gesture. */
  unlock(): void;
  /** Plays a sound now, unless muted or audio is unavailable. */
  play(sound: SoundName): void;
  /** Sets and persists the mute state. */
  setMuted(muted: boolean): void;
  isMuted(): boolean;
};

export type MuteFlags = Pick<GameStorage, 'loadFlag' | 'saveFlag'>;

export type AudioOptions = {
  /** Where the mute flag is stored (default: the app storage). */
  flags?: MuteFlags;
  /** Creates the AudioContext; return null when audio is unavailable. */
  createContext?: () => AudioContext | null;
};

function browserContext(): AudioContext | null {
  try {
    return typeof AudioContext === 'function' ? new AudioContext() : null;
  } catch {
    return null;
  }
}

/** Short envelope on a GainNode: quick attack, exponential decay to silence. */
function envelope(
  gain: GainNode,
  start: number,
  peak: number,
  attack: number,
  decay: number
): void {
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + attack + decay);
}

/** Seconds of noise in the shared buffer. */
const NOISE_SECONDS = 1;

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

/**
 * One second of seeded white noise per context, generated on first use and
 * reused by every splash and cheer, so playing a sound never allocates a
 * new buffer.
 */
function noiseBuffer(ctx: AudioContext): AudioBuffer {
  const hit = noiseBuffers.get(ctx);
  if (hit) return hit;
  const length = Math.floor(ctx.sampleRate * NOISE_SECONDS);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Seeded LCG so the sounds are the same every time.
  let seed = 0x2545f491;
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed / 0x7fffffff - 1;
  }
  noiseBuffers.set(ctx, buffer);
  return buffer;
}

/** A burst of the shared noise through `filter` into `gain`, from `start` for `length` seconds. */
function noiseBurst(
  ctx: AudioContext,
  start: number,
  length: number,
  offset: number,
  filter: BiquadFilterNode,
  gain: GainNode
): void {
  const source = ctx.createBufferSource();
  source.buffer = noiseBuffer(ctx);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  source.start(start, offset % NOISE_SECONDS, length);
  source.stop(start + length);
}

/** Wooden creak: a wobbling sawtooth through a narrow band-pass filter. */
function playCreak(ctx: AudioContext): void {
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(120, t);
  osc.frequency.exponentialRampToValueAtTime(70, t + 0.38);
  const wobble = ctx.createOscillator();
  wobble.frequency.setValueAtTime(23, t);
  const wobbleDepth = ctx.createGain();
  wobbleDepth.gain.setValueAtTime(14, t);
  wobble.connect(wobbleDepth);
  wobbleDepth.connect(osc.frequency);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(750, t);
  filter.Q.setValueAtTime(7, t);
  const gain = ctx.createGain();
  envelope(gain, t, 0.14, 0.04, 0.36);
  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t);
  wobble.start(t);
  osc.stop(t + 0.42);
  wobble.stop(t + 0.42);
}

/** Splash droplets after the main splash: [delay s, frequency Hz]. */
const DROPLETS: ReadonlyArray<readonly [number, number]> = [
  [0.14, 1180],
  [0.21, 920],
  [0.31, 1420],
];

/**
 * Splash: a low "plop" (a sine sweeping down), a burst of water noise
 * through a band-pass filter that falls from bright to dull, and three short
 * droplet blips.
 */
function playSplash(ctx: AudioContext): void {
  const t = ctx.currentTime;

  const plop = ctx.createOscillator();
  plop.type = 'sine';
  plop.frequency.setValueAtTime(520, t);
  plop.frequency.exponentialRampToValueAtTime(130, t + 0.14);
  const plopGain = ctx.createGain();
  envelope(plopGain, t, 0.2, 0.005, 0.16);
  plop.connect(plopGain);
  plopGain.connect(ctx.destination);
  plop.start(t);
  plop.stop(t + 0.18);

  const wash = ctx.createBiquadFilter();
  wash.type = 'bandpass';
  wash.Q.setValueAtTime(0.9, t);
  wash.frequency.setValueAtTime(2600, t);
  wash.frequency.exponentialRampToValueAtTime(380, t + 0.5);
  const washGain = ctx.createGain();
  envelope(washGain, t, 0.3, 0.015, 0.5);
  noiseBurst(ctx, t, 0.55, 0, wash, washGain);

  for (const [delay, freq] of DROPLETS) {
    const start = t + delay;
    const drop = ctx.createOscillator();
    drop.type = 'sine';
    drop.frequency.setValueAtTime(freq, start);
    drop.frequency.exponentialRampToValueAtTime(freq * 1.6, start + 0.05);
    const dropGain = ctx.createGain();
    envelope(dropGain, start, 0.05, 0.004, 0.05);
    drop.connect(dropGain);
    dropGain.connect(ctx.destination);
    drop.start(start);
    drop.stop(start + 0.06);
  }
}

/** Cheer melody: C5, E5, G5 and a held C6, [delay s, frequency Hz, length s]. */
const CHEER_NOTES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 523.25, 0.16],
  [0.09, 659.25, 0.16],
  [0.18, 783.99, 0.16],
  [0.27, 1046.5, 0.42],
];

/** Hand claps under the melody, in seconds from the start. */
const CLAPS: readonly number[] = [0.02, 0.27, 0.45];

/**
 * Cheer: a bright rising arpeggio (triangle with a soft square an octave
 * down), a crowd-like "yay" swell of band-passed noise, and a few claps.
 */
function playCheer(ctx: AudioContext): void {
  const t = ctx.currentTime;

  for (const [delay, freq, length] of CHEER_NOTES) {
    const start = t + delay;
    const lead = ctx.createOscillator();
    lead.type = 'triangle';
    lead.frequency.setValueAtTime(freq, start);
    const body = ctx.createOscillator();
    body.type = 'square';
    body.frequency.setValueAtTime(freq / 2, start);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.25, start);
    const gain = ctx.createGain();
    envelope(gain, start, 0.11, 0.015, length);
    lead.connect(gain);
    body.connect(bodyGain);
    bodyGain.connect(gain);
    gain.connect(ctx.destination);
    lead.start(start);
    body.start(start);
    lead.stop(start + length + 0.03);
    body.stop(start + length + 0.03);
  }

  const crowd = ctx.createBiquadFilter();
  crowd.type = 'bandpass';
  crowd.Q.setValueAtTime(1.2, t);
  crowd.frequency.setValueAtTime(900, t);
  crowd.frequency.linearRampToValueAtTime(1500, t + 0.35);
  const crowdGain = ctx.createGain();
  envelope(crowdGain, t, 0.06, 0.18, 0.5);
  noiseBurst(ctx, t, 0.7, 0.2, crowd, crowdGain);

  CLAPS.forEach((delay, i) => {
    const start = t + delay;
    const clap = ctx.createBiquadFilter();
    clap.type = 'highpass';
    clap.frequency.setValueAtTime(1400, start);
    const clapGain = ctx.createGain();
    envelope(clapGain, start, 0.12, 0.003, 0.07);
    noiseBurst(ctx, start, 0.08, 0.5 + i * 0.1, clap, clapGain);
  });
}

const SYNTHS: Readonly<Record<SoundName, (ctx: AudioContext) => void>> =
  Object.freeze({ creak: playCreak, splash: playSplash, cheer: playCheer });

/** What the engine needs from an audio context. An AudioContext satisfies it. */
export type SoundContext = {
  readonly state: AudioContextState;
  resume(): Promise<void>;
};

export type AudioEngineOptions<C extends SoundContext> = {
  flags: MuteFlags;
  /** Called once, from the first unlock(); null means audio is unavailable. */
  createContext: () => C | null;
  /** Plays each sound on the context. */
  synths: Readonly<Record<SoundName, (ctx: C) => void>>;
};

/**
 * The engine around any context and synth table: lazy creation on the first
 * unlock, resume when suspended, mute persisted under `by:mute`, and every
 * failure swallowed. createAudio wires it to WebAudio.
 */
export function createAudioEngine<C extends SoundContext>(
  options: AudioEngineOptions<C>
): AudioEngine {
  const { flags, createContext, synths } = options;
  let ctx: C | null = null;
  let tried = false;
  let muted = flags.loadFlag(MUTE_KEY) ?? false;

  function resume(context: C): void {
    if (context.state !== 'suspended') return;
    try {
      context.resume().catch(() => {
        // Stays suspended; sounds are skipped.
      });
    } catch {
      // Ignored: audio is optional.
    }
  }

  return {
    unlock() {
      if (!tried) {
        tried = true;
        try {
          ctx = createContext();
        } catch {
          ctx = null;
        }
      }
      if (ctx) resume(ctx);
    },
    play(sound) {
      if (muted || !ctx) return;
      try {
        resume(ctx);
        synths[sound](ctx);
      } catch {
        // A failed sound never interrupts the game.
      }
    },
    setMuted(next) {
      muted = next;
      flags.saveFlag(MUTE_KEY, next);
    },
    isMuted() {
      return muted;
    },
  };
}

export function createAudio(options: AudioOptions = {}): AudioEngine {
  return createAudioEngine({
    flags: options.flags ?? storage,
    createContext: options.createContext ?? browserContext,
    synths: SYNTHS,
  });
}

/** The app-wide audio engine. */
export const audio: AudioEngine = createAudio();
