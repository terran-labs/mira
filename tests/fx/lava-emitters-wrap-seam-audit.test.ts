import { DataTexture, InstancedBufferAttribute, RedFormat, Scene } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { markRange, uploadChanged } from '../../src/fx/updateRanges'
import { type LavaContact, createLavaMaterial, getLavaContacts, setLavaContacts } from '../../src/fx/material'
import { CRACK_WAKE_MAX, newLavaWakeState, stepLavaWake } from '../../src/fx/lavaWake'
import { Emitters } from '../../src/fx/Emitters'
import { LavaAmbient, ambientCount } from '../../src/fx/LavaAmbient'
import { buildRibbonGeometry, traceDownhill } from '../../src/fx/LavaFlow'
import { LavaSurface } from '../../src/fx/LavaSurface'
import { lavaCrustCracks } from '../../shared/previewParams'

afterEach(() => {
  setLavaContacts([])
  lavaCrustCracks.value = lavaCrustCracks.def.default
})

describe('updateRanges GPU upload bounds guards', () => {
  it('ignores non-finite, negative, or empty markRange calls without corrupting existing ranges', () => {
    const attr = new InstancedBufferAttribute(new Float32Array(12), 3)
    markRange(attr, 0, 3)
    markRange(attr, NaN, 3)
    markRange(attr, 0, NaN)
    markRange(attr, -3, 3)
    markRange(attr, 3, 0)
    markRange(attr, 3, -3)
    expect(attr.updateRanges).toEqual([{ start: 0, count: 3 }])
  })

  it('skips zero/negative/non-finite uploadChanged counts and clamps oversized counts to buffer capacity', () => {
    const attr = new InstancedBufferAttribute(new Float32Array(4 * 3), 3)
    attr.array.fill(1)
    expect(uploadChanged(attr, 0)).toBe(false)
    expect(uploadChanged(attr, -2)).toBe(false)
    expect(uploadChanged(attr, NaN)).toBe(false)
    expect(attr.updateRanges).toEqual([])

    // Oversized count clamps strictly to buffer capacity (12 floats), never overflowing GPU writeBuffer.
    expect(uploadChanged(attr, 999)).toBe(true)
    expect(attr.updateRanges).toEqual([{ start: 0, count: 12 }])
    expect(uploadChanged(attr, 999)).toBe(false)
  })
})

