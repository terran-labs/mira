/**
 * The Energy Grapple on every vehicle (#579): each registered kind as the puller and as the target,
 * hooked from in front of the target and from behind it.
 *
 * Bug caught (#579, browser drive 12 December): hooked from in front, the cord ran through the
 * target's body to its rear receiver and towing flipped it by its tail. The cord holds the end
 * facing the puller, the target's own noseLocal or towHitchLocal, and at the catch the line from
 * the puller's end to that anchor does not pass through the target's colliders on its way. A
 * vehicle whose anchor sits inside its own collider fails here: move the anchor to the surface, and
 * recheck its cameras, ports and lamps in the same change (AGENTS.md, anchor sync).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Bungee, type BungeeVehicle } from '../../src/weapons/bungee/Bungee'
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
/** How far before the anchor the line may first meet the target, metres: the anchor's own surface. */
const SURFACE = 0.05

function rig(pullerKind: VehicleKind, targetKind: VehicleKind, from: 'front' | 'behind') {
  const h = harness(9.81, false)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = h.game as unknown as Game & { time: number; camera: THREE.PerspectiveCamera; input: { state: { fire: boolean } } }
  game.time = 0
  game.camera = new THREE.PerspectiveCamera()
  ;(game as unknown as { canvas: object }).canvas = {}
  Object.assign(game.input, { state: { ...(game.input as { state: object }).state, fire: false } })
  // Puller at the origin facing -Z; the target 14 m ahead, facing the puller (front) or away (behind).
  const puller = createVehicle(game, h.terrain, pullerKind, new THREE.Vector3(0, 20, 0), 0)
  const target = createVehicle(game, h.terrain, targetKind, new THREE.Vector3(0, 20, -14), from === 'front' ? Math.PI : 0)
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

describe('the grapple holds the end of every vehicle that faces its puller, clear of its body', () => {
  for (const from of ['front', 'behind'] as const) for (const targetKind of KINDS) {
    it.each(KINDS)(`%s hooking a ${targetKind} from ${from === 'front' ? 'in front' : 'behind'}`, (pullerKind) => {
      for (const key of ['bungee.allowed', 'bungee.vehicles']) {
        if (!saved.has(key)) saved.set(key, params.get(key)!.value)
        params.set(key, true)
      }
      const r = rig(pullerKind, targetKind, from)
      try {
        // Aimed from where the hook leaves, the puller's nose tip, at the middle of the target's body collider (a Hovercraft's centre of mass sits on its underside).
        const t = r.target.body.collider(0).translation(), o = noseWorld(r.puller, new THREE.Vector3())
        expect(r.grapple.launch([t.x - o.x, t.y - o.y, t.z - o.z])).toBe(true)
        for (let i = 0; i < 100 && !r.grapple.attached; i++) { r.grapple.fixedUpdate(0.02); r.game.time += 0.02 }
        expect(r.grapple.mine?.to, 'the hook caught the target').toBe(2)
        const anchor = from === 'front' ? noseWorld(r.target, new THREE.Vector3()) : towHitchWorld(r.target, new THREE.Vector3())
        // The cord's length is from the puller's end to that anchor: it holds the facing end.
        const length = r.grapple.activeLength
        const ownerEnd = (r.grapple as unknown as { ownerEnd(v: Vehicle, out: THREE.Vector3, toVehicle: boolean, toward?: THREE.Vector3): THREE.Vector3 })
          .ownerEnd(r.puller, new THREE.Vector3(), true, anchor)
        expect(length).toBeCloseTo(ownerEnd.distanceTo(anchor), 3)
        // Nothing of the target lies between the puller's end and the anchor.
        const span = anchor.clone().sub(ownerEnd), d = span.length()
        const hit = r.world.castRay(new RAPIER.Ray(ownerEnd, span.normalize()), d, true, undefined, undefined, undefined, undefined, c => c.parent()?.handle === r.target.body.handle)
        expect(hit === null || hit.timeOfImpact > d - SURFACE, `the line meets the ${targetKind} ${hit ? (d - hit.timeOfImpact).toFixed(2) : 0} m before its anchor`).toBe(true)
      } finally { r.close() }
    })
  }
})
