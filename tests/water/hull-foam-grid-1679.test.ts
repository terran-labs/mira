/**
 * Issue #1679: regular grid of white foam dots radiating around vehicles over open water.
 *
 * Two independent faults combined to create the artifact:
 *  1. `hullOf()` in `src/world/terrain/seaShaft.ts` measured each collider's local offset from
 *     world-space `collider.translation() - body.translation()`. Right after `body.setTranslation(...)`
 *     and before `world.step()`, Rapier leaves `collider.translation()` stale at `(0, 0, 0)`,
 *     blowing up the offset, clamping the cached hull permanently to 24 m x 12 m.
 *  2. `ShorelineTile.hulls()` in `src/world/water/shorelineFoam.ts` stamped discrete 0.75 m
 *     circular dots at every 1.5 m `SeaWake` cell center, leaving zero-foam gaps between centers.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import RAPIER from '@dimforge/rapier3d-compat'
import * as T from 'three/webgpu'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { seaWake, WAKE_CELL, type WakeMover } from '../../src/world/terrain/seaWake'
import { buildBedTexture } from '../../src/world/water/surface'
import { ShorelineTile } from '../../src/world/water/shorelineFoam'

function flatBed(elevation: number) {
  const heights = new Float32Array(33 * 33).fill(elevation)
  return buildBedTexture({ heights, resolution: 33, size: 128 }, 0)
}

beforeAll(async () => { await RAPIER.init() })
afterEach(() => { seaWake.clear() })

describe('hullOf before world.step() (#1679)', () => {
  it('measures the exact same off-center rotated cuboid hull before and after world.step() after a far setTranslation', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    try {
      const makeBody = () => {
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
        const desc = RAPIER.ColliderDesc.cuboid(0.85, 0.45, 1.85)
          .setTranslation(0.25, 0.15, -0.35)
          .setRotation({ x: 0, y: Math.sin(0.2), z: 0, w: Math.cos(0.2) })
        world.createCollider(desc, body)
        return body
      }

      const bodyPre = makeBody()
      const bodyPost = makeBody()
      const farPos = { x: -453.2, y: 0.7, z: 792.5 }
      const farRot = { x: 0, y: Math.sin(0.6), z: 0, w: Math.cos(0.6) }

      bodyPre.setTranslation(farPos, true)
      bodyPre.setRotation(farRot, true)
      // Measured BEFORE any world.step() has synced collider.translation().
      const pre = hullOf(bodyPre)

      bodyPost.setTranslation(farPos, true)
      bodyPost.setRotation(farRot, true)
      world.step()
      const post = hullOf(bodyPost)

      expect(pre.halfLength).toBeCloseTo(post.halfLength, 5)
      expect(pre.halfWidth).toBeCloseTo(post.halfWidth, 5)
      expect(pre.halfHeight).toBeCloseTo(post.halfHeight, 5)
      expect(pre.halfLength).toBeLessThan(3.0)
      expect(pre.halfWidth).toBeLessThan(2.5)
      expect(pre.halfHeight).toBeLessThan(1.0)
    } finally {
      world.free()
    }
  })
})

describe('ShorelineTile bilinear hull foam seeding (#1679)', () => {
  const deep = flatBed(-8)
  const dry = flatBed(2)

  it('produces a smooth interior foam sheet across a uniform 6 x 6 cell cover change with no zero gaps between centers', () => {
    const tile = new ShorelineTile()
    const scene = new T.Scene()
    seaWake.clear()
    tile.update(0, 0, 0, 0, deep, scene)

    // Uniform cover of 0.28 (strength = 0.28 * 2.5 = 0.70, below the 0.80 cap) over >= 6 x 6 wake cells.
    const sheet: WakeMover = {
      x: 0, y: 0, z: 0,
      vx: 0, vy: 0, vz: 0,
      fx: 0, fz: 1,
      halfLength: 8, halfWidth: 8, halfHeight: 1,
      w: 0.28,
    }
    seaWake.update(1 / 60, 0, 0, [sheet], 1)
    // Confirm the inner 6 x 6 wake cells all have uniform cover.
    for (let cz = -3; cz < 3; cz++) {
      for (let cx = -3; cx < 3; cx++) {
        expect(seaWake.coverAt((cx + 0.5) * WAKE_CELL, (cz + 0.5) * WAKE_CELL)).toBeCloseTo(0.28, 5)
      }
    }

    tile.update(0, 0, 0, 1 / 60, deep, scene)

    // Sample every foam texel inside the inner 6 x 6 cell interior ([-3.75, +3.75]^2, covering centers, edges, and midpoints).
    let min = Infinity, max = -Infinity, samples = 0
    for (let j = 0; j < 256; j++) {
      const pz = tile.z + (j + 0.5) / 4
      if (Math.abs(pz) > 3.75) continue
      for (let i = 0; i < 256; i++) {
        const px = tile.x + (i + 0.5) / 4
        if (Math.abs(px) > 3.75) continue
        const d = tile.density(i, j)
        min = Math.min(min, d)
        max = Math.max(max, d)
        samples++
      }
    }
    expect(samples).toBeGreaterThanOrEqual(800)
    expect(min).toBeGreaterThan(0.55)
    expect((max - min) / max).toBeLessThan(0.05)
  })

  it('preserves the wet mask, surface level check, strength limit, and stationary-hull decay', () => {
    const scene = new T.Scene()
    const mover: WakeMover = {
      x: 0, y: 0, z: 0,
      vx: 0, vy: 0, vz: 0,
      fx: 0, fz: 1,
      halfLength: 4, halfWidth: 3, halfHeight: 0.8,
      w: 1,
    }

    // Wet mask: dry bed must stay at zero foam.
    const dryTile = new ShorelineTile()
    seaWake.clear()
    dryTile.update(0, 0, 0, 0, dry, scene)
    seaWake.update(1 / 60, 0, 0, [mover], 1)
    dryTile.update(0, 0, 0, 1 / 60, dry, scene)
    expect(dryTile.density(128, 128)).toBe(0)
    expect(dryTile.active).toBe(false)

    // Level check: hull flying well above the surface must not seed water foam.
    const highTile = new ShorelineTile()
    seaWake.clear()
    highTile.update(0, 0, 0, 0, deep, scene)
    seaWake.update(1 / 60, 0, 0, [{ ...mover, y: 3.0 }], 1)
    highTile.update(0, 0, 0, 1 / 60, deep, scene)
    expect(highTile.density(128, 128)).toBe(0)
    expect(highTile.active).toBe(false)

    // Strength cap (<= 0.80) and parked-hull decay when cover stops changing.
    const tile = new ShorelineTile()
    seaWake.clear()
    tile.update(0, 0, 0, 0, deep, scene)
    seaWake.update(1 / 60, 0, 0, [mover], 1)
    tile.update(0, 0, 0, 1 / 60, deep, scene)
    let peak = 0
    for (let j = 100; j < 156; j++) {
      for (let i = 100; i < 156; i++) peak = Math.max(peak, tile.density(i, j))
    }
    expect(peak).toBeGreaterThan(0.7)
    expect(peak).toBeLessThanOrEqual(0.8 + 1e-6)

    // Holding the exact same parked cover must not keep re-seeding foam.
    for (let step = 2; step <= 180; step++) {
      seaWake.update(1 / 60, 0, 0, [mover], 1)
      tile.update(0, 0, 0, step / 60, deep, scene)
    }
    expect(tile.density(128, 128)).toBeLessThan(0.1)
  })
})
