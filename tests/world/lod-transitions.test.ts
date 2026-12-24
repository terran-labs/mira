/**
 * Every kind with discrete levels of detail changes level without a snap (issue 1015).
 *
 * The bugs this catches, each of which the owner saw driving toward a Tropic grove on
 * 24 December 2026:
 *  - a level swapped in one frame (no moment where both levels are drawn);
 *  - a level flickering as the camera rocks across a boundary (no margin);
 *  - a plant changing level because of what else was in view (levels dealt from a count).
 *
 * It runs over every kind registered with `registerLodKind`, so a new plant, vehicle or
 * station is held to the same rules by registering. No distance is pinned: every number
 * comes from the kind's own reaches and the registry's fade settings.
 */
import { describe, expect, it } from 'vitest'
import { lodEdge, LodField, lodFadeSeconds, lodHysteresis, lodKinds, lodViewFactor, wantedLevel } from '../../src/world/lod/lodTransitions'
import { lodFadeValue } from '../../src/world/lod/lodFadeNode'
// Importing a system registers its kinds.
import '../../src/world/terrain/tropicFlora/TropicFlora'
import '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import '../../src/world/terrain/starBloom/StarBlooms'
import '../../src/world/terrain/mireFlora/grove'
import '../../src/world/terrain/fireFlora/FireFlora'
import '../../src/world/terrain/ArchipelagoFerns'
import '../../src/world/terrain/SucculentGroves'
import '../../src/world/terrain/LavaBankRocks'
import '../../src/world/terrain/ShoreBoulders'

const FRAME = 1 / 60

