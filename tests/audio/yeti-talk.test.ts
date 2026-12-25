/** The Yetis' voices (#1087): only from a Yeti in earshot, a few at once, and never one that outstays its body. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio, YETIS_AT_ONCE, YETI_REACH } from '../../src/audio'
import { YetiTalkers } from '../../src/audio/YetiTalkers'
import { yetiVolume } from '../../src/audio/params'
import { params } from '../../shared/params'
import { songStage } from '../../src/audio/song/stage'
import { hideGathering, showGathering, type LiveYetiGathering } from '../../src/world/yetiCamp/gathering'
import { YETI_EARLY, YETI_LATE, YETI_PHRASE_MAX, cancelYetiPhrase, emitYetiPhrase, onYetiPhrase, type YetiPhrase } from '../../src/world/yetiSpeech'

const phrase = (over: Partial<YetiPhrase> = {}): YetiPhrase => ({
  speaker: 1, x: 10, y: 0, z: 0, elapsed: -.3, duration: 2, level: 1, size: 1, seed: 7, slot: 3, kind: 'call', meaning: 'welcome', ...over,
})
function fixture() {
  const gain = () => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() })
  const context = { state: 'running', currentTime: 100, createGain: gain, createBuffer: () => ({ getChannelData: () => new Float32Array(8), duration: 1 }), sampleRate: 48000 }
  const said: { speaker: number; startAt: number; stop: ReturnType<typeof vi.fn>; end: () => void }[] = [], disposed = vi.fn()
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context, enabled: true, paused: false, loadingHolds: 0, submergeDepth: 0, position: { x: 0, y: 0, z: 0 }, worldSize: () => 4000,
    airMix: { filter: {} }, output: () => ({ node: {}, dispose: disposed }), yetis: new YetiTalkers(), hornUp: vi.fn(),
    yetiSynth: (_c: unknown, _o: unknown, _n: unknown, p: YetiPhrase, startAt: number, end: () => void) => {
      const stop = vi.fn(); said.push({ speaker: p.speaker, startAt, stop, end }); return stop
    },
  }) as any
  return { audio, said, disposed, say: (over?: Partial<YetiPhrase>) => audio.yetiPhrase(phrase(over)) }
}

// Bug caught: the import that joins the camp to its song names nothing, so a tidy-up drops it and no family ever sings.
it('seats a gathered family round its song just by loading the game\'s sound', () => {
  const seat = { x: 4, y: 0, z: 0, hx: -1, hz: 0, size: 1 }, hearth = { x: 0, y: 0, z: 0 }
  const plan = { seed: 7, phase: 0, stop: 0, hearth, approach: { x: 0, z: 1 }, parking: { x: 0, z: 9 }, seats: [seat] }
  const family: LiveYetiGathering = { plan, active: true, walkers: [{ pose: { x: 4, y: 0, z: 0, moving: false } }] as unknown as LiveYetiGathering['walkers'] }
  showGathering(family)
  try { expect(songStage.circles.map(c => [c.burning, c.singers[0].seated])).toEqual([[true, true]]) } finally { hideGathering(family) }
  expect(songStage.circles).toHaveLength(0)
})

describe('Yeti speech', () => {
  afterEach(() => { params.set(yetiVolume.def.id, yetiVolume.def.default) })

  it('starts on time with the mouth, and at once when it is a little late', () => {
    const { said, say } = fixture()
    say({ elapsed: -.3 }); say({ speaker: 2, elapsed: .1 })
    expect(said.map(s => s.startAt)).toEqual([100.3, 100])
  })
  // Bug caught: a tab that was asleep wakes to every phrase it missed, all at once.
  it('drops a phrase that is stale, far ahead, endless, silent or broken', () => {
    const { said, say } = fixture()
    for (const bad of [{ elapsed: YETI_LATE + .01 }, { elapsed: -YETI_EARLY - .01 }, { duration: YETI_PHRASE_MAX + 1 }, { duration: 0 }, { level: 0 }, { elapsed: NaN }, { x: NaN }, { y: NaN }, { z: Infinity }, { size: NaN }, { level: Infinity }]) say(bad)
    expect(said).toHaveLength(0)
  })
  it('is heard only in earshot, over the seam of the world too', () => {
    const { said, say } = fixture()
    say({ x: YETI_REACH + 1 }); expect(said).toHaveLength(0)
    say({ x: 3990 }); expect(said).toHaveLength(1)
  })
  // Bug caught: a dozen voices at once, or one Yeti talking over itself.
  it('lets the farthest give way when full, and one Yeti say one thing at a time', () => {
    const { audio, said, say } = fixture()
    for (let i = 0; i < YETIS_AT_ONCE; i++) say({ speaker: i, x: 10 + i })
    say({ speaker: 90, x: 30 })
    expect(said).toHaveLength(YETIS_AT_ONCE)
    say({ speaker: 91, x: 5 })
    expect(said[YETIS_AT_ONCE - 1].stop).toHaveBeenCalledTimes(1)
    say({ speaker: 0, x: 10 })
    expect(said[0].stop).toHaveBeenCalledTimes(1)
    expect(audio.yetis.count).toBe(YETIS_AT_ONCE)
  })
  // Bug caught: places that are never given back, so the camp falls silent after four phrases.
  it('gives its place and its nodes back when it ends', () => {
    const { audio, said, disposed, say } = fixture()
    for (let i = 0; i < 20; i++) { say({ speaker: i }); said[i].end() }
    expect(said).toHaveLength(20)
    expect(audio.yetis.count).toBe(0)
    expect(disposed).toHaveBeenCalledTimes(20)
  })
  it('says nothing in the lobby, paused, loading, under water or turned down', () => {
    for (const off of [{ enabled: false }, { paused: true }, { loadingHolds: 1 }, { submergeDepth: 2 }]) {
      const { audio, said, say } = fixture()
      Object.assign(audio, off); say()
      expect(said).toHaveLength(0)
    }
    params.set(yetiVolume.def.id, 0)
    const { said, say } = fixture(); say()
    expect(said).toHaveLength(0)
  })
  // Bug caught: a voice left hanging in the air after its Yeti was culled, or after the game paused.
  it('goes quiet when its Yeti is culled and when the game stops', () => {
    const { audio, said, say } = fixture()
    const off = onYetiPhrase({ phrase: p => audio.yetiPhrase(p), cancel: speaker => audio.yetis.stop(speaker) })
    try {
      emitYetiPhrase(phrase({ speaker: 4 })); emitYetiPhrase(phrase({ speaker: 5 }))
      cancelYetiPhrase(4); cancelYetiPhrase(77)
      expect(said.map(s => s.stop.mock.calls.length)).toEqual([1, 0])
      audio.endHorns()
      expect(said.map(s => s.stop.mock.calls.length)).toEqual([1, 1])
    } finally { off() }
    say({ speaker: 6 }); expect(said).toHaveLength(3)
    emitYetiPhrase(phrase({ speaker: 7 })); expect(said).toHaveLength(3)
  })
})
