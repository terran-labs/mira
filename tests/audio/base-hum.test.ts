/** The space bases' hum (#850): only near machinery, louder close in, changed under a dome. */
import { describe, expect, it } from 'vitest'
import { baseHumMix } from '../../src/audio/BaseHum'
import { BASE_HUM_RANGE, baseHumAt, baseHumSite, newBaseHumSample } from '../../src/world/architecture/baseHum'
import { BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import type { SpaceBasePlacement } from '../../src/world/architecture/spaceBaseLayout'

const SIZE = 4000
const plan = (primitives: unknown[], footprintRadius = 60) => ({ primitives, footprintRadius }) as unknown as SpaceBasePlan
const place = (over: Partial<SpaceBasePlacement> = {}) => ({ x: 100, y: 20, z: -300, yaw: 0, archetype: 'x', look: 0, seed: 1, footprintRadius: 60, plinthRadius: 60, ...over }) as unknown as SpaceBasePlacement
const dome = { kind: 'dome', x: 30, y: 0, z: 10, radius: 18 }
const right = { x: 1, z: 0 }

describe('space base hum', () => {
  // Bug caught: a hum in the open desert, or none at the gate.
  it('is silent out of earshot and rises all the way in', () => {
    const site = baseHumSite(place(), plan([]))!
    const out = newBaseHumSample()
    expect(baseHumAt([site], SIZE, 100 + 60 + BASE_HUM_RANGE + 1, 20, -300, out).near).toBe(0)
    let last = 0
    for (let d = 60 + BASE_HUM_RANGE - 1; d >= 0; d -= 10) {
      const near = baseHumAt([site], SIZE, 100 + d, 20, -300, out).near
      expect(near).toBeGreaterThanOrEqual(last)
      last = near
    }
    expect(last).toBe(1)
    expect(baseHumAt([], SIZE, 100, 20, -300, out).near).toBe(0)
  })
  // Bug caught: a base across the world's seam heard from the far side only.
  it('hears a base across the wrapping seam', () => {
    const site = baseHumSite(place({ x: SIZE / 2 - 10 }), plan([]))!
    expect(baseHumAt([site], SIZE, -SIZE / 2 + 10, 20, -300, newBaseHumSample()).near).toBe(1)
  })
  // Bug caught: the dome sound placed where the dome is not, once the base is turned.
  it('finds the dome where the base was drawn, whatever its yaw', () => {
    for (const yaw of [0, 0.7, Math.PI / 2, -2.2]) {
      const p = place({ yaw }), site = baseHumSite(p, plan([dome]))!
      const c = Math.cos(yaw), s = Math.sin(yaw)
      // The same local-to-world transform SpaceBaseSystem.rebuild uses for ground heights.
      const wx = p.x + dome.x * c + dome.z * s, wz = p.z - dome.x * s + dome.z * c
      const out = newBaseHumSample()
      expect(baseHumAt([site], SIZE, wx, p.y + 2, wz, out).dome).toBe(1)
      expect(baseHumAt([site], SIZE, wx + 30, p.y + 2, wz, out).dome).toBe(0)
    }
  })
  // The owner's rule, "no effects for absent things": a sanctuary has no machinery.
  it('leaves desert sanctuaries quiet and hums at every generated base', () => {
    for (const id of DESERT_SANCTUARY_IDS) expect(baseHumSite(place({ archetype: id }), plan([]))).toBeNull()
    let domes = 0
    for (const id of BASE_ARCHETYPE_IDS) {
      const real = generateWorldSpaceBase(id, 2, 7)
      const site = baseHumSite(place({ archetype: id }), real)!
      expect(site.radius).toBe(real.footprintRadius)
      domes += site.domes.length
    }
    // Bug caught: the plans renaming their dome primitive and every dome going quiet.
    expect(domes).toBeGreaterThan(0)
  })
  it('mixes nothing when off, without air or out of range, and opens under a dome', () => {
    const s = { near: 1, dome: 0, x: 0, z: 0 }
    expect(baseHumMix(s, 0, 0, right, false, 1).gain).toBe(0)
    expect(baseHumMix(s, 0, 0, right, true, 0).gain).toBe(0)
    expect(baseHumMix({ ...s, near: 0 }, 0, 0, right, true, 1).gain).toBe(0)
    const open = { ...baseHumMix(s, 0, 0, right, true, 1) }
    const under = baseHumMix({ ...s, dome: 1 }, 0, 0, right, true, 1)
    expect(open.gain).toBeGreaterThan(0)
    expect(under.cutoff).toBeGreaterThan(open.cutoff)
    expect(under.ring).toBeGreaterThan(open.ring)
    expect(under.vent / under.gain).toBeGreaterThan(open.vent / open.gain)
    for (const v of Object.values(baseHumMix({ near: NaN, dome: NaN, x: NaN, z: NaN }, NaN, NaN, right, true, NaN))) expect(Number.isFinite(v)).toBe(true)
  })
})
