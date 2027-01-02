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
import { seaWake, type WakeMover } from '../../src/world/terrain/seaWake'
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

it('keeps real hull pressure out of the shoreline foam tile in open water (#1820)', () => {
  const tile = new ShorelineTile()
  const scene = new T.Scene()
  const bed = flatBed(-8)
  const mover: WakeMover = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 6, fx: 0, fz: 1,
    halfLength: 4, halfWidth: 3, halfHeight: .8, w: 1,
  }
  seaWake.clear()
  tile.update(0, 0, 0, 0, bed, scene)
  for (let frame = 1; frame <= 30; frame++) {
    mover.z += mover.vz / 60
    seaWake.update(1 / 60, 0, 0, [mover], 1)
    expect(seaWake.coverAt(mover.x, mover.z)).toBeGreaterThan(0)
    expect(tile.update(0, 0, 0, frame / 60, bed, scene)).toBe(false)
    expect(tile.active).toBe(false)
  }
  expect(tile.pixels.every((v, i) => i % 2 === 1 || v === 0)).toBe(true)
})
