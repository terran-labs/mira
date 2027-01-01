/**
 * Issue 656: Omega chassis collider alignment against drawn body across all 4 builds,
 * plus rear-spare wall-contact and kerb-climbing physics invariants and anchor sync.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Omega, OMEGA_MASS } from '../../src/vehicles/omega/Omega'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, omegaContactHull, omegaMainCollider, omegaSkidWedges, omegaSpareCollider } from '../../src/vehicles/omega/omegaChassis'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)

/** Combined local-frame AABB of all non-sensor colliders attached to `body`. */
function colliderBounds(body: RAPIER.RigidBody): THREE.Box3 {
  const box = new THREE.Box3()
  const v = new THREE.Vector3()
  const pos = body.translation()
  const rot = body.rotation()
  const qInv = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w).invert()
  const tBody = new THREE.Vector3(pos.x, pos.y, pos.z)
  for (let i = 0; i < body.numColliders(); i++) {
    const col = body.collider(i)
    if (col.isSensor()) continue
    const cp = col.translation()
    const cr = col.rotation()
    const localPos = new THREE.Vector3(cp.x, cp.y, cp.z).sub(tBody).applyQuaternion(qInv)
    const localQuat = qInv.clone().multiply(new THREE.Quaternion(cr.x, cr.y, cr.z, cr.w))
    const shape = col.shape as unknown as {
      halfExtents?: { x: number; y: number; z: number }
      vertices?: Float32Array
    }
    if (shape.halfExtents) {
      const h = shape.halfExtents
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        v.set(sx * h.x, sy * h.y, sz * h.z).applyQuaternion(localQuat).add(localPos)
        box.expandByPoint(v)
      }
    } else if (shape.vertices) {
      const verts = shape.vertices
      for (let k = 0; k < verts.length; k += 3) {
        v.set(verts[k], verts[k + 1], verts[k + 2]).applyQuaternion(localQuat).add(localPos)
        box.expandByPoint(v)
      }
    }
  }
  return box
}

/** Local-frame AABB of visible solid body meshes (excluding wheels, driver, exhaust plumes). */
function drawnSolidBounds(root: THREE.Object3D, exclude: (o: THREE.Object3D) => boolean): { box: THREE.Box3; bellyMinY: number } {
  root.updateMatrixWorld(true)
  const inv = root.matrixWorld.clone().invert()
  const box = new THREE.Box3()
  let bellyMinY = Infinity
  const v = new THREE.Vector3()
  const walk = (o: THREE.Object3D) => {
    if (!o.visible || exclude(o)) return
    if (o instanceof THREE.Mesh) {
      const pos = o.geometry.attributes.position as THREE.BufferAttribute | undefined
      if (pos) {
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(inv)
          box.expandByPoint(v)
          // Inboard of the suspension control arms (|x| >= 0.50) and flexible mudflaps (|x| > 0.90).
          if (Math.abs(v.x) < 0.45 && v.y < bellyMinY) bellyMinY = v.y
        }
      }
    }
    for (const c of o.children) walk(c)
  }
  walk(root)
  return { box, bellyMinY }
}

