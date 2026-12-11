/**
 * Giant mushroom caps as wheels meet them (issue 625).
 *
 * Bugs these catch: a wheel sinking into a drawn cap or hanging inside its lip because the
 * collider is a coarse hull of the shape (the owner, 11 December 2026: "the mushroom's collider
 * doesn't seem to actually match the mushroom's surface"); a vehicle falling through a cap,
 * being launched by it or stuck on it; a cap that stays bent after the vehicle leaves.
 */
import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { params } from '../../shared/params'
import { mushroomSpringUpgrade, mushroomWheelGive } from '../../shared/previewParams'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import { GROTTO_HEIGHT, GROTTO_LODS, buildGrottoContactShape, buildGrottoShroom } from '../../src/world/terrain/grottoShapes'
import { MUSHROOM_CAP_COLLIDER, bendMushroomColliders, mushroomCapColliders, mushroomColliders, type MushroomContact } from '../../src/world/terrain/mushroomContact'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { spawn } from '../vehicles/miraScenarios'

const SEED = 27

function contact(style: number, scale: number): MushroomContact {
  const { profile } = buildGrottoContactShape(style, 0, SEED)
  return {
    profile, scale, horizontalScale: scale, verticalScale: scale, yaw: 0.6,
    height: GROTTO_HEIGHT * scale, stem: profile.stemRadius * scale, cap: profile.capRadius * scale, neckHeight: profile.neck[1] * scale,
  }
}

/** The finest drawn cap, posed as the GPU poses it: yaw and scale, the spring's tilt, then the cap's rigid neck correction. */
function drawnCap(style: number, m: MushroomContact, lean: number) {
  const shape = buildGrottoShroom(style, 0, SEED, GROTTO_LODS - 1)
  const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, -1), lean)
  const matrix = new THREE.Matrix4().compose(new THREE.Vector3(),
    tilt.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), m.yaw!)), new THREE.Vector3(m.scale, m.scale, m.scale))
  const delta = new THREE.Vector3(0, 1, 0).applyQuaternion(tilt).sub(new THREE.Vector3(0, 1, 0))
  const position = new Float32Array(shape.position.length), p = new THREE.Vector3()
  const centre = new THREE.Vector3()
  let count = 0
  for (let i = 0; i < shape.position.length / 3; i++) {
    p.fromArray(shape.position, i * 3).applyMatrix4(matrix)
    if (shape.bio[i * 4] > .64) { p.addScaledVector(delta, -m.scale * shape.bio[i * 4 + 2] * .5); centre.add(p); count++ }
    p.toArray(position, i * 3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setIndex(new THREE.BufferAttribute(shape.index, 1))
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  mesh.updateMatrixWorld()
  return { mesh, centre: centre.divideScalar(count) }
}

it('a wheel standing anywhere on a giant cap stands on its drawn surface, at rest and bent', async () => {
  await initPhysics()
  for (const style of [0, 1, 2]) for (const lean of [0, .35]) {
    const m = contact(style, 1.5)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
      for (const desc of mushroomColliders(m)) world.createCollider(desc, body)
      if (lean) bendMushroomColliders(body, m, lean, 0, lean)
      world.step()
      const cap = new Set<number>()
      for (let i = 0; i < mushroomCapColliders(body, m); i++) cap.add(body.collider(MUSHROOM_CAP_COLLIDER + i).handle)
      const { mesh, centre } = drawnCap(style, m, lean)
      const ray = new THREE.Raycaster(), wheel = new RAPIER.Ball(.4)
      for (const reach of [0, .3, .6, .85]) for (let k = 0; k < 12; k++) {
        const a = k / 12 * Math.PI * 2, x = centre.x + Math.cos(a) * reach * m.cap, z = centre.z + Math.sin(a) * reach * m.cap
        const label = `style ${style} bend ${lean} at ${reach} of the radius, bearing ${k}`
        ray.set(new THREE.Vector3(x, 30, z), new THREE.Vector3(0, -1, 0))
        const drawn = ray.intersectObject(mesh)[0]
        if (!drawn) continue
        const hit = world.castRay(new RAPIER.Ray({ x, y: 30, z }, { x: 0, y: -1, z: 0 }), 60, true, undefined, undefined, undefined, undefined, c => cap.has(c.handle))
        expect(hit, label).not.toBeNull()
        // The collider never lies inside the drawn cap: a wheel resting on it would sink in.
        expect(drawn.point.y - (30 - hit!.timeOfImpact), label).toBeLessThan(.01)
        // A wheel-sized ball dropped onto the collider rests clear of the drawn surface.
        const drop = world.castShape({ x, y: 30, z }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: -1, z: 0 }, wheel, 0, 60, true, undefined, undefined, undefined, undefined, c => cap.has(c.handle))
        expect(drop, label).not.toBeNull()
        const hub = new THREE.Vector3(x, 30 - drop!.time_of_impact, z)
        ray.set(hub, new THREE.Vector3(0, -1, 0))
        expect(ray.intersectObject(mesh)[0]?.distance ?? Infinity, label).toBeGreaterThan(.4 - .01)
      }
    } finally { world.free() }
  }
})

