// The camp and the song joined as the game joins them (#1087): by loading yetiCircle.ts, with no
// audio context anywhere, which is what a muted player has. Bugs these catch: a Yeti asked to speak
// and sing with one mouth; a family that never talks because its rests are never long enough; a
// word that never comes up; a song left on the stage after its camp has gone.
import { afterEach, describe, expect, it } from 'vitest'
import { tribeOf } from '../../src/audio/song/compose'
import { YETI } from '../../src/audio/song/people'
import { songStage } from '../../src/audio/song/stage'
import '../../src/audio/song/yetiCircle'
import type { YetiGathering } from '../../src/world/creatures/glacialFauna/yetiLife'
import { hideGathering, showGathering, type LiveYetiGathering } from '../../src/world/yetiCamp/gathering'
import { createYetiSpeechCue, yetiSpeechAt, YETI_MEANINGS } from '../../src/world/yetiCamp/language'

const ROOM = 1_766_600_000
function camp(seed: number, active = true): LiveYetiGathering {
  const seats = [1, 0.8, 0.5, 0.1].map((size, i) => ({ x: Math.cos(i * 1.6) * 4, y: 2, z: Math.sin(i * 1.6) * 4, hx: 0, hz: 0, size }))
  const plan: YetiGathering = { seed, phase: 12.5 + seed % 40, stop: 0, hearth: { x: 0, y: 2, z: 0 }, approach: { x: 0, z: 1 }, parking: { x: 0, z: 9 }, seats }
  return { plan, active, walkers: seats.map(s => ({ pose: { x: s.x, y: s.y, z: s.z, moving: false } })) as unknown as LiveYetiGathering['walkers'] }
}
let shown: LiveYetiGathering | undefined
const show = (frame: LiveYetiGathering) => showGathering(shown = frame)
afterEach(() => { if (shown) hideGathering(shown) })

describe('the Yetis\' song joined to their camp', () => {
  it('talks only while nobody sings, and still teaches every word', () => {
    for (const seed of [0, 7, 1087, 526290, -99, 2 ** 31 - 1, 2 ** 31 + 5]) {
      const frame = camp(seed), { phase } = frame.plan, cue = createYetiSpeechCue(), verse = tribeOf(YETI, seed).verse
      show(frame)
      const heard = new Set<string>()
      let sang = 0
      for (let t = ROOM; t < ROOM + 30 * verse; t += 0.11) {
        const singing = frame.walkers.filter((_, i) => songStage.voiceAt(seed, i, t).singing > 0).length
        if (singing) sang++
        yetiSpeechAt(seed, t + phase, cue)
        if (cue.speaker < 0 || cue.elapsed < 0) continue
        expect(singing, `seed ${seed} at ${t - ROOM}`).toBe(0)
        if (cue.kind === 'reply') heard.add(cue.meaning)
      }
      expect(sang).toBeGreaterThan(100)
      expect(heard, `seed ${seed}`).toEqual(new Set(YETI_MEANINGS))
    }
  })

  it('leaves nearly every rest long enough for a lesson, whatever the tribe', () => {
    let taught = 0, rests = 0
    for (let seed = 0; seed < 300; seed++) {
      const verse = tribeOf(YETI, seed).verse, cue = createYetiSpeechCue()
      for (let v = 0; v < 10; v++) { rests++; if (!yetiSpeechAt(seed, ROOM + v * verse, cue).skipped) taught++ }
    }
    expect(taught / rests).toBeGreaterThan(0.9)
  })

  it('puts the family on the song stage while it is gathered, and takes it off when the camp goes', () => {
    const frame = camp(41)
    show(frame)
    expect(songStage.circles.map(c => [c.tribeSeed, c.burning])).toEqual([[41, true]])
    const quiet = { ...frame, active: false }
    show(quiet)
    expect(songStage.circles[0].burning).toBe(false)
    expect(songStage.voiceAt(41, 0, ROOM).singing).toBe(0)
    // The next world's camp appears before the last one is disposed.
    const next = camp(42)
    show(next)
    hideGathering(quiet)
    expect(songStage.circles.map(c => c.tribeSeed)).toEqual([42])
    hideGathering(next)
    expect(songStage.circles).toHaveLength(0)
  })
})
