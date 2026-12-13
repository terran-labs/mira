/**
 * The Energy Grapple on every vehicle (#579, #657): each registered kind as the puller and as the
 * target, across all four facing orientations (target ahead/behind the puller, puller in front of
 * or behind the target).
 *
 * Bugs caught:
 * - #579: hooked from in front, the cord ran through the target's body to its rear receiver.
 * - #657: hooking a vehicle ahead drew and pulled from the puller's rear tow receiver through its
 *   own body instead of its front grapple point (noseLocal).
 *
 * At the catch, the line between the puller's end and the target's end passes through neither
 * vehicle's colliders (with Jet staying on its centre of mass per the owner's #579 amendment, and
 * a Zorbed puller staying on its outer shell point).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Bungee, type BungeeVehicle } from '../../src/weapons/bungee/Bungee'
import { zorbShellPoint } from '../../src/weapons/bungee/rope'
import { noseWorld, towHitchWorld } from '../../src/weapons/nose'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
const saved = new Map<string, unknown>()
afterEach(() => {
  vi.unstubAllGlobals()
  for (const [key, value] of saved) params.set(key, value as never)
  saved.clear()
})

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(v => v.kind)
/** How far before an anchor the line may first meet that vehicle, metres: the anchor's own surface. */
const SURFACE = 0.05

function enableVehicleGrapple() {
  for (const key of ['bungee.allowed', 'bungee.vehicles']) {
    if (!saved.has(key)) saved.set(key, params.get(key)!.value)
    params.set(key, true)
  }
}

function setPose(v: Vehicle, x: number, y: number, z: number, yaw: number) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
  v.body.setTranslation({ x, y, z }, true)
  v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  v.object.position.set(x, y, z)
  v.object.quaternion.copy(q)
}

function rig(pullerKind: VehicleKind, targetKind: VehicleKind) {
  const h = harness(9.81, false)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = h.game as unknown as Game & { time: number; camera: THREE.PerspectiveCamera; input: { state: { fire: boolean } } }
  game.time = 0
  game.camera = new THREE.PerspectiveCamera()
  ;(game as unknown as { canvas: object }).canvas = {}
  Object.assign(game.input, { state: { ...(game.input as { state: object }).state, fire: false } })
  const puller = createVehicle(game, h.terrain, pullerKind, new THREE.Vector3(0, 20, 0), 0)
  const target = createVehicle(game, h.terrain, targetKind, new THREE.Vector3(0, 20, -14), 0)
  for (const v of [puller, target]) { v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setGravityScale(0, true) }
  h.world.propagateModifiedBodyPositionsToColliders()
  h.world.step()
  const byId = (id: number): Vehicle | undefined => id === 1 ? puller : id === 2 ? target : undefined
  const grapple = new Bungee(game, {
    self: () => 1, vehicleOf: id => byId(id) as BungeeVehicle | undefined,
    idOfBody: handle => handle === target.body.handle ? 2 : handle === puller.body.handle ? 1 : null,
    owns: () => true, lagOf: () => 0, wrapSize: () => 0, now: () => game.time,
    inHand: () => true,
  }, { addEventListener() {} } as unknown as Window)
  const close = () => { grapple.dispose(); puller.dispose(); target.dispose(); h.world.free() }
  return { world: h.world, game, puller, target, grapple, close }
}

