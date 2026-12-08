/**
 * The chase camera through a hovercraft's breach (issue 456), what must stay true:
 *
 *  - A craft that leaves the sea takes its camera with it. The bug: the camera stayed at the
 *    waterline, looking up through it at a craft 10 m overhead.
 *  - Under water the camera stays under with it, as before.
 *  - A suspension's bounce is followed exactly as gently as it was (issue 279).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { Object3D, PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import { BREACH_OVER, ChaseCamera, breachLensLift, breachLensOver, breachShare, pivotFollowRate, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

beforeEach(() => { for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default) })

/** A hovercraft in submarine mode over a sea whose surface is at 0 and whose bed is 30 m down. */
function sea() {
  const camera = new PerspectiveCamera(60), object = new Object3D()
  const game = { camera, input: { suspended: false } } as unknown as Game
  const terrain = { heightAt: () => -30, liquidHeightAt: () => 0, liquidKindAt: () => 'water' } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  const velocity = { x: 0, y: 0, z: 0 }
  const vehicle = { object, kind: 'hovercraft', wingsOpen: true, body: { linvel: () => velocity } } as unknown as CameraVehicle
  chase.setVehicle(vehicle)
  return { camera, object, chase, vehicle, velocity }
}

describe('how fast the camera\'s height follows', () => {
  it('is what it was for anything a suspension does', () => {
    for (const vy of [0, 0.5, -1.5, 3, -4, 4]) expect(pivotFollowRate(vy)).toBe(7)
  })

  it('quickens with a fast climb or fall, to a limit, and is never slower', () => {
    expect(pivotFollowRate(12)).toBeGreaterThan(pivotFollowRate(6))
    expect(pivotFollowRate(-12)).toBe(pivotFollowRate(12))
    expect(pivotFollowRate(25)).toBeGreaterThan(20)
    expect(pivotFollowRate(500)).toBe(27)
    for (const vy of [Number.NaN, Infinity, -Infinity]) expect(pivotFollowRate(vy)).toBeGreaterThanOrEqual(7)
    let last = 7
    for (let vy = 0; vy < 40; vy += 0.5) { const now = pivotFollowRate(vy); expect(now).toBeGreaterThanOrEqual(last); last = now }
  })
})

describe('the lens of a craft in the air over water', () => {
  it('is left where it is while the craft is in the water or skimming it', () => {
    for (const craft of [-8, -1, 0, 0.6, 1]) expect(breachLensLift(craft, 0, -2, 0.5)).toBe(0)
  })

  it('is raised clear of the water once the craft is 3 m up, and part way between', () => {
    expect(breachLensLift(3, 0, -2, 0.5)).toBeCloseTo(2.5, 9)
    expect(breachLensLift(12, 0, -0.4, 0.5)).toBeCloseTo(0.9, 9)
    const half = breachLensLift(2, 0, -2, 0.5)
    expect(half).toBeGreaterThan(0); expect(half).toBeLessThan(2.5)
    // Never pushed down, and nothing to do once it is clear.
    expect(breachLensLift(12, 0, 4, 0.5)).toBe(0)
  })

  it('rises smoothly with the craft, so the view does not jump', () => {
    let last = 0
    for (let craft = 0; craft <= 4; craft += 0.05) {
      const now = breachLensLift(craft, 0, -2, 0.5)
      expect(now - last).toBeLessThan(0.12); expect(now).toBeGreaterThanOrEqual(last)
      last = now
    }
  })

  it('does nothing where there is no water or a number is not finite', () => {
    expect(breachLensLift(12, -Infinity, -2, 0.5)).toBe(0)
    expect(breachLensLift(Number.NaN, 0, -2, 0.5)).toBe(0)
    expect(breachLensLift(12, 0, Number.NaN, 0.5)).toBe(0)
  })
})

describe('how much of a breach a vehicle is in', () => {
  it('is none under the sea or resting on it, and all of it well up', () => {
    for (const y of [-40, -6, -0.1]) expect(breachShare(y, 0, 0)).toBe(0)
    // A hovercraft on its cushion sits about 1.2 m over the water: nearly none.
    expect(breachShare(1.2, 0, 0)).toBeLessThan(0.12)
    expect(breachShare(6, 0, 0)).toBe(1); expect(breachShare(14, -3, 0)).toBe(1)
  })

  it('starts before a climbing vehicle breaks the surface, and does not for one going down', () => {
    expect(breachShare(-3, 15, 0)).toBeGreaterThan(0.4)
    expect(breachShare(0, 15, 0)).toBe(1)
    expect(breachShare(-3, -15, 0)).toBe(0)
    expect(breachShare(2, -15, 0)).toBe(breachShare(2, 0, 0))
  })

  it('rises smoothly, and is nothing where there is no water or a number is not finite', () => {
    let last = 0
    for (let y = -10; y <= 8; y += 0.05) { const now = breachShare(y, 12, 0); expect(now).toBeGreaterThanOrEqual(last); expect(now - last).toBeLessThan(0.02); last = now }
    expect(breachShare(5, 10, -Infinity)).toBe(0); expect(breachShare(Number.NaN, 10, 0)).toBe(0)
    expect(breachShare(5, Number.NaN, 0)).toBe(breachShare(5, 0, 0))
  })

  it('the lens is raised over the vehicle by that share, and never lowered', () => {
    expect(breachLensOver(10, 6, 1)).toBeCloseTo(4 + BREACH_OVER, 9)
    expect(breachLensOver(10, 6, 0.5)).toBeCloseTo((4 + BREACH_OVER) / 2, 9)
    expect(breachLensOver(10, 14, 1)).toBe(0); expect(breachLensOver(10, 6, 0)).toBe(0)
    expect(breachLensOver(Number.NaN, 6, 1)).toBe(0)
  })
})