describe('Omega chassis collider alignment (issue 656)', () => {
  const BUILDS = OMEGA_BUILDS.map(b => [b.name, b.id] as const)

  it.each(BUILDS)('%s: sculpted body fits tightly inside non-sensor colliders with anchors and bump clearance intact', async (_name, id) => {
    const h = harness()
    const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    try {
      const [base, delta] = await loadOmegaShape(id)
      omega.craft.attachGlb(base, delta)
      const col = colliderBounds(omega.body)
      const { box: drawn, bellyMinY } = drawnSolidBounds(
        omega.craft.object,
        o => o === omega.craft.driver.object,
      )
      const extra = omega.build.is6x6 ? OMEGA.stretch : 0

      // Main chassis + front/rear skid wedges + spare carrier: four non-sensor colliders, mass unchanged.
      h.world.step()
      expect(omega.body.numColliders()).toBe(4)
      expect(omega.body.mass()).toBeCloseTo(OMEGA_MASS * omega.build.weight, 3)

      // Fore/aft/bottom/top fit tightly (no 20 to 24 cm rear spare or bumper/skid overhang).
      expect(-drawn.min.z - -col.min.z, 'dFront').toBeLessThanOrEqual(0.05)
      expect(drawn.max.z - col.max.z, 'dRear').toBeLessThanOrEqual(0.01)
      expect(col.min.y - bellyMinY, 'dBottom (belly/skids)').toBeLessThanOrEqual(0.065)
      expect(drawn.max.y - col.max.y, 'dTop').toBeLessThanOrEqual(0.02)

      // Anchors stay synced: towHitch sits proud of rear bumper and cleanly below rear spare carrier.
      const nose = omega.noseLocal(new THREE.Vector3())
      const hitch = omega.towHitchLocal(new THREE.Vector3())
      const spare = omegaSpareCollider(extra)
      const spareMinY = spare.center[1] - spare.half[1]
      expect(nose.z).toBeCloseTo(-2.48, 5)
      expect(hitch.z).toBeGreaterThan(2.5 + extra)
      expect(hitch.y).toBeLessThan(spareMinY - 0.15)

      // Full-bump ground clears collider bottom by >= 0.25 m on every config.
      let worstBumpGround = -Infinity
      for (const wheel of omega.wheels) {
        worstBumpGround = Math.max(worstBumpGround, omega.bumpYFor(wheel) - omega.wheelRadius)
      }
      expect(col.min.y - worstBumpGround, 'full-bump belly clearance').toBeGreaterThanOrEqual(0.25)

      // Tyre outer face stays outside collider half-width so side-lying shoulder catch still bites.
      const tyreOuterX = omega.hubX + (OMEGA.wheelWidth * omega.build.width) / 2
      expect(tyreOuterX).toBeGreaterThan(col.max.x)

      // Main cuboid and front/rear skid wedges build cleanly.
      const mainSpec = omegaMainCollider(extra)
      expect(mainSpec.half[0]).toBeCloseTo(1.02, 5)
      const [frontWedge, rearWedge] = omegaSkidWedges(extra)
      // A nose-low truck must meet the slope on its slick skid before the grippy sill.
      for (const degrees of [10, 25, 45, 55]) {
        const slope = Math.tan(degrees * Math.PI / 180)
        const lowest = (points: Float32Array) => {
          let y = Infinity
          for (let i = 0; i < points.length; i += 3) y = Math.min(y, points[i + 1] + points[i + 2] * slope)
          return y
        }
        expect(lowest(frontWedge)).toBeLessThan(lowest(omegaContactHull(extra)))
      }
      expect(rearWedge.length).toBe(8 * 3)
    } finally {
      omega.dispose()
      h.world.free()
    }
  })

  it.each([['Standard 4x4', 0], ['Leviathan 6x6', 3]] as const)(
    '%s: backing into a vertical wall stops on the rear spare carrier instead of burying it',
    (_name, id) => {
      const h = harness()
      const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 1.4, 0), 0, id)
      omega.isLocal = true
      const extra = omega.build.is6x6 ? OMEGA.stretch : 0
      const wallZ = 5.5 + extra
      // Solid vertical barrier standing behind the truck (+Z is rear).
      h.world.createCollider(
        RAPIER.ColliderDesc.cuboid(6, 2, 0.5)
          .setTranslation(0, 2, wallZ + 0.5)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      )
      h.world.step()
      try {
        // Settle upright on flat ground, then back slowly into the wall.
        h.step(omega, 60)
        expect(omega.body.translation().y).toBeGreaterThan(0.8)
        Object.assign(h.game.input.state, { y: -0.6 })
        h.step(omega, 180)
        const p = omega.body.translation()
        const drawnRearSpareZ = p.z + 2.74 + extra
        // Rear spare carrier contacts the wall cleanly without burying into it.
        expect(drawnRearSpareZ).toBeLessThanOrEqual(wallZ + 0.06)
        expect(drawnRearSpareZ).toBeGreaterThan(wallZ - 0.35)
      } finally {
        omega.dispose()
        h.world.free()
      }
    },
  )

  it('climbs a 0.30 m stepped kerb smoothly without front skid snagging or flipping', () => {
    const h = harness()
    // Raised slab ahead of the truck (-Z is forward): 0.30 m kerb step at z = -6.
    const kerbZ = -6
    const kerbH = 0.30
    const origHeight = h.terrain.heightAt
    h.terrain.heightAt = (x: number, z: number) => (z <= kerbZ ? kerbH : origHeight(x, z))
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(8, kerbH / 2, 50)
        .setTranslation(0, kerbH / 2, kerbZ - 50)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    h.world.step()
    const omega = new Omega(h.game, h.terrain, new THREE.Vector3(0, 1.3, 0), 0, 0)
    omega.isLocal = true
    try {
      h.step(omega, 50)
      Object.assign(h.game.input.state, { y: 0.7 })
      for (let i = 0; i < 200; i++) {
        omega.fixedUpdate(FIXED_DT)
        h.world.step()
        omega.postPhysics(FIXED_DT)
      }
      const p = omega.body.translation()
      const q = omega.body.rotation()
      const upY = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).y
      expect(p.z, 'drove well past the kerb').toBeLessThan(kerbZ - 5)
      expect(p.y, 'resting on elevated kerb deck').toBeGreaterThan(kerbH + 0.8)
      expect(upY, 'stayed upright').toBeGreaterThan(0.95)
    } finally {
      omega.dispose()
      h.world.free()
    }
  })

  it('fleet sanity: Hovercraft solid hull stays matched to its collider', () => {
    const h = harness()
    const hover = new Hovercraft(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
    try {
      const col = colliderBounds(hover.body)
      const { box: drawn } = drawnSolidBounds(hover.object, o => o.name === 'hover-thrust')
      expect(-drawn.min.z - -col.min.z).toBeLessThanOrEqual(0.02)
      expect(drawn.max.z - col.max.z).toBeLessThanOrEqual(0.02)
      expect(col.min.y - drawn.min.y).toBeLessThanOrEqual(0.02)
      expect(drawn.max.y - col.max.y).toBeLessThanOrEqual(0.02)
    } finally {
      hover.dispose()
      h.world.free()
    }
  })
})
