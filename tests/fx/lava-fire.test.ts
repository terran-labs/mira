/**
 * The fire a vehicle raises where it touches lava (issue 160, vehicles/effects lavaFire).
 * What must stay true for a player: lava burns and nothing else does, the amount settings turn
 * it off, nothing it emits is ever non-finite, and the fire comes across a world seam with the
 * player instead of jumping a tile.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { contactFire, contactSparks } from '../../src/fx/params'
import { params } from '../../shared/params'

type Liquid = 'lava' | 'water' | null
interface FireWorld extends System { dust: ParticleBatch; fire: ParticleBatch; embers: ParticleBatch; crustSparks: ParticleBatch; shift(dx: number, dz: number): void }

/** One vehicle on flat ground at height 0 with a liquid surface at height 1, floating at `y`. */
function rig(
  liquid: Liquid,
  y = 1,
  kind = 'buggy',
  speed = 8,
  extra?: {
    colliders?: { shape: unknown; isSensor?(): boolean; translationWrtParent?(): { x: number; y: number; z: number } }[]
    restHeight?: number
    liquidAir?: 'cushion' | 'downwash' | null
    special?: boolean
    surface?: string
  },
) {
  const systems: System[] = [], object = new T.Group()
  object.position.set(3, y, -7)
  const game = { scene: new T.Scene(), camera: new T.PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, add(s: System) { systems.push(s); return s }, remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() } } as unknown as Game
  const terrain = {
    size: 400, heightAt: () => 0, normalAt: (_x: number, _z: number, o: T.Vector3) => o.set(0, 1, 0),
    surfaceAt: () => extra?.surface ?? 'sand',
    liquidHeightAt: () => (liquid ? 1 : -Infinity), liquidKindAt: () => liquid,
  } as unknown as Terrain
  const cols = extra?.colliders
  const body = {
    translation: () => object.position,
    linvel: () => ({ x: speed, y: -2, z: 0 }),
    ...(cols ? { numColliders: () => cols.length, collider: (i: number) => cols[i] } : {}),
  }
  const vehicle = {
    kind, object, body,
    input: { x: 0, y: 1, z: 1, brakes: false, special: extra?.special ?? false }, colors: { accent: '#40c0ff' },
    wheelsGrounded: 0, wingsOpen: false, landedThisStep: false, landingImpact: 0, zorbed: false,
    ...(extra?.restHeight !== undefined ? { restHeight: () => extra.restHeight! } : {}),
    ...(extra?.liquidAir !== undefined ? { liquidAir: () => extra.liquidAir! } : {}),
  }
  const dispose = attachVehicleEffects(game, terrain, vehicle as unknown as Vehicle, { local: false })
  const world = systems[0] as FireWorld
  const run = (frames = 30) => { for (let i = 0; i < frames; i++) world.update!(1 / 60, 1) }
  return { world, object, run, dispose }
}
const emitted = (w: FireWorld) => w.fire.emitted + w.embers.emitted + w.crustSparks.emitted

