/**
 * Large plants on jointed springs (issue 710).
 *
 * The bug these catch: a 5.4 m staghorn coral beside an Omega on the seabed, pressed into a band
 * 12 cm high, "flattening itself like a sheet of paper" (the owner, beta v26.12.1409). And the
 * failures a jointed spring could bring instead: a plant that a vehicle cannot move, one that
 * never stands back up, a non-finite pose, or a grove no vehicle can drive through.
 *
 * The shapes are the game's own (buildReefShape) and the solver is the game's own (SpringFlora).
 * Every registered vehicle is pushed into a plant by an engine-like force from its own side, not
 * placed in it, and nothing but physics moves it (AGENTS.md, the no-reset rule).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, FIXED_DT } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { benthicSoft } from '../../src/world/terrain/benthic'
import { REEF_KIND, REEF_KIND_COUNT, buildReefShape } from '../../src/world/terrain/reefShapes'
import { chainBentPoint, chainShape, plantChain, plantChainBend, type PlantChain } from '../../src/world/terrain/plantChain'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const SOFT_KINDS = Array.from({ length: REEF_KIND_COUNT }, (_, k) => k).filter(benthicSoft)
/** The staghorn in the owner's screenshot: seed 8526's reef layout, scale 1.12, girth 0.96. */
const OWNER_STAGHORN = { kind: REEF_KIND.staghornCoral, scale: 1.12, girth: 0.96, yaw: 0.8 }

function chainOf(kind: number, scale: number, girth: number, yaw: number): PlantChain {
  const shape = buildReefShape(kind, 8526)
  return plantChain(chainShape(shape.position, shape.top), girth, scale, yaw)
}

/** The world height of the plant's highest point, bent by a lean of `angle` radians. */
function standing(c: PlantChain, angle: number): number {
  const out = new THREE.Vector3()
  let top = 0
  for (const band of c.shape.bands) {
    chainBentPoint(c, angle, 0, { x: 0, y: band.at * c.height, z: 0 }, out)
    top = Math.max(top, out.y)
  }
  return top
}

describe('a soft reef form cut into a chain', () => {
  it('has bands of finite pieces with volume for every soft kind', () => {
    expect(SOFT_KINDS.length).toBeGreaterThan(0)
    for (const kind of SOFT_KINDS) {
      const c = chainOf(kind, 1, 1, 0)
      expect(c.shape.bands.length, `kind ${kind}`).toBeGreaterThanOrEqual(2)
      expect(c.shape.volume).toBeGreaterThan(0)
      for (const band of c.shape.bands) {
        expect(band.pieces.length).toBeGreaterThan(0)
        for (const piece of band.pieces) for (const v of piece.vertices) expect(Number.isFinite(v)).toBe(true)
      }
    }
  })

  it('never lies down as a sheet: bent as far as it goes it still stands over half its height', () => {
    for (const kind of SOFT_KINDS) {
      const c = chainOf(kind, 1.12, 0.96, 0.8)
      expect(standing(c, plantChainBend.value), `kind ${kind}`).toBeGreaterThan(c.height * 0.5)
    }
  })
})

/** A plant in a fresh world, a vehicle pushed at it, and what the plant and the vehicle did. */
function pushInto(kind: (typeof VEHICLE_KINDS)[number]['kind'], plants: { x: number; z: number }[], seconds: number) {
  const h = harness()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
  v.isLocal = true
  const flora = new SpringFlora(h.world, 1000)
  const c = chainOf(OWNER_STAGHORN.kind, OWNER_STAGHORN.scale, OWNER_STAGHORN.girth, OWNER_STAGHORN.yaw)
  const leans = plants.map(() => 0)
  plants.forEach((p, i) => flora.register({
    x: p.x, y: 0, z: p.z, yaw: OWNER_STAGHORN.yaw, radius: c.height, chain: c, wake: 24,
    visible: () => true, shapes: () => [], draw: q => { leans[i] = 2 * Math.acos(Math.min(1, Math.abs(q.w))) },
  }))
  const step = () => { flora.step(v.body, FIXED_DT); h.step(v) }
  // Settle on the ground first: nothing starts inside the push.
  for (let i = 0; i < 50; i++) step()
  let peak = 0, finite = true
  const mass = v.body.mass()
  for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
    // An engine: up to 6 m/s² toward -z, until 8 m/s. A plant in the way takes it back.
    const vz = v.body.linvel().z
    if (vz > -8) v.body.applyImpulse({ x: 0, y: 0, z: -Math.min(6 * FIXED_DT, 8 + vz) * mass }, true)
    step()
    peak = Math.max(peak, ...leans)
    const p = v.body.translation()
    if (!Number.isFinite(p.x + p.y + p.z) || leans.some(l => !Number.isFinite(l))) finite = false
  }
  return { h, v, flora, leans, peak, finite, step }
}

