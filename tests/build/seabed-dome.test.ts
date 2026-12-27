/**
 * The seabed dome (#542): a glass dome on the sea floor with a dry inside and a moonpool.
 *
 * Bugs these catch:
 *  - a plain world (no dome, or the setting off) answering any liquid query differently: the
 *    pocket check is on the physics hot path and must change nothing when there is no pocket;
 *  - a vehicle on the dome's floor being floated, dragged or wetted by the sea outside the glass;
 *  - a vehicle that is inside, by driving in or by a resume that puts it there, unable to leave by
 *    physics (AGENTS.md: nothing moves a vehicle for where it is, so every way in has a way out);
 *  - the dome's floor or ramp failing to carry a vehicle up out of the moonpool;
 *  - the glass passing a body through it from either side (a floater pushed in, a vehicle thrown out).
 *  - a dome set down in a sea cave, its ramp ending at a rock wall, so no vehicle can ever drive in.
 *
 * The world here is a flat sea floor at y 0 under open water deep enough for the dome, with the
 * dome's real collider. The liquid queries go through the real pocket code (dryPocket.ts).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { canonicalVehicleKind, createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { buoyancyOf, canLeaveAirPocket, hasWaterContact } from '../../src/vehicles/buoyancy'
import { cameraSubmersion } from '../../src/audio'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { DRY_POCKETS, pocketSurface, setDryPockets } from '../../src/world/water/dryPocket'
import { waterWaveHeight } from '../../src/world/water/params'
import { PlacementCache, SEABED, seabedDepthNeeded, seabedDome, seabedOpen, seabedPockets, type BuildSave } from '../../src/build/playerBase'
import { harness } from '../vehicles2/harness'
import { followRoute, VEHICLES, type P } from '../world/spaceBaseDriver'

beforeAll(initPhysics)
afterEach(() => {
  setDryPockets([])
  params.set(seabedDome.def.id, seabedDome.def.default)
})

/** The open sea's surface: as shallow as the dome allows, plus a metre. */
const SEA = seabedDepthNeeded(waterWaveHeight.value) + 1
const DOME: BuildSave = { v: 1, n: 2, pieces: [{ id: 1, k: 'seabed', x: 0, y: 0, z: 0, r: 0, s: 1, g: 1 }] }
const FLOOR = SEABED.floor

/** A harness with the dome's collider and a sea whose every query goes through the pockets. */
function seabedWorld() {
  params.set(seabedDome.def.id, true)
  const placement = new PlacementCache().placements(DOME, { look: 0, ground: () => 0 })[0]
  const built = buildSpaceBaseGeometry(placement.plan!, 1, true, () => 0)
  const h = harness()
  attachSpaceBaseCollider(h.world, built, { x: placement.x, y: placement.y, z: placement.z }, placement.yaw)
  setDryPockets(seabedPockets(DOME.pieces), 0)
  const terrain = h.terrain as unknown as Record<string, unknown>
  const surface = (x: number, z: number, y?: number) => {
    if (y !== undefined && DRY_POCKETS.count) { const s = pocketSurface(x, y, z); if (s === s) return s }
    return SEA
  }
  terrain.liquidHeightAt = surface
  terrain.liquidLevelAt = surface
  terrain.liquidKindAt = () => 'water'
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  return h
}

/** Every write of a vehicle's position that physics did not make. */
function watchWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const set = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => { writes.push('setTranslation'); set(p, wake) }
  const teleport = v.teleport.bind(v)
  v.teleport = (p, h) => { writes.push('teleport'); teleport(p, h) }
  return writes
}

