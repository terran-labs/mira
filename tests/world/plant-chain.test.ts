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
import { initPhysics, FIXED_DT, RAPIER } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { SpringFlora } from '../../src/world/terrain/springFlora'
import { benthicSoft } from '../../src/world/terrain/benthic'
import { REEF_KIND, REEF_KIND_COUNT, buildReefShape } from '../../src/world/terrain/reefShapes'
import { chainBentPoint, chainShape, plantChain, plantChainBend, type PlantChain } from '../../src/world/terrain/plantChain'
import { harness } from '../vehicles2/harness'
import { hullOf } from '../../src/world/terrain/seaShaft'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const SOFT_KINDS = Array.from({ length: REEF_KIND_COUNT }, (_, k) => k).filter(benthicSoft)
/** The staghorn in the owner's screenshot: seed 8526's reef layout, scale 1.12, girth 0.96. */
const OWNER_STAGHORN = { kind: REEF_KIND.staghornCoral, scale: 1.12, girth: 0.96, yaw: 0.8 }
/**
 * Metres a plant piece may sink into a hull for a step or two while the solver pushes them apart.
 * A trunk standing through bodywork (the owner's v26.12.1409 frames, the first cut of this change)
 * is metres in.
 */
const PIERCE_MOST = 0.25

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
      expect(standing(c, c.bend), `kind ${kind}`).toBeGreaterThan(c.height * 0.5)
    }
  })
})

/** A plant in a fresh world, a vehicle pushed at it, and what the plant and the vehicle did. */
type Layout = (halfWidth: number, reach: number, foot: number) => { x: number; z: number }[]
function pushInto(kind: (typeof VEHICLE_KINDS)[number]['kind'], layout: Layout, seconds: number) {
  const h = harness()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0))
  v.isLocal = true
  const flora = new SpringFlora(h.world, 1000)
  const c = chainOf(OWNER_STAGHORN.kind, OWNER_STAGHORN.scale, OWNER_STAGHORN.girth, OWNER_STAGHORN.yaw)
  // The plant's reach (its widest piece from the axis) and the vehicle's own half width.
  let reach = 0
  for (const band of c.shape.bands) for (const piece of band.pieces) for (let i = 0; i < piece.vertices.length; i += 3) {
    reach = Math.max(reach, Math.hypot(piece.vertices[i], piece.vertices[i + 2]) * c.girth)
  }
  // Its foot: how far its lowest band reaches from the axis. No bend moves that.
  let foot = 0
  for (const piece of c.shape.bands[0].pieces) for (let i = 0; i < piece.vertices.length; i += 3) {
    foot = Math.max(foot, Math.hypot(piece.vertices[i], piece.vertices[i + 2]) * c.girth)
  }
  const plants = layout(hullOf(v.body).halfWidth, reach, foot)
  const leans = plants.map(() => 0)
  plants.forEach((p, i) => flora.register({
    x: p.x, y: 0, z: p.z, yaw: OWNER_STAGHORN.yaw, radius: c.height, chain: c, wake: 24,
    visible: () => true, shapes: () => [], draw: q => { leans[i] = 2 * Math.acos(Math.min(1, Math.abs(q.w))) },
  }))
  const step = () => { flora.step(v.body, FIXED_DT); h.step(v) }
  // Settle on the ground first: nothing starts inside the push.
  for (let i = 0; i < 50; i++) step()
  let peak = 0, finite = true
  // The deepest any plant piece sinks into the vehicle's own solid colliders, metres (negative is in).
  let deepest = Infinity
  const chassis: RAPIER.Collider[] = []
  for (let i = 0; i < v.body.numColliders(); i++) if (!v.body.collider(i).isSensor()) chassis.push(v.body.collider(i))
  const active = (flora as unknown as { activeList: { colliders: RAPIER.Collider[] }[] }).activeList
  const input = (h.game as unknown as { input: { state: { y: number } } }).input.state
  const startZ = v.body.translation().z
  // A craft whose drive throttle does not move it along the ground (a jet hovers on another axis)
  // is carried at a walk instead: it still meets the plant through its own colliders.
  let carried = false
  for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
    if (i === Math.round(1 / FIXED_DT) && startZ - v.body.translation().z < 1) carried = true
    if (carried) { const lv = v.body.linvel(); v.body.setLinvel({ x: lv.x, y: lv.y, z: -4 }, true) }
    // Its own throttle, held toward 8 m/s along its nose (-z). A plant in the way takes it back.
    else input.y = -v.body.linvel().z < 8 ? 1 : 0
    step()
    for (const e of active) for (const col of e.colliders) for (const ch of chassis) {
      const hit = ch.contactCollider(col, 0)
      if (hit) deepest = Math.min(deepest, hit.distance)
    }
    peak = Math.max(peak, ...leans)
    const p = v.body.translation()
    if (!Number.isFinite(p.x + p.y + p.z) || leans.some(l => !Number.isFinite(l))) finite = false
  }
  return { h, v, flora, leans, peak, finite, step, carried, deepest }
}