describe('the grapple leaves the facing end of the puller and holds the facing end of the target, clear of both bodies (#579, #657)', () => {
  for (const targetKind of KINDS) {
    it.each(KINDS)(`%s hooking a ${targetKind} across all 4 facing orientations`, (pullerKind) => {
      enableVehicleGrapple()
      const r = rig(pullerKind, targetKind)
      try {
        for (const pullerFacing of ['ahead', 'behind'] as const) {
          for (const targetFrom of ['front', 'behind'] as const) {
            r.grapple.reset()
            // Puller at origin facing -Z (target ahead) or +Z (target behind).
            // Target at z = -14 facing +Z (front faces puller) or -Z (rear faces puller).
            setPose(r.puller, 0, 20, 0, pullerFacing === 'ahead' ? 0 : Math.PI)
            setPose(r.target, 0, 20, -14, targetFrom === 'front' ? Math.PI : 0)
            r.world.propagateModifiedBodyPositionsToColliders()

            // Aimed from where the hook leaves, the puller's nose tip, at the middle of the target's body collider.
            const t = r.target.body.collider(0).translation(), o = noseWorld(r.puller, new THREE.Vector3())
            expect(r.grapple.launch([t.x - o.x, t.y - o.y, t.z - o.z])).toBe(true)
            for (let i = 0; i < 120 && !r.grapple.attached; i++) { r.grapple.fixedUpdate(0.02); r.game.time += 0.02 }
            const label = `${pullerKind} (${pullerFacing}) -> ${targetKind} (${targetFrom})`
            expect(r.grapple.mine?.to, `${label}: hook caught target`).toBe(2)

            const expectedFromEnd = pullerFacing === 'ahead' ? 'nose' : 'hitch'
            const expectedToEnd = targetFrom === 'front' ? 'nose' : 'hitch'
            expect(r.grapple.mine?.fromEnd, `${label}: puller end`).toBe(expectedFromEnd)
            expect(r.grapple.mine?.toEnd, `${label}: target end`).toBe(expectedToEnd)

            const ownerEnd = pullerKind === 'jet'
              ? new THREE.Vector3().copy(r.puller.body.worldCom())
              : expectedFromEnd === 'nose'
                ? noseWorld(r.puller, new THREE.Vector3())
                : towHitchWorld(r.puller, new THREE.Vector3())
            const anchor = expectedToEnd === 'nose'
              ? noseWorld(r.target, new THREE.Vector3())
              : towHitchWorld(r.target, new THREE.Vector3())

            // The cord's length is from the puller's facing end (or Jet COM) to the target's facing end.
            expect(r.grapple.activeLength, label).toBeCloseTo(ownerEnd.distanceTo(anchor), 3)

            // Forward ray (ownerEnd -> anchor): nothing of the target lies before its anchor.
            const span = anchor.clone().sub(ownerEnd), d = span.length()
            const fwdDir = span.clone().normalize()
            const targetHit = r.world.castRay(
              new RAPIER.Ray(ownerEnd, fwdDir), d, true,
              undefined, undefined, undefined, undefined,
              c => c.parent()?.handle === r.target.body.handle,
            )
            expect(
              targetHit === null || targetHit.timeOfImpact > d - SURFACE,
              `${label}: line meets target ${targetHit ? (d - targetHit.timeOfImpact).toFixed(2) : 0} m before its anchor`,
            ).toBe(true)

            // Reverse ray (anchor -> ownerEnd): for every non-Jet puller, nothing of the puller lies before its own anchor.
            if (pullerKind !== 'jet') {
              const revDir = fwdDir.clone().negate()
              const pullerHit = r.world.castRay(
                new RAPIER.Ray(anchor, revDir), d, true,
                undefined, undefined, undefined, undefined,
                c => c.parent()?.handle === r.puller.body.handle,
              )
              expect(
                pullerHit === null || pullerHit.timeOfImpact > d - SURFACE,
                `${label}: line passes through puller ${pullerHit ? (d - pullerHit.timeOfImpact).toFixed(2) : 0} m before its end`,
              ).toBe(true)
            }
          }
        }
      } finally { r.close() }
    })
  }

  it('keeps a towing Jet on its centre of mass whether the target is ahead or behind', () => {
    enableVehicleGrapple()
    const r = rig('jet', 'buggy')
    try {
      for (const yaw of [0, Math.PI]) {
        r.grapple.reset()
        setPose(r.puller, 0, 20, 0, yaw)
        setPose(r.target, 0, 20, -14, Math.PI)
        r.world.propagateModifiedBodyPositionsToColliders()
        const t = r.target.body.collider(0).translation(), o = noseWorld(r.puller, new THREE.Vector3())
        expect(r.grapple.launch([t.x - o.x, t.y - o.y, t.z - o.z])).toBe(true)
        for (let i = 0; i < 120 && !r.grapple.attached; i++) { r.grapple.fixedUpdate(0.02); r.game.time += 0.02 }
        expect(r.grapple.mine?.to).toBe(2)
        const com = new THREE.Vector3().copy(r.puller.body.worldCom())
        const anchor = noseWorld(r.target, new THREE.Vector3())
        expect(r.grapple.activeLength).toBeCloseTo(com.distanceTo(anchor), 3)
      }
    } finally { r.close() }
  })

  it('keeps a Zorbed puller on its outer shell point whether the target is ahead or behind', () => {
    enableVehicleGrapple()
    const r = rig('buggy', 'buggy')
    try {
      const zorbCenter = new THREE.Vector3(0, 20.5, 0)
      const zorbRadius = 2.6
      Object.defineProperty(r.puller, 'zorbed', { value: true, configurable: true })
      Object.defineProperty(r.puller, 'zorb', {
        value: {
          active: true,
          radius: zorbRadius,
          offset: new THREE.Vector3(0, 0.5, 0),
          contact: 0,
          centre: (out: THREE.Vector3) => out.copy(zorbCenter),
          remove() {},
        },
        configurable: true,
      })
      for (const yaw of [0, Math.PI]) {
        r.grapple.reset()
        setPose(r.puller, 0, 20, 0, yaw)
        setPose(r.target, 0, 20, -14, Math.PI)
        r.world.propagateModifiedBodyPositionsToColliders()
        const t = r.target.body.collider(0).translation()
        expect(r.grapple.launch([t.x - zorbCenter.x, t.y - zorbCenter.y, t.z - zorbCenter.z])).toBe(true)
        for (let i = 0; i < 120 && !r.grapple.attached; i++) { r.grapple.fixedUpdate(0.02); r.game.time += 0.02 }
        expect(r.grapple.mine?.to).toBe(2)
        const anchor = noseWorld(r.target, new THREE.Vector3())
        const shell = zorbShellPoint(zorbCenter, anchor, zorbRadius, new THREE.Vector3())
        expect(r.grapple.activeLength).toBeCloseTo(shell.distanceTo(anchor), 3)
      }
    } finally { r.close() }
  })

  it('locks both puller and target ends at the catch so turning round a held vehicle never hops ends', () => {
    enableVehicleGrapple()
    const r = rig('buggy', 'omega')
    try {
      setPose(r.puller, 0, 20, 0, 0)
      setPose(r.target, 0, 20, -14, Math.PI)
      r.world.propagateModifiedBodyPositionsToColliders()
      const t = r.target.body.collider(0).translation(), o = noseWorld(r.puller, new THREE.Vector3())
      expect(r.grapple.launch([t.x - o.x, t.y - o.y, t.z - o.z])).toBe(true)
      for (let i = 0; i < 120 && !r.grapple.attached; i++) { r.grapple.fixedUpdate(0.02); r.game.time += 0.02 }
      expect(r.grapple.mine?.fromEnd).toBe('nose')
      expect(r.grapple.mine?.toEnd).toBe('nose')

      // Turn puller 180 degrees away and orbit behind the target: neither end hops.
      setPose(r.puller, 0, 20, -28, 0)
      r.world.propagateModifiedBodyPositionsToColliders()
      expect(r.grapple.mine?.fromEnd).toBe('nose')
      expect(r.grapple.mine?.toEnd).toBe('nose')
      expect(r.grapple.activeLength).toBeCloseTo(
        noseWorld(r.puller, new THREE.Vector3()).distanceTo(noseWorld(r.target, new THREE.Vector3())),
        3,
      )
    } finally { r.close() }
  })

  it('keeps non-vehicle static world grapples on noseLocal even when launched behind the vehicle', () => {
    enableVehicleGrapple()
    const r = rig('buggy', 'buggy')
    try {
      // Static wall 12 m behind the puller (+Z while puller faces -Z).
      const wall = r.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 20, 12))
      r.world.createCollider(RAPIER.ColliderDesc.cuboid(6, 6, 1), wall)
      setPose(r.puller, 0, 20, 0, 0)
      setPose(r.target, 0, 20, -40, 0)
      r.world.propagateModifiedBodyPositionsToColliders()
      r.world.step()
      expect(r.grapple.launch([0, 0, 1])).toBe(true)
      for (let i = 0; i < 120 && !r.grapple.attached; i++) { r.grapple.fixedUpdate(0.02); r.game.time += 0.02 }
      expect(r.grapple.mine?.to).toBeNull()
      expect(r.grapple.mine?.at).not.toBeNull()
      const nose = noseWorld(r.puller, new THREE.Vector3())
      expect(r.grapple.activeLength).toBeCloseTo(nose.distanceTo(r.grapple.mine!.at!), 3)
    } finally { r.close() }
  })
})