describe('vehicle fire in lava', () => {
  afterEach(() => { params.set(contactFire.def.id, contactFire.def.default); params.set(contactSparks.def.id, contactSparks.def.default) })

  it('burns in lava, and not in water, on dry ground or high above the lava', () => {
    const lava = rig('lava'); lava.run()
    expect(lava.world.fire.emitted).toBeGreaterThan(0)
    expect(lava.world.crustSparks.emitted).toBeGreaterThan(0)
    expect(lava.world.embers.emitted).toBeGreaterThan(0)
    lava.dispose()
    for (const [liquid, y] of [['water', 1], [null, 0.5], ['lava', 9]] as [Liquid, number][]) {
      const r = rig(liquid, y); r.run()
      expect(emitted(r.world)).toBe(0)
      r.dispose()
    }
  })

  it('is turned off by its two amount settings', () => {
    params.set(contactFire.def.id, 0); params.set(contactSparks.def.id, 0)
    const r = rig('lava'); r.run()
    expect(emitted(r.world)).toBe(0)
    r.dispose()
  })

  it('emits only finite values, for every kind, moving, at rest and standing on its tail', () => {
    for (const kind of ['buggy', 'tank', 'hovercraft', 'jet']) for (const speed of [0, 8, 60]) for (const tail of [false, true]) {
      const r = rig('lava', 1, kind, speed)
      // Nose straight up: the vehicle has no horizontal forward direction.
      if (tail) r.object.quaternion.setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2)
      r.run()
      expect(r.world.fire.emitted).toBeGreaterThan(0)
      for (const batch of [r.world.fire, r.world.embers, r.world.crustSparks]) for (const name of ['fxOrigin', 'fxVelocity', 'fxSettings', 'fxTint']) {
        expect((batch.mesh.geometry.getAttribute(name).array as Float32Array).every(Number.isFinite)).toBe(true)
      }
      r.dispose()
    }
  })

  it('carries fire already burning across a world seam with the player', () => {
    const r = rig('lava'); r.run(10)
    const origin = r.world.fire.mesh.geometry.getAttribute('fxOrigin')
    const before = Array.from({ length: origin.count }, (_, i) => [origin.getX(i), origin.getZ(i)])
    r.world.shift(-400, 400)
    for (let i = 0; i < origin.count; i++) { expect(origin.getX(i)).toBe(Math.fround(before[i][0] - 400)); expect(origin.getZ(i)).toBe(Math.fround(before[i][1] + 400)) }
    r.dispose()
  })

  it('sizes lava fire, flecks, and embers to a vehicle\'s own colliders without kind-name lookup (#982)', () => {
    // Unregistered 7 m hull offset +0.5 m rearward (local z in [-3.0, +4.0], halfW 1.3 m).
    const r = rig('lava', 0.4, 'crawler-x', 0, {
      restHeight: 1.2,
      colliders: [{
        shape: { type: 1, halfExtents: { x: 1.3, y: 0.7, z: 3.5 } },
        isSensor: () => false,
        translationWrtParent: () => ({ x: 0, y: 0.2, z: 0.5 }),
      }],
    })
    r.run(180)
    const baseZ = r.object.position.z
    let minRelZ = Infinity, maxRelZ = -Infinity
    for (const batch of [r.world.fire, r.world.embers, r.world.crustSparks]) {
      const origins = batch.mesh.geometry.getAttribute('fxOrigin')
      const settings = batch.mesh.geometry.getAttribute('fxSettings')
      for (let i = 0; i < origins.count; i++) {
        if (settings.getX(i) < 0) continue
        const relZ = origins.getZ(i) - baseZ
        minRelZ = Math.min(minRelZ, relZ)
        maxRelZ = Math.max(maxRelZ, relZ)
      }
    }
    // Reaches near both the -3.0 m nose and the +4.0 m tail, never trapped in a 3 m buggy ring.
    expect(minRelZ).toBeLessThan(-2.4)
    expect(maxRelZ).toBeGreaterThan(3.4)
    r.dispose()
  })

  it('drives dry-ground hover wash dust from liquidAir() for any craft kind (#982)', () => {
    const cushion = rig(null, 1.2, 'skimmer-z', 0, { liquidAir: 'cushion' })
    cushion.run(60)
    expect(cushion.world.dust.emitted).toBeGreaterThan(0)
    cushion.dispose()

    const downwashHover = rig(null, 4.0, 'vtol-z', 0, { liquidAir: 'downwash', special: false })
    downwashHover.run(60)
    expect(downwashHover.world.dust.emitted).toBeGreaterThan(0)
    downwashHover.dispose()

    const downwashFlight = rig(null, 4.0, 'vtol-z', 0, { liquidAir: 'downwash', special: true })
    downwashFlight.run(60)
    expect(downwashFlight.world.dust.emitted).toBe(0)
    downwashFlight.dispose()

    const none = rig(null, 1.2, 'skimmer-z', 0, { liquidAir: null })
    none.run(60)
    expect(none.world.dust.emitted).toBe(0)
    none.dispose()
  })
})
