/**
 * What a vehicle leaves and throws on a slab of ice afloat (#1019).
 *
 * Bugs these catch: a tyre mark left hanging in the air, or sunk in the ice, once the slab it was laid on
 * has rocked and drifted on; the pool of light from another vehicle's lamps lying on the seabed under the slab,
 * cut off because the slab lies past the edge of the sea's ice (#1233), or hanging from the slab's rim down through the water.
 */
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { GroundPools, ICE_CLEAR, ICE_SOFT, groundPools } from '../../src/vehicles/effects/pools'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { Floes } from '../../src/world/terrain/floes/Floes'
import type { FloePlan } from '../../src/world/terrain/floes/plan'
import { FLOE_SHAPES } from '../../src/world/terrain/floes/shape'
import { params } from '../../shared/params'

const BED = -12, SEA = 0, TOP = 0.5
/** West of the line x = 0 is firm ice, level with a slab's top; east of it open water with a slab afloat in it, or none. */
function sea(slab: boolean) {
  const systems: System[] = [], camera = new T.PerspectiveCamera()
  const game = {
    scene: new T.Scene(), camera, renderer: { toneMappingExposure: 1 },
    add(s: System) { systems.push(s); return s },
    remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game
  const open = (x: number): boolean => x > 0
  const terrain = {
    size: 1000, renderCellSize: 4,
    heightAt: (x: number) => open(x) ? BED : TOP,
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
    liquidKindAt: (x: number) => open(x) ? 'water' : null,
    liquidHeightAt: (x: number) => open(x) ? SEA : -Infinity,
    surfaceAt: (x: number) => open(x) ? 'dust' : 'ice',
    groundAt: (x: number) => open(x) && !slab ? 'dust' : 'ice',
    floeTopAt: (x: number) => open(x) && slab ? TOP : -Infinity,
  } as unknown as Terrain
  return { game, terrain, tick: (dt: number) => { for (const s of [...systems]) s.update?.(dt, 1) } }
}
/** A buggy sliding along z at 10 m/s on ice whose top is at TOP. */
function buggy(x: number) {
  const object = new T.Object3D()
  object.position.set(x, TOP + 0.5, 0)
  const at = [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]]
  const contacts = at.map(() => ({ grounded: true, point: new T.Vector3(), normal: new T.Vector3(0, 1, 0), slip: 6 }))
  return {
    kind: 'buggy', object, wheelsGrounded: 4, wingsOpen: false, zorbed: false, landedThisStep: false, landingImpact: 0, colors: { accent: '#40c0ff' },
    input: { x: 0, y: 1, z: 1, brakes: true, special: false },
    body: { linvel: () => ({ x: 0, y: 0, z: -10 }), translation: () => object.position },
    getWheelEffects() { contacts.forEach((c, i) => c.point.set(object.position.x + at[i][0], TOP, object.position.z + at[i][1])); return contacts },
  }
}

it('lays no tyre mark on a slab afloat, where it would be left behind, and still lays one on firm ice', () => {
  const marks = (x: number): number => {
    const s = sea(true), v = buggy(x), detach = attachVehicleEffects(s.game, s.terrain, v as unknown as Vehicle, { local: true })
    try {
      for (let n = 0; n < 20; n++) { v.object.position.z -= 0.5; s.tick(0.05) }
      return (s.game.scene.userData.vehicleEffects as { marks: number }).marks
    } finally { detach() }
  }
  expect(marks(-20)).toBeGreaterThan(0)
  expect(marks(20)).toBe(0)
})

it('lays the light of another vehicle\'s lamps on the slab under it, and on the bed where there is none', ({ onTestFinished }) => {
  const pools = groundPools.value, on = headlightsEnabled.value
  onTestFinished(() => { params.set(groundPools.def.id, pools); headlightsEnabled.value = on })
  headlightsEnabled.value = true
  params.set(groundPools.def.id, 1)
  const heights = (slab: boolean): number[] => {
    const s = sea(slab), own = buggy(200), other = buggy(300)
    s.game.camera.position.set(300, 4, 8)
    s.game.scene.userData.headlightLevel = 1
    s.game.scene.add(own.object, other.object)
    const drop = [attachVehicleEffects(s.game, s.terrain, own as unknown as Vehicle, { local: true }), attachVehicleEffects(s.game, s.terrain, other as unknown as Vehicle, { local: false })]
    try {
      s.tick(1); s.tick(1)
      const pool = s.game.scene.getObjectByName("Other vehicles' headlight pools") as T.Mesh, at = pool.geometry.attributes.position
      const used = pool.visible ? Math.max(...Array.from(pool.geometry.index!.array.slice(0, pool.geometry.drawRange.count))) + 1 : 0
      return Array.from({ length: used }, (_, k) => at.getY(k))
    } finally { for (const d of drop.reverse()) d() }
  }
  const lit = heights(true)
  expect(lit.length).toBeGreaterThan(0)
  for (const y of lit) expect(Math.abs(y - TOP)).toBeLessThan(0.2)
  for (const y of heights(false)) expect(y).toBeLessThan(SEA - 5)
})