describe('a breach, followed', () => {
  /** Drive the craft: forward at 16 m/s, and up from `fromY` at `vy` under gravity. Returns each frame. */
  function run(fromY: number, vy: number, seconds: number, pitch = 0.7) {
    const s = sea(), frames: { craft: number; lens: number }[] = []
    s.object.position.set(0, fromY, 0)
    s.object.rotation.set(pitch, 0, 0)
    s.chase.update(1 / 60)
    // A few seconds cruising level first, so the camera has settled behind the craft, under water.
    s.velocity.z = -16
    for (let i = 0; i < 180; i++) { s.object.position.z -= 16 / 60; s.chase.update(1 / 60) }
    for (let t = 0; t < seconds; t += 1 / 60) {
      s.object.position.z -= 16 / 60
      s.object.position.y = fromY + vy * t - 4.905 * t * t
      s.velocity.y = vy - 9.81 * t
      s.chase.update(1 / 60)
      frames.push({ craft: s.object.position.y, lens: s.camera.position.y })
    }
    return frames
  }

  it('leaves the sea at 25 m/s with its camera: over the water once the craft is well up, and not left far below', () => {
    const frames = run(-4, 25, 2.4)
    const top = Math.max(...frames.map(f => f.craft))
    expect(top).toBeGreaterThan(10)
    for (const f of frames) {
      // The bug: the lens at about the waterline with the craft far overhead.
      if (f.craft > 4) expect(f.lens, `craft at ${f.craft.toFixed(1)} m`).toBeGreaterThan(0.4)
      if (f.craft > 8) expect(f.craft - f.lens, `craft at ${f.craft.toFixed(1)} m`).toBeLessThan(7)
    }
    const high = frames.filter(f => f.craft > 10)
    expect(Math.max(...high.map(f => f.lens))).toBeGreaterThan(5)
  })

  it('rides over the craft from the moment it clears the water to the top, never under it looking up at its belly', () => {
    // The bug seen in a browser on 8 December 2026: the lens 0.3 m under the surface with the craft 3 m up, and 5.5 m under it at the top.
    const frames = run(-12, 25, 3.4)
    let rising = true
    for (const [i, f] of frames.entries()) {
      if (i > 0 && f.craft < frames[i - 1].craft) rising = false
      if (rising && f.craft > 0.5) expect(f.lens, `craft at ${f.craft.toFixed(1)} m`).toBeGreaterThan(f.craft)
      if (rising && f.craft > 0.5) expect(f.lens, `craft at ${f.craft.toFixed(1)} m`).toBeGreaterThan(0.4)
      if (f.craft > 6) expect(f.lens, `craft at ${f.craft.toFixed(1)} m`).toBeGreaterThan(f.craft)
    }
    // And it does not jump there: the lens never moves more than the craft's own pace plus a swing in a frame.
    for (let i = 1; i < frames.length; i++) expect(Math.abs(frames[i].lens - frames[i - 1].lens)).toBeLessThan(1.2)
  })

  it('follows as closely at ten frames a second as at sixty', () => {
    const s = sea()
    s.object.position.set(0, -12, 0); s.chase.update(1 / 60)
    s.velocity.z = -16
    for (let i = 0; i < 180; i++) { s.object.position.z -= 16 / 60; s.chase.update(1 / 60) }
    for (let t = 0; t < 2.4; t += 0.1) {
      s.object.position.z -= 1.6
      s.object.position.y = -12 + 25 * t - 4.905 * t * t
      s.velocity.y = 25 - 9.81 * t
      s.chase.update(0.1)
      if (s.object.position.y > 6) expect(s.camera.position.y).toBeGreaterThan(s.object.position.y)
    }
  })

  it('stays under water with a craft that stays under', () => {
    const frames = run(-6, 0, 0.1, 0)
    for (const f of frames) expect(f.lens).toBeLessThan(0)
  })
})