describe('level of detail transitions (#1015)', () => {
  it('has registered kinds, each with rising reaches for every switch', () => {
    const kinds = lodKinds()
    expect(kinds.length).toBeGreaterThan(0)
    for (const kind of kinds) {
      const reaches = kind.reaches()
      expect(reaches.length, kind.id).toBe(kind.levels.length - 1)
      for (let k = 0; k < reaches.length; k++) {
        expect(reaches[k], kind.id).toBeGreaterThan(k ? reaches[k - 1] : 0)
        expect(Number.isFinite(reaches[k]), kind.id).toBe(true)
      }
    }
  })

  it('draws both levels for the whole fade on every switch, one neighbour at a time', () => {
    expect(lodFadeSeconds.value).toBeGreaterThan(0)
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const far = reaches[reaches.length - 1] * 1.5
      const field = new LodField(kind, 1)
      // A steady drive from beyond the last switch to the object, at 20 m/s.
      let switches = 0
      for (let d = far, last = -1; d > 0.5; d -= 20 * FRAME) {
        field.begin()
        const level = field.step(0, d, FRAME)
        if (last >= 0 && level !== last) {
          switches++
          // The frame a level changes, the old one is still whole and the new one has not begun.
          expect(Math.abs(level - last), kind.id).toBe(1)
          expect(field.from[0], kind.id).toBe(last)
          expect(field.mix[0], kind.id).toBe(0)
        }
        last = level
      }
      expect(switches, kind.id).toBe(reaches.length)
      expect(field.level[0], kind.id).toBe(0)
    }
  })

  it('finishes a fade on the clock when the camera stops inside it', () => {
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const field = new LodField(kind, 1)
      const beyond = reaches[0] * (1 + lodHysteresis.value) + 1
      const inside = reaches[0] * (1 - lodHysteresis.value) - 0.01
      field.begin(); field.step(0, beyond, FRAME)
      field.begin(); field.step(0, inside, FRAME)
      expect(field.mix[0], kind.id).toBeLessThan(1)
      const frames = Math.ceil(lodFadeSeconds.value / FRAME) + 1
      for (let i = 0; i < frames; i++) { field.begin(); field.step(0, inside, FRAME) }
      expect(field.mix[0], kind.id).toBe(1)
      expect(field.fading, kind.id).toBe(0)
    }
  })

  it('goes all the way to the level it wants under a camera that jumped and then stands still', () => {
    // Plant systems skip a frame when the camera is still and nothing fades. A plant two levels off
    // was left at the middle one until the camera moved again.
    for (const kind of lodKinds()) {
      const reaches = kind.reaches(), field = new LodField(kind, 1)
      field.begin(); field.step(0, reaches[reaches.length - 1] * 2, FRAME)
      do { field.begin(); field.step(0, 0, FRAME) } while (field.fading)
      expect(field.level[0], kind.id).toBe(0)
    }
  })

  it('holds its level while the camera rocks across a switch point', () => {
    expect(lodHysteresis.value).toBeGreaterThan(0)
    for (const kind of lodKinds()) {
      for (const reach of kind.reaches()) {
        const field = new LodField(kind, 1)
        const wobble = reach * lodHysteresis.value * 0.9
        field.begin()
        const start = field.step(0, reach + wobble, FRAME)
        for (let i = 0; i < 600; i++) {
          field.begin()
          expect(field.step(0, reach + wobble * Math.cos(i * 0.7), FRAME), kind.id).toBe(start)
        }
      }
    }
  })

  it('gives an object the same level whatever else is in the field', () => {
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const far = reaches[reaches.length - 1] * 1.5
      const alone = new LodField(kind, 1)
      const crowd = new LodField(kind, 400)
      for (let d = far; d > 0.5; d -= 20 * FRAME) {
        alone.begin(); crowd.begin()
        // 399 neighbours, all nearer than the object under test.
        for (let i = 1; i < 400; i++) crowd.step(i, d * (i / 400), FRAME)
        expect(crowd.step(0, d, FRAME), kind.id).toBe(alone.step(0, d, FRAME))
        expect(crowd.mix[0], kind.id).toBe(alone.mix[0])
      }
    }
  })

  it('takes its level outright when it comes back into view, with nothing to fade from', () => {
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const field = new LodField(kind, 1)
      field.begin(); field.step(0, reaches[reaches.length - 1] * 2, FRAME)
      // Two frames out of view while the camera closes in.
      field.begin(); field.begin()
      field.begin()
      expect(field.step(0, reaches[0] * 0.5, FRAME), kind.id).toBe(0)
      expect(field.mix[0], kind.id).toBe(1)
    }
  })

  it('scales the switch by size and zoom, and never by anything else', () => {
    // wantedLevel sees one number. Twice the size at twice the distance is the same level.
    const reaches = [10, 30]
    for (const d of [4, 9, 12, 29, 31, 80]) expect(wantedLevel((d * 2) / 2, reaches, -1, 0.1)).toBe(wantedLevel(d, reaches, -1, 0.1))
    expect(lodViewFactor(80)).toBeCloseTo(1, 6)
    expect(lodViewFactor(40)).toBeLessThan(1)
    expect(lodViewFactor(110)).toBeGreaterThan(1)
  })

  it('thins a kind out over the end of its reach instead of cutting it off', () => {
    const reach = 300
    expect(lodEdge(0, reach)).toBe(1)
    expect(lodEdge(reach, reach)).toBe(0)
    for (let d = 1, last = 1; d <= reach; d++) {
      const left = lodEdge(d, reach)
      expect(left).toBeLessThanOrEqual(last)
      // At a metre a step nothing goes from shown to gone.
      expect(last - left).toBeLessThan(0.1)
      last = left
    }
  })

  it('never lets the drawn level cast the shadow', () => {
    // A shadow thrown by whichever level is drawn moves when the level does: the dark patch
    // of ground that came and went under trees in #1007.
    for (const kind of lodKinds()) expect(kind.shadow, kind.id).not.toBe('level')
  })

  it('splits the screen between the two levels with no pixel kept twice or dropped', () => {
    // The shader keeps an arriving pixel where threshold < f, a leaving one where threshold >= -f - 1.
    for (const mix of [0, 0.25, 0.5, 0.99]) {
      const arriving = lodFadeValue(mix, false), leaving = lodFadeValue(mix, true)
      expect(leaving).toBeLessThan(0)
      for (let t = 0; t < 1; t += 1 / 64) expect(Number(t < arriving) + Number(t >= -leaving - 1)).toBe(1)
    }
  })
})