describe('the air pocket answers only a query that asks from inside it', () => {
  const pocket = () => seabedPockets(DOME.pieces)[0]

  it('reads the moonpool level inside the glass and in the well, the open sea everywhere else', () => {
    setDryPockets(seabedPockets(DOME.pieces), 0)
    const p = pocket()
    expect(pocketSurface(13, FLOOR + 1.5, 0)).toBe(p.waterY)
    expect(pocketSurface(0, FLOOR + SEABED.domeR - 1, 0)).toBe(p.waterY)
    // The moonpool's shaft and the well under it.
    expect(pocketSurface(0, p.waterY + 0.5, 0)).toBe(p.waterY)
    expect(pocketSurface(2, 3, 2)).toBe(p.waterY)
    // Over the glass, outside it, under the floor's ring and beyond the dome.
    expect(pocketSurface(0, FLOOR + SEABED.domeR + 1, 0)).toBeNaN()
    expect(pocketSurface(16, FLOOR + 8, 0)).toBeNaN()
    expect(pocketSurface(14, FLOOR - 3, 0)).toBeNaN()
    expect(pocketSurface(40, FLOOR + 1, 0)).toBeNaN()
  })

  it('finds a pocket across the world seam', () => {
    setDryPockets([{ ...pocket(), x: 495 }], 1000)
    expect(pocketSurface(-500, FLOOR + 1, 0)).toBe(pocket().waterY)
  })

  it('with no pockets, ProceduralTerrain answers exactly as it did, y or no y', () => {
    setDryPockets([])
    const terrain = Object.create(ProceduralTerrain.prototype) as ProceduralTerrain
    // The open liquid, whatever it is, comes from liquidBodyAt; here a plain sea with a slope.
    ;(terrain as unknown as { liquidBodyAt(x: number, z: number): null }).liquidBodyAt = function (this: { restSurface: number }, x: number, z: number) {
      this.restSurface = 30 + x * 0.01 - z * 0.003
      return null
    }
    for (let i = 0; i < 200; i++) {
      const x = ((i * 197) % 900) - 450, z = ((i * 311) % 900) - 450, y = ((i * 53) % 80) - 20
      expect(Object.is(terrain.liquidHeightAt(x, z, y), terrain.liquidHeightAt(x, z))).toBe(true)
    }
    // And with a pocket, only a query from inside it changes.
    setDryPockets([{ ...pocket(), x: 0, z: 0 }], 0)
    expect(terrain.liquidHeightAt(13, 0, FLOOR + 1)).toBe(pocket().waterY)
    expect(terrain.liquidHeightAt(13, 0)).toBe(30 + 13 * 0.01)
    expect(terrain.liquidHeightAt(100, 0, FLOOR + 1)).toBe(30 + 1)
  })

  it('with the setting off a built dome is neither drawn nor dry', () => {
    params.set(seabedDome.def.id, false)
    expect(new PlacementCache().placements(DOME, { look: 0, ground: () => 0 })).toEqual([])
    params.set(seabedDome.def.id, true)
    expect(new PlacementCache().placements(DOME, { look: 0, ground: () => 0 })).toHaveLength(1)
  })

  it('is the same on beta and production: off', () => {
    expect(seabedDome.def.default).toBe(false)
    expect((seabedDome.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()
  })
})

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(v => v.kind)

describe('a dome stands only where a vehicle can reach its ramp', () => {
  it('refuses rock under it and rock in the way of its ramp, whichever way it is turned', () => {
    const rockAt = (rx: number, rz: number, r: number) => (x: number, z: number) => Math.hypot(x - rx, z - rz) < r
    expect(seabedOpen(0, 0, () => false)).toBe(true)
    expect(seabedOpen(0, 0, rockAt(0, 0, 6))).toBe(false)
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2, d = SEABED.toeZ + 6
      expect(seabedOpen(0, 0, rockAt(d * Math.sin(a), d * Math.cos(a), 10)), `rock before a ramp turned ${k * 15} degrees`).toBe(false)
    }
    expect(seabedOpen(0, 0, rockAt(80, 0, 10)), 'rock a dome away').toBe(true)
  })
})

describe('inside the dome a vehicle is dry, and nothing moves it', () => {
  it.each(KINDS)('%s resumed on the dome floor stays there, out of the water', kind => {
    const h = seabedWorld()
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(13.5, FLOOR + 1.6, 0))
    v.isLocal = true
    const writes = watchWrites(v)
    h.step(v, 250)
    const p = v.body.translation()
    expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    expect(writes).toEqual([])
    // Standing on the floor, not floated up into the glass or sunk through it.
    expect(p.y).toBeGreaterThan(FLOOR - 0.5)
    expect(p.y).toBeLessThan(FLOOR + 4)
    expect(hasWaterContact(v.body, h.terrain)).toBe(false)
    expect(cameraSubmersion(p, h.terrain as never)).toBe(0)
    h.world.free()
  }, 30_000)
})

/** The moonpool route: the floor behind the ramp's top, the ramp down through the moonpool, out over the sea floor. */
const OUT: P[] = [[0, FLOOR + 0.02, -12.5], [0, FLOOR + 0.02, SEABED.topZ], [0, 0.1, SEABED.toeZ], [0, 0, SEABED.toeZ + 14]]
const IN: P[] = [...OUT].reverse() as P[]

/**
 * Every vehicle the swap would offer inside a pocket that leaves by driving: heavier than water, so
 * it walks the sea floor. Taken from the numbers, so a new vehicle joins without an edit. A diver
 * (the hovercraft's submarine mode) leaves on its dive controls, which this driver does not steer.
 */
// The kind as built: a hidden kind is built as the buggy (canonicalVehicleKind).
const WALKERS = VEHICLES.filter(([kind]) => canLeaveAirPocket(canonicalVehicleKind(kind)) && buoyancyOf(canonicalVehicleKind(kind)) < 1)

describe('inside a pocket the swap offers only a vehicle that could leave', () => {
  it('floaters are refused, walkers are offered', () => {
    for (const { kind } of VEHICLE_KINDS) {
      const floats = buoyancyOf(kind) >= 1
      if (!floats) expect(canLeaveAirPocket(kind), kind).toBe(true)
    }
    expect(WALKERS.length).toBeGreaterThan(0)
    expect(canLeaveAirPocket('buggy')).toBe(false)
  })
})