describe('every vehicle against the owner\'s staghorn on its springs', () => {
  for (const { kind } of VEHICLE_KINDS) {
    it(`${kind}: bends it, stays finite, and the plant stands back up`, () => {
      const run = pushInto(kind, () => [{ x: 0.4, z: -7 }], 3)
      try {
        expect(run.finite).toBe(true)
        // It moved: a vehicle meeting it pushes it over at least about 3 degrees.
        expect(run.peak).toBeGreaterThan(0.05)
        expect(run.peak).toBeLessThanOrEqual(plantChainBend.value + 1e-6)
        // Solid all the way: no piece of it is ever drawn far into the bodywork.
        expect(run.deepest, 'deepest a plant piece went into the hull').toBeGreaterThan(-PIERCE_MOST)
        // Leave it: the vehicle lifted 12 m clear of the plant (wherever it ended, in front of it or
        // past it), and the plant returns to rest by its own spring.
        const input = (run.h.game as unknown as { input: { state: { y: number } } }).input.state
        input.y = 0
        const p = run.v.body.translation()
        run.v.body.setTranslation({ x: p.x + 12, y: p.y, z: p.z }, true)
        run.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        for (let i = 0; i < Math.round(6 / FIXED_DT); i++) run.step()
        expect(run.leans[0]).toBeLessThan(0.02)
      } finally { run.flora.dispose(); run.v.dispose(); run.h.world.free() }
    })

    it(`${kind}: drives down a grove of them standing just clear of its hull, and comes out past it`, () => {
      // Plants either side of its line, standing just clear of the hull at their widest low down
      // (no bend moves a plant's foot), their crowns no more than 0.15 m short of its path: a
      // vehicle that drifts or is nudged brushes them, and its body fits between.
      const grove: Layout = (halfWidth, reach, foot) => {
        const x = halfWidth + Math.max(foot + 0.05, reach - 0.15)
        return [-8, -16, -24].flatMap(z => [{ x: -x, z }, { x, z }])
      }
      const run = pushInto(kind, grove, 9)
      try {
        expect(run.finite).toBe(true)
        expect(run.deepest, 'deepest a plant piece went into the hull').toBeGreaterThan(-PIERCE_MOST)
        expect(run.v.body.translation().z).toBeLessThan(-27)
      } finally { run.flora.dispose(); run.v.dispose(); run.h.world.free() }
    })
  }
})

