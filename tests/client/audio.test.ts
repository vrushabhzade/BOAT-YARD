import { describe, expect, it } from 'vitest';
import {
  createAudio,
  createAudioEngine,
  type MuteFlags,
  type SoundContext,
  type SoundName,
} from '../../src/client/audio';
import {
  createGameStorage,
  createMemoryStore,
  MUTE_KEY,
} from '../../src/client/storage';

function memoryFlags() {
  const backing = createMemoryStore();
  return { backing, flags: createGameStorage(() => backing) };
}

describe('createAudio', () => {
  it('creates the AudioContext only on the first unlock and no-ops without WebAudio', () => {
    let created = 0;
    const engine = createAudio({
      flags: memoryFlags().flags,
      createContext: () => {
        created++;
        return null;
      },
    });
    engine.play('creak');
    expect(created).toBe(0);
    engine.unlock();
    engine.unlock();
    expect(created).toBe(1);
    expect(() => engine.play('creak')).not.toThrow();
    expect(() => engine.play('splash')).not.toThrow();
    expect(() => engine.play('cheer')).not.toThrow();
  });

  it('survives a context factory that throws', () => {
    const engine = createAudio({
      flags: memoryFlags().flags,
      createContext: () => {
        throw new Error('blocked');
      },
    });
    expect(() => engine.unlock()).not.toThrow();
    expect(() => engine.play('creak')).not.toThrow();
  });

  it('persists the mute state under by:mute and reads it back', () => {
    const { backing, flags } = memoryFlags();
    const engine = createAudio({ flags, createContext: () => null });
    expect(engine.isMuted()).toBe(false);
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    expect(backing.getItem(MUTE_KEY)).toBe('1');
    const reloaded = createAudio({
      flags: createGameStorage(() => backing),
      createContext: () => null,
    });
    expect(reloaded.isMuted()).toBe(true);
  });
});

type FakeSoundContext = SoundContext & { resumes: number };

function fakeContext(state: AudioContextState = 'running'): FakeSoundContext {
  const ctx: FakeSoundContext = {
    state,
    resumes: 0,
    resume() {
      ctx.resumes++;
      return Promise.resolve();
    },
  };
  return ctx;
}

function recordingEngine(
  options: { ctx?: FakeSoundContext | null; flags?: MuteFlags } = {}
) {
  const played: SoundName[] = [];
  const ctx = options.ctx === undefined ? fakeContext() : options.ctx;
  const synth = (name: SoundName) => () => {
    played.push(name);
  };
  const engine = createAudioEngine({
    flags: options.flags ?? memoryFlags().flags,
    createContext: () => ctx,
    synths: {
      creak: synth('creak'),
      splash: synth('splash'),
      cheer: synth('cheer'),
    },
  });
  return { engine, played, ctx };
}

describe('createAudioEngine playback', () => {
  it('plays nothing before the unlocking user gesture', () => {
    const { engine, played } = recordingEngine();
    engine.play('splash');
    expect(played).toEqual([]);
    engine.unlock();
    engine.play('splash');
    engine.play('cheer');
    expect(played).toEqual(['splash', 'cheer']);
  });

  it('plays nothing while muted, including a mute restored from by:mute', () => {
    const { engine, played } = recordingEngine();
    engine.unlock();
    engine.setMuted(true);
    engine.play('splash');
    engine.play('cheer');
    engine.play('creak');
    expect(played).toEqual([]);
    engine.setMuted(false);
    engine.play('cheer');
    expect(played).toEqual(['cheer']);

    const { backing, flags } = memoryFlags();
    backing.setItem(MUTE_KEY, '1');
    const restored = recordingEngine({ flags });
    restored.engine.unlock();
    restored.engine.play('splash');
    expect(restored.played).toEqual([]);
  });

  it('resumes a suspended context on unlock and play', () => {
    const { engine, ctx } = recordingEngine({ ctx: fakeContext('suspended') });
    engine.unlock();
    engine.play('cheer');
    expect(ctx?.resumes).toBe(2);
  });

  it('swallows a synth that throws', () => {
    const engine = createAudioEngine({
      flags: memoryFlags().flags,
      createContext: () => fakeContext(),
      synths: {
        creak: () => {},
        splash: () => {
          throw new Error('node failed');
        },
        cheer: () => {},
      },
    });
    engine.unlock();
    expect(() => engine.play('splash')).not.toThrow();
  });
});