/** Drop a Buggy onto a giant cap off its centre, let it rest, drive it off and let the cap settle. */
async function landOnCap(give: number) {
  const m = contact(0, 1.5)
  const capTop = m.height
  const { bed, b } = await spawn(0, capTop + 2.5)
  const world = bed.game.world, flora = new SpringFlora(world, 1024)
  const before = { upgrade: mushroomSpringUpgrade.value, give: mushroomWheelGive.value }
  let lean = 0, leanOnCap = 0, lowest = Infinity, highest = -Infinity, finite = true
  try {
    params.set(mushroomSpringUpgrade.def.id, 1)
    params.set(mushroomWheelGive.def.id, give)
    // The root sits so the Buggy lands a quarter of the cap's radius off its centre.
    flora.register({ x: -m.cap * .25, y: 0, z: 0, yaw: 0, radius: m.height + m.cap, mushroom: m, visible: () => true,
      shapes: () => [], draw(q) { lean = 2 * Math.acos(Math.min(1, Math.abs(q.w))) } })
    const step = () => {
      flora.step(b.body, FIXED_DT, undefined, () => b.getWaterWheels())
      const p = b.body.translation(), v = b.body.linvel()
      finite &&= Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)
      highest = Math.max(highest, p.y)
      if (Math.hypot(p.x + m.cap * .25, p.z) < m.cap * .5) lowest = Math.min(lowest, p.y)
    }
    bed.run(3, () => { step(); leanOnCap = Math.max(leanOnCap, lean) })
    const resting = b.body.translation().y
    b.input.y = 1
    bed.run(4, step)
    b.input.y = 0
    const off = b.body.translation()
    bed.run(4, step)
    return { m, capTop, resting, lowest, highest, start: capTop + 2.5, off, leanOnCap, leanAfter: lean, finite }
  } finally {
    params.set(mushroomSpringUpgrade.def.id, before.upgrade)
    params.set(mushroomWheelGive.def.id, before.give)
    flora.dispose(); b.dispose(); world.free()
  }
}

for (const give of [0, mushroomWheelGive.def.betaDefault ?? .5]) {
  it(`a Buggy lands on a giant cap, rests on it, drives off and leaves it upright (wheel give ${give})`, async () => {
    const r = await landOnCap(give)
    expect(r.finite).toBe(true)
    // Rests on the cap, not in it: never below the crown less a cap's fall over the landing reach.
    expect(r.resting).toBeGreaterThan(r.capTop - .3)
    expect(r.lowest).toBeGreaterThan(r.capTop - .5)
    // Never launched above where it was dropped from.
    expect(r.highest).toBeLessThanOrEqual(r.start + .05)
    // Drove off the cap onto the ground.
    expect(Math.hypot(r.off.x + r.m.cap * .25, r.off.z)).toBeGreaterThan(r.m.cap)
    // Wheels on the cap move it when the give is on; either way the cap springs back upright.
    if (give > 0) expect(r.leanOnCap).toBeGreaterThan(.005)
    expect(r.leanAfter).toBeLessThan(.02)
  }, 60_000)
}