it('ends the light of lamps on a slab at its rim, and lies on the slab however it leans', () => {
  const n = FLOE_SHAPES, one = (v: number) => new Float32Array(n).fill(v), pose = LAMP_POSES.buggy
  // Slabs in a row, one of each shape, the first across the edge of the world map.
  const plan: FloePlan = { count: n, size: 2048, sea: SEA, homeX: Float64Array.from({ length: n }, (_, i) => i ? i * 200 : 1020), homeZ: new Float64Array(n), radius: one(24),
    shape: Uint8Array.from({ length: n }, (_, i) => i), amp: one(0), rate: one(0), phaseA: one(0), phaseB: one(0), yaw: one(0.4), swing: one(0), swingRate: one(0), swingPhase: one(0) }
  const floes = new Floes(new T.Scene(), { plan: () => plan, revision: () => 1, roomTime: () => 0, riders: () => [], view: out => out.set(0, 5, 0),
    tuning: () => ({ tipGiant: 3, tipSmall: 8, refMass: 100, period: 3, damping: 0.5, giantRadius: 40, gravity: 9.81 }) }, null)
  const pools = new GroundPools(1), object = new T.Object3D(), at = (x: number, z: number) => floes.topAt(x, z)
  try {
    expect(at(1020, 0)).toBeGreaterThan(SEA)
    const state = (floes as unknown as { state: Float64Array }).state
    for (let i = 0; i < n; i++) { state[i * state.length / n + 1] = 0.12 * (i % 2 ? 1 : -1); state[i * state.length / n + 2] = 0.05 * i }
    for (const withIce of [true, false]) {
      let lit = 0, past = 0, off = 0, dark = 0
      for (let i = 0; i < n; i++) for (let turn = 0; turn < 6.2; turn += 0.8) {
        const x = plan.homeX[i] + 6 * Math.sin(turn), z = 6 * Math.cos(turn)
        object.position.set(x, at(x, z) + pose.restHeight, z)
        object.rotation.y = turn
        object.updateMatrixWorld(true)
        pools.update([{ object, pose, size: 1, strength: 1 }], object.position, (px, pz) => Math.max(SEA, at(px, pz)), (_x, _z, out) => { out.r = out.g = out.b = 0.5 }, 4, -1024,
          (px, pz) => Math.max(BED, at(px, pz)), undefined, withIce ? (lx, ly, lz) => floes.lampIce(lx, ly, lz) : undefined)
        const g = pools.mesh.geometry, p = g.getAttribute('position'), edge = g.getAttribute('poolEdge'), index = g.index!, before = lit
        for (let k = 0; k < g.drawRange.count; k += 3) for (const [a, b] of [[1 / 3, 1 / 3], [0.1, 0.1], [0.8, 0.1], [0.1, 0.8]]) {
          const [q, r, t] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)], mix = (f: (v: number) => number) => f(q) * (1 - a - b) + f(r) * a + f(t) * b
          // The shader's own rule (pools.ts poolMaterial).
          if (!((mix(v => edge.getX(v)) - ICE_CLEAR) / ICE_SOFT > 0)) continue
          const px = mix(v => p.getX(v)), pz = mix(v => p.getZ(v)), top = at(px, pz)
          if (Math.hypot(px - x, pz - z) > pose.reach * 0.8) continue
          if (top === -Infinity) { past++; continue }
          lit++
          if (Math.abs(mix(v => p.getY(v)) - top) > 0.2) off++
        }
        if (lit === before) dark++
      }
      if (withIce) expect({ past, off, dark }, 'lit places past the rim, lit places off the ice, lamps that light nothing').toEqual({ past: 0, off: 0, dark: 0 })
      else expect(past, 'without the rim, light hangs in the water: this test can see the fault').toBeGreaterThan(0)
    }
    // Under the slab, and over the open sea, it is not the slab's light.
    expect(floes.lampIce(200, SEA - 3, 0)).toBeNull()
    expect(floes.lampIce(100, 2, 0)).toBeNull()
  } finally { pools.dispose(); floes.dispose() }
})