describe('every vehicle against the owner\'s staghorn on its springs', () => {
  for (const { kind } of VEHICLE_KINDS) {
    it(`${kind}: bends it, stays finite, and the plant stands back up`, () => {
      const run = pushInto(kind, [{ x: 0.4, z: -7 }], 3)
      try {
        expect(run.finite).toBe(true)
        // It moved: a vehicle meeting it pushes it over at least about 3 degrees.
        expect(run.peak).toBeGreaterThan(0.05)
        expect(run.peak).toBeLessThanOrEqual(plantChainBend.value + 1e-6)
        // Back away and leave it: it returns to rest by its own spring.
        run.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        for (let i = 0; i < Math.round(1.5 / FIXED_DT); i++) {
          run.v.body.applyImpulse({ x: 0, y: 0, z: Math.max(0, 6 - run.v.body.linvel().z) * FIXED_DT * run.v.body.mass() }, true)
          run.step()
        }
        for (let i = 0; i < Math.round(6 / FIXED_DT); i++) run.step()
        expect(run.leans[0]).toBeLessThan(0.02)
      } finally { run.flora.dispose(); run.v.dispose(); run.h.world.free() }
    })

    it(`${kind}: drives down a grove of them, brushing both sides, and comes out past it`, () => {
      // Plants 3 m either side of its line: a hull brushes their crowns, its body fits between.
      const grove = [-8, -16, -24].flatMap(z => [{ x: -3, z }, { x: 3, z }])
      const run = pushInto(kind, grove, 6)
      try {
        expect(run.finite).toBe(true)
        expect(run.v.body.translation().z).toBeLessThan(-27)
      } finally { run.flora.dispose(); run.v.dispose(); run.h.world.free() }
    })
  }
})

describe('the game\'s soft reef is on the springs', () => {
  // Bug this catches: the reef building its soft forms without a body again, drawn bent by the wake
  // and pressed under a keel (the owner's sheet of paper), or a form that tilts and never comes back.
  it('gives a drawn soft form a body when a hull drives into it, tilts its instance, and stands it back up', async () => {
    const { applyPlanet } = await import('../../src/world/planets')
    const { BenthicReef } = await import('../../src/world/terrain/BenthicReef')
    const { HeightSampler } = await import('../../src/world/terrain/sampler')
    const { currentTerrainSettings } = await import('../../src/world/terrain/settings')
    const { sharedTerrain } = await import('./sharedTerrain')
    const { createWorld, RAPIER } = await import('../../src/core/physics')
    applyPlanet('archipelago', 17)
    const world = createWorld(9.81)
    const reef = new BenthicReef(new THREE.Scene(), world, new HeightSampler(sharedTerrain(17, currentTerrainSettings())))
    try {
      type Soft = { x: number; y: number; z: number; height: number; slot: number; mesh: THREE.InstancedMesh; solid: boolean }
      const soft = (reef as unknown as { soft: Soft[][] }).soft.flat().filter(f => f.slot < f.mesh.count)
      expect(soft.length, 'a drawn soft reef form').toBeGreaterThan(0)
      const f = soft[0]
      const rest = f.mesh.instanceMatrix.array.slice(f.slot * 16, f.slot * 16 + 16)
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(f.x + 6, f.y + 1.2, f.z).setGravityScale(0))
      world.createCollider(RAPIER.ColliderDesc.cuboid(2.2, 0.9, 1.1), body)
      let kinematic = 0, tilted = false
      for (let i = 0; i < 90; i++) {
        body.setLinvel({ x: -6, y: 0, z: 0 }, true)
        reef.stepSprings(body, FIXED_DT)
        world.step()
        const now = f.mesh.instanceMatrix.array.slice(f.slot * 16, f.slot * 16 + 16)
        if (now.some((v, k) => Math.abs(v - rest[k]) > 1e-4)) tilted = true
        for (const v of now) expect(Number.isFinite(v)).toBe(true)
      }
      world.forEachRigidBody(b => { if (b.isKinematic()) kinematic++ })
      expect(kinematic, 'the form has a body').toBeGreaterThan(0)
      expect(tilted, 'the form was bent by the push').toBe(true)
      // Gone: it settles back upright on its own spring.
      body.setTranslation({ x: f.x + 20, y: f.y + 1.2, z: f.z }, true)
      body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      for (let i = 0; i < Math.round(8 / FIXED_DT); i++) { reef.stepSprings(body, FIXED_DT); world.step() }
      const after = f.mesh.instanceMatrix.array.slice(f.slot * 16, f.slot * 16 + 16)
      after.forEach((v, k) => expect(v).toBeCloseTo(rest[k], 2))
    } finally { reef.dispose(); world.free(); applyPlanet('volcanic', 1) }
  })
})
