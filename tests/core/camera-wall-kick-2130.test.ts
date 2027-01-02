/**
 * Issue #2130: Keep Rey framed during and after Rift wall kicks between tall towers,
 * on portrait phones and desktop viewports, without ever putting a tower between the
 * camera and Rey or losing Rey off the bottom edge when a rear tower compresses the arm.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, nearCornerFactor } from '../../src/core/ChaseCamera'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) if (p.def.group === 'Camera') params.set(p.def.id, p.def.default)
})

const VIEWPORTS = [
  ['portrait phone (411x796)', 411 / 796],
  ['desktop (16:9)', 16 / 9],
] as const

const WORLD_CLIP_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)

function projectPoint(camera: THREE.PerspectiveCamera, p: THREE.Vector3): THREE.Vector3 {
  camera.updateMatrixWorld(true)
  camera.updateProjectionMatrix()
  return p.clone().project(camera)
}

function assertReyFramedAndClear(
  world: RAPIER.World,
  camera: THREE.PerspectiveCamera,
  rey: Rey,
  label: string,
): void {
  const pos = rey.object.position
  const ndc = projectPoint(camera, pos)
  expect(Number.isFinite(ndc.x + ndc.y + ndc.z), `${label}: finite projection`).toBe(true)
  expect(ndc.z, `${label}: in front of near plane`).toBeGreaterThan(-1)
  expect(ndc.z, `${label}: before far plane`).toBeLessThan(1)
  expect(Math.abs(ndc.x), `${label}: horizontally framed (ndc.x=${ndc.x.toFixed(3)})`).toBeLessThan(0.75)
  expect(ndc.y, `${label}: vertically framed top (ndc.y=${ndc.y.toFixed(3)})`).toBeLessThan(0.85)
  expect(ndc.y, `${label}: vertically framed bottom (ndc.y=${ndc.y.toFixed(3)})`).toBeGreaterThan(-0.85)

  // Lens near-plane sphere must never sit inside a tower or ground collider.
  const nearR = camera.near * nearCornerFactor(camera.fov, camera.aspect)
  const inside = world.intersectionWithShape(
    camera.position,
    camera.quaternion,
    new RAPIER.Ball(Math.max(0.05, nearR - 1e-3)),
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    WORLD_CLIP_GROUPS,
    undefined,
    rey.body,
  )
  expect(inside, `${label}: lens clear of tower/rock colliders`).toBeNull()

  // Line of sight from lens to Rey's chest must not pass through any tower wall.
  const chest = new THREE.Vector3(pos.x, pos.y + 0.3, pos.z)
  const dir = chest.clone().sub(camera.position)
  const dist = dir.length()
  expect(dist, `${label}: positive camera separation`).toBeGreaterThan(0.4)
  dir.divideScalar(dist)
  const occluder = world.castRay(
    new RAPIER.Ray(camera.position, dir),
    Math.max(0.01, dist - 0.45),
    true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    WORLD_CLIP_GROUPS,
    undefined,
    rey.body,
  )
  expect(occluder, `${label}: unobstructed sightline to Rey (dist=${dist.toFixed(2)})`).toBeNull()
}

describe('wall-kick camera framing between tight Rift towers (#2130)', () => {
  it.each(VIEWPORTS)(
    'keeps Rey framed through wall kick and post-landing settle on rising terrain with rear tower (%s)',
    (_vpName, aspect) => {
      const h = harness()
      const camera = new THREE.PerspectiveCamera(80, aspect, 0.5, 2000)
      Object.assign(h.game, { camera })
      // Rising Rift slope behind start (matching #2130 where landing 3.4 m back was +1.23 m higher).
      h.terrain.heightAt = (_x: number, z: number) => (z > 0.5 ? Math.min(18, (z - 0.5) * 0.38) : 0)
      h.terrain.liquidHeightAt = () => -Infinity
      const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number) =>
        h.world.createCollider(
          RAPIER.ColliderDesc.cuboid(hx, hy, hz)
            .setTranslation(x, y, z)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        )
      // Front tall Rift tower to kick off + tall rear tower behind start.
      box(0, 25, -1.6, 4, 25, 0.4)
      box(0, 25, 5.0, 4, 25, 0.4)
      h.world.step()

      const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 1, 0))
      const chase = new ChaseCamera(h.game, h.terrain)
      const input = h.game.input.state
      const tick = (phase: string, step: number) => {
        h.step(rey)
        rey.update(FIXED_DT, 1)
        chase.update(FIXED_DT)
        assertReyFramedAndClear(h.world, camera, rey, `${phase}#${step}`)
      }
      try {
        chase.setVehicle(rey)
        for (let i = 0; i < 35; i++) tick('settle', i)

        // Sprint into the front tower, attach, and wall-kick backward toward the rear tower/slope.
        input.y = 1
        input.sprint = true
        for (let i = 0; i < 45 && !rey.traversal.cliff.mode; i++) tick('approach', i)
        expect(rey.traversal.cliff.mode, 'Rey latches onto front Rift tower').toBeTruthy()

        input.brakes = true
        tick('kick', 0)
        expect(rey.traversal.kicked, 'Rey executes wall kick').toBe(true)
        expect(rey.body.linvel().y, 'upward kick speed').toBeGreaterThan(8)
        expect(rey.body.linvel().z, 'kicks away from front tower').toBeGreaterThan(5)
        input.brakes = false
        input.y = 0
        input.sprint = false

        // Fly through full arc, land within ~4.5 m of start, and hold for 2+ seconds post-kick.
        for (let i = 0; i < 210; i++) tick('post-kick', i)
        expect(rey.object.position.y, 'Rey returned to ground').toBeLessThan(2.0)
        expect(Math.hypot(rey.object.position.x, rey.object.position.z), 'landed near start').toBeLessThan(4.8)
      } finally {
        chase.dispose()
        rey.dispose()
        h.world.free()
      }
    },
  )

  it.each(VIEWPORTS)(
    'keeps Rey framed across two chained kicks between facing Rift towers and full landing (%s)',
    (_vpName, aspect) => {
      const h = harness()
      const camera = new THREE.PerspectiveCamera(80, aspect, 0.5, 2000)
      Object.assign(h.game, { camera })
      const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number) =>
        h.world.createCollider(
          RAPIER.ColliderDesc.cuboid(hx, hy, hz)
            .setTranslation(x, y, z)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        )
      // Two tall facing Rift towers matching rey-parkour-playable-1756 shaft spacing.
      box(0, 25, -1, 8, 25, 0.4)
      box(0, 25, 5, 8, 25, 0.4)
      h.world.step()

      const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 5, 0))
      const chase = new ChaseCamera(h.game, h.terrain)
      const input = h.game.input.state
      const tick = (phase: string, step: number) => {
        h.step(rey)
        rey.update(FIXED_DT, 1)
        chase.update(FIXED_DT)
        assertReyFramedAndClear(h.world, camera, rey, `${phase}#${step}`)
      }
      try {
        chase.setVehicle(rey)
        input.y = 1
        input.sprint = true
        for (let i = 0; i < 16 && !rey.traversal.cliff.mode; i++) tick('latch-1', i)
        expect(rey.traversal.cliff.mode).toBe('sprint')

        // Kick 1 off front tower -> cross shaft -> latch rear tower -> Kick 2 back.
        for (const [kickIdx, sign] of [[1, 1], [2, -1]] as const) {
          input.brakes = true
          tick(`kick-${kickIdx}`, 0)
          expect(rey.traversal.kicked, `kick ${kickIdx} fired`).toBe(true)
          expect(rey.body.linvel().z * sign, `kick ${kickIdx} pushes across shaft`).toBeGreaterThan(0)
          input.brakes = false
          for (let i = 0; i < 40 && !rey.traversal.cliff.mode; i++) tick(`cross-${kickIdx}`, i)
          expect(rey.traversal.cliff.mode, `latched opposite wall after kick ${kickIdx}`).toBe('sprint')
        }

        // Climb back down to the base to release the cliff hold, then settle on the ground,
        // verifying framing through the entire descent and post-landing settle.
        input.y = -1
        input.sprint = false
        for (let i = 0; i < 420 && rey.traversal.cliff.mode; i++) tick('descend', i)
        expect(rey.traversal.cliff.mode, 'Rey released cliff at base').toBeUndefined()
        input.y = 0
        for (let i = 0; i < 90; i++) tick('land', i)
        expect(rey.object.position.y, 'Rey returned to ground after chained kicks').toBeLessThan(2.0)
      } finally {
        chase.dispose()
        rey.dispose()
        h.world.free()
      }
    },
  )

  it.each(VIEWPORTS)(
    'keeps Rey framed even under manual camera lock when a tight rear tower compresses the arm (%s)',
    (_vpName, aspect) => {
      const h = harness()
      const camera = new THREE.PerspectiveCamera(80, aspect, 0.5, 2000)
      Object.assign(h.game, { camera })
      const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number) =>
        h.world.createCollider(
          RAPIER.ColliderDesc.cuboid(hx, hy, hz)
            .setTranslation(x, y, z)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        )
      // Tight rear tower just 1.65 m behind Rey, compressing the boom near hull.exit.
      box(0, 20, 2.05, 5, 20, 0.4)
      h.world.step()

      const rey = new Rey(h.game, h.terrain, new THREE.Vector3(0, 1, 0))
      const chase = new ChaseCamera(h.game, h.terrain)
      try {
        chase.setVehicle(rey)
        // Small manual camera touch latches manualArm = true (within autoDelay), testing
        // the distinct short-arm framing guard that #2104's pivot-aim alone does not cover.
        chase.look(1, 0)
        for (let i = 0; i < 35; i++) {
          h.step(rey)
          rey.update(FIXED_DT, 1)
          chase.update(FIXED_DT)
          assertReyFramedAndClear(h.world, camera, rey, `tight-rest#${i}`)
        }
        // Simulate a fast wall-kick jump and hard descent/landing right in front of the rear tower.
        rey.body.setLinvel({ x: 0, y: 11.2, z: 0 }, true)
        for (let i = 0; i < 210; i++) {
          h.step(rey)
          rey.update(FIXED_DT, 1)
          chase.update(FIXED_DT)
          assertReyFramedAndClear(h.world, camera, rey, `tight-jump#${i}`)
        }
        expect(rey.object.position.y, 'Rey returned to ground').toBeLessThan(2.0)
      } finally {
        chase.dispose()
        rey.dispose()
        h.world.free()
      }
    },
  )
})