describe('the game\'s soft reef is on the springs', () => {
  // Bug this catches: the reef building its soft forms without a body again, drawn bent by the wake
  // and pressed under a keel (the owner's sheet of paper), or a form that tilts and never comes back.
  it('gives a drawn soft form a body when a hull drives into it, bends its spring, and stands it back up', async () => {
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
      const springs = () => (reef as unknown as { springs: { activeList: { x: number; z: number; lean: { x: number; z: number } }[] } }).springs.activeList
      for (let i = 0; i < 90; i++) {
        body.setLinvel({ x: -6, y: 0, z: 0 }, true)
        reef.stepSprings(body, FIXED_DT)
        world.step()
        for (const e of springs()) {
          expect(Number.isFinite(e.lean.x + e.lean.z)).toBe(true)
          if (Math.hypot(e.x - f.x, e.z - f.z) < 0.5 && Math.hypot(e.lean.x, e.lean.z) > 0.05) tilted = true
        }
        // The instance stays as placed: the shader bends it (an instance write is a GPU upload per bend).
        const now = f.mesh.instanceMatrix.array.slice(f.slot * 16, f.slot * 16 + 16)
        now.forEach((v, k) => expect(v).toBe(rest[k]))
      }
      world.forEachRigidBody(b => { if (b.isKinematic()) kinematic++ })
      expect(kinematic, 'the form has a body').toBeGreaterThan(0)
      expect(tilted, 'the form was bent by the push').toBe(true)
      // Gone: it settles back upright on its own spring (or sleeps, upright).
      body.setTranslation({ x: f.x + 6, y: f.y + 1.2, z: f.z + 6 }, true)
      body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      for (let i = 0; i < Math.round(8 / FIXED_DT); i++) { reef.stepSprings(body, FIXED_DT); world.step() }
      for (const e of springs()) if (Math.hypot(e.x - f.x, e.z - f.z) < 0.5) expect(Math.hypot(e.lean.x, e.lean.z)).toBeLessThan(0.02)
    } finally { reef.dispose(); world.free(); applyPlanet('volcanic', 1) }
  })
})

describe('a plant under a vehicle that stops on it', () => {
  // Bug this catches: a trunk standing up through bodywork (the first cut of this change, where a
  // plant that gave way went soft), or a plant left lying down after the vehicle has gone.
  it('the vehicle rests against it, pressed over, never through it, and it stands up once it has gone', () => {
    const h = harness()
    const v = createVehicle(h.game, h.terrain, 'omega', new THREE.Vector3(0, 1.5, 0))
    v.isLocal = true
    const flora = new SpringFlora(h.world, 1000)
    const c = chainOf(OWNER_STAGHORN.kind, OWNER_STAGHORN.scale, OWNER_STAGHORN.girth, OWNER_STAGHORN.yaw)
    let lean = 0
    // The root 1 m off the Omega's line, under its front wing, as in the owner's screenshot.
    flora.register({ x: 1, y: 0, z: -6, yaw: 0.8, radius: c.height, chain: c, wake: 24,
      visible: () => true, shapes: () => [], draw: q => { lean = 2 * Math.acos(Math.min(1, Math.abs(q.w))) } })
    const input = (h.game as unknown as { input: { state: { y: number } } }).input.state
    const chassis: RAPIER.Collider[] = []
    for (let i = 0; i < v.body.numColliders(); i++) if (!v.body.collider(i).isSensor()) chassis.push(v.body.collider(i))
    const active = (flora as unknown as { activeList: { colliders: RAPIER.Collider[] }[] }).activeList
    let deepest = Infinity, pressed = 0
    const step = () => {
      flora.step(v.body, FIXED_DT); h.step(v)
      for (const e of active) for (const col of e.colliders) for (const ch of chassis) {
        const hit = ch.contactCollider(col, 0)
        if (hit) deepest = Math.min(deepest, hit.distance)
      }
    }
    try {
      for (let i = 0; i < 50; i++) step()
      // Drive on at a walk for four seconds, then let go of the throttle.
      for (let i = 0; i < Math.round(4 / FIXED_DT); i++) { input.y = -v.body.linvel().z < 3 ? 1 : 0; step(); pressed = Math.max(pressed, lean) }
      input.y = 0
      for (let i = 0; i < Math.round(2 / FIXED_DT); i++) step()
      expect(pressed, 'pressed over by the hull').toBeGreaterThan(0.3)
      expect(deepest, 'deepest a plant piece went into the hull').toBeGreaterThan(-PIERCE_MOST)
      const hull = v.body.translation()
      v.body.setTranslation({ x: hull.x - 12, y: hull.y, z: hull.z + 12 }, true)
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      for (let i = 0; i < Math.round(6 / FIXED_DT); i++) step()
      expect(lean, 'up again once it has gone').toBeLessThan(0.02)
    } finally { flora.dispose(); v.dispose(); h.world.free() }
  })
})

