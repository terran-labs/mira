import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { rigidCurve } from '../../shared/previewParams'
import { chaseRadius } from '../../src/world/curve'
import { camAutoDelay, camSensitivity, ChaseCamera, nearCornerFactor, vehicleRoofTop } from '../../src/core/ChaseCamera'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) if (p.def.group === 'Camera') params.set(p.def.id, p.def.default)
})

const dt = 1 / 60
const degrees = Math.PI / 180
const scenes = ['flat', 'cave', 'bank', 'water', 'deep water', 'lava'] as const
type Scene = typeof scenes[number]

function sweep(scene: Scene, driving: boolean, kind: 'buggy' | 'cyber' | 'omega' = 'buggy', config = 0) {
  const { world, game, terrain } = harness(0, false)
  const camera = new THREE.PerspectiveCamera(80, driving ? 390 / 844 : 16 / 9, 0.5, 2000)
  Object.assign(game, { camera })
  const slope = scene === 'bank' ? 35 * degrees : 0
  const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -slope)
  const bed = scene === 'deep water' || scene === 'lava' ? -24 : scene === 'water' || scene === 'cave' ? -2 : 0
  const floor = (z: number) => bed + Math.tan(slope) * z
  terrain.heightAt = (_, z) => floor(z)
  const rock = (shape: RAPIER.ColliderDesc) => world.createCollider(shape.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  rock(RAPIER.ColliderDesc.cuboid(100, 1, 150).setRotation(rot).setTranslation(0, bed - 1 / Math.cos(slope), 0))
  const surface = bed < 0 ? 0.5 : -Infinity
  terrain.liquidHeightAt = () => surface
  terrain.liquidKindAt = () => scene === 'lava' ? 'lava' : bed < 0 ? 'water' : null
  terrain.hasLava = () => scene === 'lava'
  if (scene === 'cave') {
    // A pool under a low ceiling. The scalar grid sees the hill over the cave.
    terrain.isInsideEnclosureAt = () => true
    terrain.viewHeightAt = () => 18
    rock(RAPIER.ColliderDesc.cuboid(100, 1, 150).setTranslation(0, 6, 0))
  }
  const v = createVehicle(game, terrain, kind, new THREE.Vector3(0, 2, 0), 0, config)
  const chase = new ChaseCamera(game, terrain)
  const velocity = new THREE.Vector3(0, 0, driving ? -6 : 0).applyQuaternion(rot)
  const at = new THREE.Vector3(0, v.restHeight(), 0).applyQuaternion(rot)
  const eye = camera.position, relative = new THREE.Vector3(), last = new THREE.Vector3()
  const forward = new THREE.Vector3()
  const drag = (angle: number) => chase.look(0, -10 * angle / camSensitivity.value)
  let pitch = 0, initial = 0, frame = 0
  let lowest = Infinity
  function step() {
    if (frame++) at.addScaledVector(velocity, dt)
    v.object.position.copy(at)
    v.object.quaternion.copy(rot)
    v.snapPose(at, rot)
    v.body.setLinvel(velocity, true)
    world.step()
    chase.update(dt)
    relative.subVectors(eye, at)
    const r = camera.near * nearCornerFactor(camera.fov, camera.aspect)
    const label = 'frame ' + frame + ' relative eye ' + relative.toArray()
    lowest = Math.min(lowest, eye.y)
    expect(eye.y - r, label).toBeGreaterThanOrEqual((scene === 'lava' ? surface : floor(eye.z)) - 1e-4)
    const hit = world.intersectionWithShape(eye, camera.quaternion, new RAPIER.Ball(r - 1e-4), RAPIER.QueryFilterFlags.EXCLUDE_SENSORS)
    expect(hit, label).toBeNull()
    // The visual tail, including the hitch, can extend past the solid colliders.
    const local = relative.clone().applyQuaternion(rot.clone().invert())
    const tail = Math.max(v.standingPlan().tail, v.towHitchLocal(forward).z)
    expect(
      local.z >= tail + r || local.y >= vehicleRoofTop(v) + r || local.y <= -v.restHeight() - r,
      label,
    ).toBe(true)
    // Option A (#2104): true orbit always re-aims at the world-up pivot so the vehicle stays
    // cleanly inside the view frustum on every frame instead of vanishing out of frame.
    camera.updateMatrixWorld(true)
    camera.updateProjectionMatrix()
    const ndc = at.clone().project(camera)
    expect(ndc.z, `${label} in front of near plane`).toBeGreaterThan(-1)
    expect(ndc.z, `${label} before far plane`).toBeLessThan(1)
    expect(Math.abs(ndc.x), `${label} horizontally in frame`).toBeLessThan(0.85)
    expect(Math.abs(ndc.y), `${label} vertically in frame`).toBeLessThan(0.95)
    if (frame > 1) expect(relative.distanceTo(last), label).toBeLessThan(1)
    last.copy(relative)
    camera.getWorldDirection(forward)
    // The world bends away below this straight drive along -Z.
    const tilt = rigidCurve.value ? relative.z / chaseRadius(terrain.size) : 0
    return (Math.asin(forward.y) + tilt) / degrees
  }
  try {
    chase.setVehicle(v)
    pitch = step()
    expect(eye.y).toBeGreaterThan(surface)
    initial = relative.z
    for (let i = 1; i <= 75; i++) {
      drag(1)
      const next = step()
      expect(next - pitch, 'view reversed at ' + i).toBeGreaterThanOrEqual(-0.05)
      expect(next - pitch, 'view jumped at ' + i).toBeLessThan(2.5)
      pitch = next
    }
    for (let i = 0; i < 60; i++) pitch = step()
    if (scene === 'deep water') {
      // Deep water leaves full room below the floating vehicle along the true orbit ray.
      expect(pitch).toBeCloseTo(75, 0)
    } else if (scene === 'bank') {
      // On a steep rising bank behind the car, re-aiming at the vehicle keeps it framed cleanly.
      expect(Number.isFinite(pitch)).toBe(true)
    } else {
      // On flat, cave, shallow water, and lava, pulling smoothly inward along the orbit ray
      // tilts upward cleanly without floating above the roof and losing the vehicle (#2104).
      expect(pitch).toBeGreaterThan(8)
    }
    if (bed < 0 && scene !== 'lava') expect(lowest).toBeLessThan(surface)
    if (scene !== 'bank' && scene !== 'deep water') {
      expect(relative.z).toBeLessThan(initial)
    }
    const heldPitch = pitch
    // Hold well past automatic follow, including when starting from rest.
    velocity.set(0, 0, -6).applyQuaternion(rot)
    for (let i = 0; i < (camAutoDelay.value + 2) / dt; i++) pitch = step()
    if (scene === 'deep water') {
      expect(pitch).toBeCloseTo(75, 0)
      expect(eye.y).toBeLessThan(surface)
    } else if (scene !== 'bank') {
      expect(pitch).toBeCloseTo(heldPitch, 0)
    }
    if (scene === 'flat' || scene === 'deep water') {
      for (let i = 0; i < 95; i++) { drag(-1); step() }
      for (let i = 0; i < (camAutoDelay.value + 4) / dt; i++) pitch = step()
      expect(Math.abs(pitch)).toBeLessThan(1)
      expect(eye.y).toBeGreaterThan(surface)
    }
  } finally {
    chase.dispose()
    v.dispose()
    world.free()
  }
}

describe('manual upward orbit (#1455)', () => {
  for (const scene of scenes) {
    it('can look up from rest and keep looking up when driving on ' + scene, () => sweep(scene, false))
    it('can look up while driving on ' + scene, () => sweep(scene, true))
  }
  for (const kind of ['cyber', 'omega'] as const) {
    it('clears the ' + kind + ' roof and the longer Leviathan body', () => {
      sweep('flat', false, kind)
      sweep('flat', true, kind, 3)
    })
  }
})
