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
import { MUSHROOM_CAP_COLLIDER, bendMushroomColliders, mushroomCapBounds, mushroomCapColliders, mushroomColliders, type MushroomContact } from '../../src/world/terrain/mushroomContact'
import { SpringFlora, capUnderWheel } from '../../src/world/terrain/springFlora'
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

// Bug: the cheap reject before a chassis is tested against each cap piece (springFlora) skipping a
// piece it touches, so a vehicle passes through the cap. Every piece must lie inside the sphere.
it('every piece of a cap lies inside the sphere its contact checks skip outside of, at rest and bent', async () => {
  await initPhysics()
  for (const style of [0, 1, 2]) for (const scale of [1.5, 2]) for (const lean of [0, .35]) {
    const m = contact(style, scale)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(3, 1, -2))
      for (const desc of mushroomColliders(m)) world.createCollider(desc, body)
      if (lean) bendMushroomColliders(body, m, lean, 0, lean)
      world.step()
      const b = mushroomCapBounds(m), first = body.collider(MUSHROOM_CAP_COLLIDER)
      const t = first.translation(), r = first.rotation(), q = new THREE.Quaternion(r.x, r.y, r.z, r.w)
      const centre = new THREE.Vector3(b.x, b.y, b.z).applyQuaternion(q).add(new THREE.Vector3(t.x, t.y, t.z))
      for (let i = 0; i < mushroomCapColliders(body, m); i++) {
        const col = body.collider(MUSHROOM_CAP_COLLIDER + i), label = `style ${style} scale ${scale} bend ${lean} piece ${i}`
        const ct = col.translation(), cr = col.rotation(), cq = new THREE.Quaternion(cr.x, cr.y, cr.z, cr.w)
        const v = (col.shape as RAPIER.ConvexPolyhedron).vertices
        expect(v?.length, label).toBeGreaterThan(0)
        for (let k = 0; k < v.length; k += 3) {
          const p = new THREE.Vector3(v[k], v[k + 1], v[k + 2]).applyQuaternion(cq).add(new THREE.Vector3(ct.x, ct.y, ct.z))
          expect(p.distanceTo(centre), label).toBeLessThanOrEqual(b.r + 1e-4)
        }
      }
    } finally { world.free() }
  }
})

// Bug: a wheel pressed against a cap's rim from the side, or caught under its lip, was counted as
// weight on the cap and held it tipped toward the vehicle (an Omega nosed against a rim, round 3).
it('only a wheel with the cap below it, along the vehicle\'s down axis and gravity, stands on the cap', async () => {
  await initPhysics()
  for (const style of [0, 1, 2]) {
    const m = contact(style, 1.5)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
      for (const desc of mushroomColliders(m)) world.createCollider(desc, body)
      world.step()
      const pieces: RAPIER.Collider[] = []
      for (let i = 0; i < mushroomCapColliders(body, m); i++) pieces.push(body.collider(MUSHROOM_CAP_COLLIDER + i))
      const r = .4, out = new THREE.Vector3(), level = new THREE.Vector3(0, -1, 0)
      const stands = (hub: THREE.Vector3, down = level) => pieces.some(c => capUnderWheel(c, hub, down, r, out))
      const isCap = (c: RAPIER.Collider) => pieces.includes(c)
      for (let k = 0; k < 8; k++) {
        const a = k / 8 * Math.PI * 2, ux = Math.cos(a), uz = Math.sin(a), label = `style ${style} bearing ${k}`
        // On the dome halfway out, resting level and tilted 20° with the slope (its down axis leans in toward the cap's axis).
        const top = world.castShape({ x: ux * m.cap * .5, y: 30, z: uz * m.cap * .5 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: -1, z: 0 },
          new RAPIER.Ball(r), 0, 60, true, undefined, undefined, undefined, undefined, isCap)
        expect(top, label).not.toBeNull()
        const resting = new THREE.Vector3(ux * m.cap * .5, 30 - top!.time_of_impact, uz * m.cap * .5)
        expect(stands(resting), `${label}: resting on the dome`).toBe(true)
        expect(stands(resting, new THREE.Vector3(-ux * Math.sin(.35), -Math.cos(.35), -uz * Math.sin(.35))), `${label}: tilted with the slope`).toBe(true)
        // The rim: the outermost point of the cap on this bearing, found by casting a ball inward at each height
        // from the ground up (a bell cap's lip hangs below its neck).
        let rim: { p: THREE.Vector3, y: number, toi: number } | null = null
        for (let y = 0; y <= m.height; y += .05) {
          const hit = world.castShape({ x: ux * (m.cap + 3), y, z: uz * (m.cap + 3) }, { x: 0, y: 0, z: 0, w: 1 }, { x: -ux, y: 0, z: -uz },
            new RAPIER.Ball(r), 0, 10, true, undefined, undefined, undefined, undefined, isCap)
          if (hit && (!rim || hit.time_of_impact < rim.toi)) {
            const d = m.cap + 3 - hit.time_of_impact
            rim = { p: new THREE.Vector3(ux * d, y, uz * d), y, toi: hit.time_of_impact }
          }
        }
        expect(rim, label).not.toBeNull()
        // Pressed against the rim from the side: the cap is beside the wheel, not under it.
        expect(stands(rim!.p), `${label}: against the rim`).toBe(false)
        // Caught under the lip, a wheel's radius below the rim and a little inward.
        const under = new THREE.Vector3(ux * (rim!.p.length() - .3), rim!.y - r - .1, uz * (rim!.p.length() - .3))
        expect(stands(under), `${label}: under the lip`).toBe(false)
        // Stood on its tail against the rim, belly to the cap: the rim is along the vehicle's down
        // axis, but carries none of its weight.
        expect(stands(rim!.p, new THREE.Vector3(-ux, 0, -uz)), `${label}: on its tail against the rim`).toBe(false)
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