describe('Lava material, wake, emitters, ambient, flow, and surface resilience', () => {
  it('filters non-finite contacts/wakes and guards non-finite dt/level/dim/bed in createLavaMaterial', () => {
    lavaCrustCracks.value = 1
    const surface = createLavaMaterial({ clipmap: true, far: true, shoreline: true })
    try {
      setLavaContacts([
        { x: NaN, y: 0, z: 0, radius: 2, wx: -4, wz: 0, motion: 1 },
        { x: 10, y: 0, z: -10, radius: 0, wx: -4, wz: 0, motion: 1 },
        { x: 1020, y: 1, z: -1020, radius: 2.4, wx: NaN, wz: -3, motion: 2.5 },
      ])
      expect(getLavaContacts()).toHaveLength(1)
      expect(getLavaContacts()[0]).toMatchObject({ x: 1020, y: 1, z: -1020, radius: 2.4, wx: 0, wz: -3, motion: 1 })

      // Non-finite dt, level, dim, and zero-width bed texture never throw or poison state.
      const zeroTex = new DataTexture(new Uint8Array(4), 0, 0, RedFormat)
      surface.setBed({ texture: zeroTex, size: 0, reference: NaN })
      surface.update(NaN, NaN, NaN, NaN)
      surface.update(Infinity, -Infinity, -1, NaN)
      surface.update(1 / 60, 0, 1, 1)
      const drawn = surface.contactState()
      expect(drawn.cracks).toBe(1)
      expect(Number.isFinite(drawn.wakes[0].wx)).toBe(true)
      expect(Number.isFinite(drawn.wakes[0].wz)).toBe(true)
      expect(drawn.wakes[0].motion).toBe(1)
      zeroTex.dispose()
    } finally {
      surface.material.dispose()
    }
  })

  it('recovers stepLavaWake from pre-poisoned state, non-finite dt, and overflow-scale velocities', () => {
    const state = { vx: NaN, vz: Infinity }
    const contact: LavaContact = { x: 0, y: 0, z: 0, radius: 2 }
    stepLavaWake(state, 1e200, -1e200, 1 / 60, contact)
    expect(Number.isFinite(contact.wx)).toBe(true)
    expect(Number.isFinite(contact.wz)).toBe(true)
    expect(Math.hypot(contact.wx!, contact.wz!)).toBeLessThanOrEqual(CRACK_WAKE_MAX + 1e-6)
    expect(contact.motion).toBe(1)

    const clean = newLavaWakeState()
    stepLavaWake(clean, 20, 0, NaN, contact)
    expect(clean).toEqual({ vx: 0, vz: 0 })
    expect(contact).toMatchObject({ wx: 0, wz: 0, motion: 0 })
  })

  it('guards non-finite dt and listener in Emitters, and non-finite inputs/bed in LavaAmbient', () => {
    const scene = new Scene()
    const emitters = new Emitters(scene)
    emitters.addVent({ x: 1020, y: 2, z: -1020 }, { kind: 'flame', radius: 2, height: 6, intensity: 1 })
    emitters.listener.x = NaN
    emitters.listener.y = Infinity
    emitters.listener.z = -Infinity
    emitters.update(NaN)
    emitters.update(-5)
    emitters.update(0.1)
    const state = (emitters as unknown as { state: { clock: number; wind: { x: number; y: number } } }).state
    expect(state.clock).toBeCloseTo(0.1)
    expect(Number.isFinite(state.wind.x)).toBe(true)
    expect(Number.isFinite(state.wind.y)).toBe(true)
    emitters.dispose()

    expect(ambientCount(NaN, 1, 1)).toBe(0)
    expect(ambientCount(2000, NaN, Infinity)).toBe(0)

    const ambient = new LavaAmbient(scene)
    const zeroTex = new DataTexture(new Uint8Array(4), 0, 0, RedFormat)
    ambient.setBed({ texture: zeroTex, size: 0, reference: NaN } as never)
    ambient.on = true
    ambient.update(1 / 60, NaN, NaN, { x: NaN, z: Infinity }, null, true)
    const aState = (ambient as unknown as { state: { level: number; dim: number; wind: { x: number; y: number }; bedFrame: { x: number; y: number; z: number } } }).state
    expect(Number.isFinite(aState.level)).toBe(true)
    expect(Number.isFinite(aState.dim)).toBe(true)
    expect(Number.isFinite(aState.wind.x)).toBe(true)
    expect(Number.isFinite(aState.wind.y)).toBe(true)
    expect(Number.isFinite(aState.bedFrame.x)).toBe(true)
    expect(Number.isFinite(aState.bedFrame.y)).toBe(true)
    expect(Number.isFinite(aState.bedFrame.z)).toBe(true)
    ambient.dispose()
    zeroTex.dispose()
  })

  it('rejects non-finite starts/points in LavaFlow and keeps LavaSurface disposal clean', () => {
    const ground = { size: 100, heightAt: () => 1 }
    expect(() => traceDownhill(ground, { x: NaN, z: 0 })).toThrow()
    expect(() => traceDownhill({ size: 0, heightAt: () => 1 }, { x: 0, z: 0 })).toThrow()
    expect(() => buildRibbonGeometry(ground, [{ x: 0, z: 0 }, { x: NaN, z: 5 }], 2)).toThrow()
    expect(() => buildRibbonGeometry(ground, [{ x: 0, z: 0 }, { x: 5, z: 0 }], 2, NaN)).toThrow()

    const scene = new Scene()
    const surface = new LavaSurface(scene, ground)
    surface.update(NaN)
    expect(Number.isFinite(surface.mesh.position.y)).toBe(true)
    surface.dispose()
    expect(scene.children).toHaveLength(0)
  })
})