describe('a bent plant stays one body', () => {
  // Bug this catches: a joint that opens, so a branch hangs apart from its trunk or a step shows
  // where two sections meet. The drawing bends each vertex by its rest place alone (curveOntoSpring,
  // mirrored by chainBentPoint), so every vertex the mesh shares stays shared and no edge tears.
  it('keeps every edge of every soft form within a factor of two of its rest length, bent fully any way', () => {
    for (const kind of SOFT_KINDS) {
      const shape = buildReefShape(kind, 8526)
      const c = plantChain(chainShape(shape.position, shape.top), OWNER_STAGHORN.girth, OWNER_STAGHORN.scale, 0.8)
      const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw)
      const n = shape.position.length / 3
      const rest = new Float32Array(n * 3)
      for (let i = 0; i < n; i++) {
        const x = shape.position[i * 3] * c.girth, z = shape.position[i * 3 + 2] * c.girth
        rest[i * 3] = x * cos + z * sin; rest[i * 3 + 1] = shape.position[i * 3 + 1] * c.scale; rest[i * 3 + 2] = -x * sin + z * cos
      }
      const out = new THREE.Vector3(), bent = new Float32Array(n * 3)
      for (const dir of [0, Math.PI / 2, Math.PI, 4]) {
        const lx = Math.cos(dir) * c.bend, lz = Math.sin(dir) * c.bend
        for (let i = 0; i < n; i++) {
          chainBentPoint(c, lx, lz, { x: rest[i * 3], y: rest[i * 3 + 1], z: rest[i * 3 + 2] }, out)
          bent[i * 3] = out.x; bent[i * 3 + 1] = out.y; bent[i * 3 + 2] = out.z
          expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)
        }
        let worst = 1
        const len = (arr: Float32Array, i: number, j: number) => Math.hypot(arr[i * 3] - arr[j * 3], arr[i * 3 + 1] - arr[j * 3 + 1], arr[i * 3 + 2] - arr[j * 3 + 2])
        for (let t = 0; t < shape.index.length; t += 3) for (const [i, j] of [[0, 1], [1, 2], [2, 0]]) {
          const a = shape.index[t + i], b = shape.index[t + j], r = len(rest, a, b)
          if (r < 1e-4) continue
          const k = len(bent, a, b) / r
          worst = Math.max(worst, k, 1 / k)
        }
        expect(worst, `kind ${kind}, lean toward ${dir.toFixed(2)} rad`).toBeLessThan(2)
      }
    }
  })

  it('keeps each band of its colliders touching the next, bent fully', async () => {
    const { createWorld } = await import('../../src/core/physics')
    const { bendChainColliders, chainColliders } = await import('../../src/world/terrain/plantChain')
    for (const kind of SOFT_KINDS) {
      const world = createWorld(9.81)
      try {
        const c = chainOf(kind, OWNER_STAGHORN.scale, OWNER_STAGHORN.girth, 0.8)
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
        const cols = chainColliders(c).map(d => world.createCollider(d, body))
        bendChainColliders(body, c, c.bend, 0, c.bend)
        const bands: RAPIER.Collider[][] = []
        let k = 0
        for (const band of c.shape.bands) bands.push(cols.slice(k, (k += band.pieces.length)))
        for (let b = 0; b + 1 < bands.length; b++) {
          let gap = Infinity
          for (const p of bands[b]) for (const q of bands[b + 1]) { const hit = p.contactCollider(q, 1); if (hit) gap = Math.min(gap, hit.distance) }
          expect(gap, `kind ${kind}, bands ${b} and ${b + 1}`).toBeLessThanOrEqual(0.01)
        }
      } finally { world.free() }
    }
  })
})