describe('a vehicle drives in through the moonpool and out again', () => {
  for (const [kind, config, name] of WALKERS) {
    it(`${name} leaves the dome by the moonpool, from a resume on its floor`, () => {
      const h = seabedWorld()
      const fault = followRoute(h, OUT, `${name} out`, kind, config, 9.81)
      h.world.free()
      expect(fault).toBeNull()
    }, 120_000)

    it(`${name} drives in up the ramp and comes out of the water on the floor`, () => {
      const h = seabedWorld()
      const fault = followRoute(h, IN, `${name} in`, kind, config, 9.81)
      h.world.free()
      expect(fault).toBeNull()
    }, 120_000)
  }
})

/** Turn a vehicle in place, by its own pose, to face along (dx, dz). */
function face(v: Vehicle, dx: number, dz: number): void {
  const q = v.body.rotation(), p = v.body.translation()
  const fx = -(2 * (q.x * q.z + q.w * q.y)), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
  v.teleport(new THREE.Vector3(p.x, p.y, p.z), Math.atan2(dx, dz) - Math.atan2(fx, fz))
}

describe('a vehicle driven into the glass backs off it under its own power', () => {
  // The glass meets the floor at the dome's rim and curves in over it: driven hard outward, a
  // vehicle runs its nose under that curve. Reversing must free it; nothing else will.
  it.each(KINDS)('%s', kind => {
    const h = seabedWorld()
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(12, FLOOR + 1.6, 0))
    v.isLocal = true
    face(v, 1, 0)
    h.step(v, 50)
    const input = (h.game as unknown as { input: Input }).input
    // Above the floor a vehicle is in the dome's air, and must never be past the glass. Below it, it
    // has gone down the moonpool, the way out (a long reverse can carry a sinker there).
    let escaped = ''
    const watch = (phase: string) => {
      const p = v.body.translation()
      if (!escaped && p.y > FLOOR - 0.5 && Math.hypot(p.x, p.y - FLOOR, p.z) > SEABED.domeR + 0.5) {
        escaped = `${phase} at (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`
      }
    }
    input.state.y = 1
    for (let i = 0; i < 250; i++) { h.step(v, 1); watch('pressing') }
    const pressed = v.body.translation().x
    input.state.y = -1
    let backed = 0
    for (let i = 0; i < 250; i++) {
      h.step(v, 1); watch('reversing')
      backed = Math.max(backed, pressed - v.body.translation().x)
    }
    input.state.y = 0
    const end = v.body.translation()
    h.world.free()
    expect([end.x, end.y, end.z].every(Number.isFinite)).toBe(true)
    // Every vehicle stays on the dome's side of the glass. One that can be here (it sinks or dives:
    // the swap refuses the rest) also backs away from where it pressed.
    expect(escaped, 'outside the glass above the floor').toBe('')
    if (canLeaveAirPocket(canonicalVehicleKind(kind))) {
      expect(backed, `pressed at x ${pressed.toFixed(2)}`).toBeGreaterThan(1.5)
    }
  }, 30_000)
})

describe('the dome\'s glass holds a body on the side it came from', () => {
  // The glass is a thin shell: pressed from inside it must keep a vehicle in, and pressed from
  // outside it must keep a floater out. A one-sided collider pushes a body touching a face from
  // behind out through its front, which threw every vehicle inside out through the glass.
  const cases = [
    ['inside, walking pace', 13, 6], ['inside, flat out', 13, 30],
    ['outside, walking pace', 21, -6], ['outside, flat out', 21, -30],
  ] as const
  it.each(cases)('%s', (_name, startX, speed) => {
    params.set(seabedDome.def.id, true)
    const placement = new PlacementCache().placements(DOME, { look: 0, ground: () => 0 })[0]
    const built = buildSpaceBaseGeometry(placement.plan!, 1, true, () => 0)
    const world = createWorld(0)
    attachSpaceBaseCollider(world, built, { x: 0, y: 0, z: 0 }, 0)
    // A vehicle-sized box at mid height on the glass, held against it for five seconds.
    const y = FLOOR + 6
    // Held at its height and upright, so it meets the glass head on and cannot ride up over the dome.
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(startX, y, 0)
      .setCcdEnabled(true).enabledTranslations(true, false, true).lockRotations())
    world.createCollider(RAPIER.ColliderDesc.cuboid(1.2, 0.6, 0.9).setDensity(300), body)
    const glassAt = Math.sqrt(SEABED.domeR ** 2 - (y - FLOOR) ** 2)
    const inside = startX < glassAt
    // The glass is facets inside the sphere (inset under 0.7 m at their middles) and the box is
    // 1.2 m to its face: a centre this far past the sphere is through the glass, not against it.
    const through = (r: number) => inside ? r > SEABED.domeR + 0.5 : r < SEABED.domeR - 1.5
    let crossed = ''
    for (let i = 0; i < 300; i++) {
      const v = body.linvel()
      body.setLinvel({ x: speed, y: 0, z: v.z }, true)
      world.step()
      const p = body.translation()
      if (!crossed && through(Math.hypot(p.x, p.y - FLOOR, p.z))) crossed = `step ${i} at x ${p.x.toFixed(2)}`
    }
    const p = body.translation()
    world.free()
    expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    expect(crossed, `glass at x ${glassAt.toFixed(2)}, ended at x ${p.x.toFixed(2)}`).toBe('')
  })
})
