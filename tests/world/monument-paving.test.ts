/**
 * #484 & #491: wheels rest on what is drawn at every height on the landmarks and structures,
 * and no stone collider stands outside drawn stone as an invisible bumper or air ledge.
 *
 * Bugs caught: paving drawn 16 cm above the ground with no collider under it (the owner's
 * buggy sunk to the hubs in the Alpine dial, v26.12.817); a plinth, collar or footing drawn
 * wider than the collider inside it; the paving's collider standing proud of the drawn paving
 * (an invisible step); box/cylinder/beam colliders standing up to 60 cm outside stone feet at
 * ground level (#491); high stone crowns, rings, bowls and decks missing solid tops (#491);
 * a rim a vehicle stops dead at; the paving drawn bent with the stone instead of with the
 * ground, which lifts it off the wheels towards its rim; a collider appearing under a vehicle
 * already parked on the paving and throwing it.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import { VEHICLE_KINDS, createVehicle } from '../../src/vehicles'
import { tyreGeometry, type MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { applyPlanet } from '../../src/world/planets'
import { canonicalSeed } from '../../src/core/publicWorlds'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass, type TerrainData } from '../../src/world/terrain/generate'
import { roadsPass } from '../../src/world/terrain/roads'
import { lavaPass } from '../../src/world/terrain/lava'
import { monumentPass, type MonumentPlacement } from '../../src/world/terrain/monumentLayout'
import type { ArchitectureKind, ArchitecturePlacement } from '../../src/world/terrain/architectureLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import {
  MONUMENT_PAVING_RADIUS, MONUMENT_VARIANT_COUNT, PAVING_LIFT, PAVING_RIM, buildMonumentShape, type GroundFn, type MonumentShape, type ShapeMesh,
} from '../../src/world/terrain/monumentShapes'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { Monument, monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

type Site = { x: number; y: number; z: number; dirX: number; dirZ: number; scale: number }

/** Plan-view lookup of a drawn mesh's topmost surface, in the site's own (scaled) frame. */
function drawnSurface(mesh: ShapeMesh): (lx: number, lz: number) => number {
  const B = 1, buckets = new Map<number, number[]>()
  const key = (a: number, b: number) => (a + 512) * 1024 + (b + 512)
  const p = mesh.position, idx = mesh.index
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const x0 = Math.floor(Math.min(p[a], p[b], p[c]) / B), x1 = Math.floor(Math.max(p[a], p[b], p[c]) / B)
    const z0 = Math.floor(Math.min(p[a + 2], p[b + 2], p[c + 2]) / B), z1 = Math.floor(Math.max(p[a + 2], p[b + 2], p[c + 2]) / B)
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      let l = buckets.get(key(cx, cz))
      if (!l) buckets.set(key(cx, cz), l = [])
      l.push(t)
    }
  }
  return (x, z) => {
    let top = -Infinity
    for (const t of buckets.get(key(Math.floor(x / B), Math.floor(z / B))) ?? []) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
      const d = (p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[c] - p[a]) * (p[b + 2] - p[a + 2])
      if (Math.abs(d) < 1e-9) continue
      const bq = ((x - p[a]) * (p[c + 2] - p[a + 2]) - (p[c] - p[a]) * (z - p[a + 2])) / d
      const bw = ((p[b] - p[a]) * (z - p[a + 2]) - (x - p[a]) * (p[b + 2] - p[a + 2])) / d
      if (bq < -1e-6 || bw < -1e-6 || bq + bw > 1 + 1e-6) continue
      top = Math.max(top, p[a + 1] + (p[b + 1] - p[a + 1]) * bq + (p[c + 1] - p[a + 1]) * bw)
    }
    return top
  }
}

/** The site's colliders in a Rapier world, built the way MonumentSystem builds them. */
function placeColliders(world: RAPIER.World, shape: MonumentShape, site: Site, which: 'all' | 'paving' | 'stone' = 'all') {
  const yaw = Math.atan2(site.dirX, site.dirZ)
  const specs = which === 'all'
    ? [...shape.colliders, ...shape.fitted]
    : which === 'paving'
      ? shape.fitted.filter(c => c.kind === 'mesh')
      : [...shape.colliders, ...shape.fitted.filter(c => c.kind !== 'mesh')]
  return specs.map(spec => world.createCollider(monumentColliderDesc(spec, site, yaw).desc))
}

/** A Rapier triangle-mesh world of the exact drawn stone and paving, for bumper checks (#491). */
function buildDrawnWorld(shape: MonumentShape, site: Site): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const yaw = Math.atan2(site.dirX, site.dirZ), c = Math.cos(yaw), s = Math.sin(yaw)
  const addMesh = (pos: Float32Array, index: Uint32Array) => {
    const verts = new Float32Array(pos.length)
    for (let i = 0; i < pos.length; i += 3) {
      const lx = pos[i], ly = pos[i + 1], lz = pos[i + 2]
      verts[i] = site.x + lx * c + lz * s
      verts[i + 1] = site.y + ly
      verts[i + 2] = site.z - lx * s + lz * c
    }
    if (index.length >= 3) world.createCollider(RAPIER.ColliderDesc.trimesh(verts, index))
  }
  addMesh(shape.position, shape.index)
  if (shape.paving) addMesh(shape.paving.position, shape.paving.index)
  world.step()
  return world
}

/**
 * Top of the first solid under a point, from just above `y`: the higher of two rays a few
 * millimetres apart, since a vertical ray exactly on a shared edge can slip between two
 * triangles in Rapier. NaN when the point is inside a solid (hidden in stone).
 */
function solidTop(world: RAPIER.World, x: number, y: number, z: number): number {
  let top = -Infinity
  for (const [dx, dz] of [[0, 0], [0.0031, 0.0017]]) {
    const hit = world.castRay(new RAPIER.Ray({ x: x + dx, y: y + 0.6, z: z + dz }, { x: 0, y: -1, z: 0 }), 60, true)
    if (!hit) continue
    if (hit.timeOfImpact < 1e-4) return NaN
    top = Math.max(top, y + 0.6 - hit.timeOfImpact)
  }
  return top
}

/** Creased, sloping, rolling ground: the paving's collider has to follow every bit of it. */
const G = (x: number, z: number): number =>
  10 + 0.05 * x - 0.03 * z + 0.35 * Math.sin(0.45 * x) * Math.cos(0.33 * z) + 0.25 * Math.abs(((((x + z) * 0.15) % 2) + 2) % 2 - 1)

function localGround(site: Site): GroundFn {
  const yaw = Math.atan2(site.dirX, site.dirZ), c = Math.cos(yaw), s = Math.sin(yaw)
  return (lx, lz) => {
    const x = lx * site.scale, z = lz * site.scale
    return (G(site.x + x * c + z * s, site.z - x * s + z * c) - site.y) / site.scale
  }
}

interface Misfit { where: string; gap: number; up: number }

/**
 * Every upward-facing surface a shape draws at any height against the solid under it, plus
 * reverse probes confirming no stone collider stands outside drawn stone at ground level or
 * in open air (#484, #491).
 */
function checkSurfaces(label: string, shape: MonumentShape, site: Site): { checked: number; misfits: Misfit[]; count: number } {
  const yaw = Math.atan2(site.dirX, site.dirZ), c = Math.cos(yaw), s = Math.sin(yaw)
  const toWorld = (lx: number, lz: number): [number, number] => [site.x + lx * c + lz * s, site.z - lx * s + lz * c]
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const pavingOnly = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const stoneOnly = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const drawn = buildDrawnWorld(shape, site)
  placeColliders(world, shape, site)
  placeColliders(pavingOnly, shape, site, 'paving')
  placeColliders(stoneOnly, shape, site, 'stone')
  world.step(); pavingOnly.step(); stoneOnly.step()
  const misfits: Misfit[] = []
  let checked = 0
  const check = (lx: number, ly: number, lz: number, part: 'stone' | 'paving' | 'bevel') => {
    const [x, z] = toWorld(lx, lz)
    const y = site.y + ly, g = G(x, z)
    if (y < g + 0.005 || (part !== 'stone' && y > g + 3)) return
    const top = solidTop(world, x, y, z)
    if (Number.isNaN(top)) return
    checked++
    // Level paving, its bevel, and stone at any height: each must have a solid flush under its drawn top.
    const tol = part === 'stone' ? 0.03 : part === 'paving' ? 0.02 : 0.05
    const gap = y - Math.max(top, g)
    if (gap > tol) misfits.push({ where: `${label} ${part} sinks at (${lx.toFixed(2)}, ${ly.toFixed(2)}, ${lz.toFixed(2)})`, gap, up: y - g })
    if (part !== 'stone') {
      // ... and the paving's own collider never stands proud of the paving.
      const own = solidTop(pavingOnly, x, y, z)
      if (own - y > 0.02) misfits.push({ where: `${label} paving collider proud at (${lx.toFixed(2)}, ${lz.toFixed(2)})`, gap: own - y, up: y - g })
    }
  }
  // Stone: four points on every upward-facing triangle at every height (#491).
  const p = shape.position, idx = shape.index
  for (let t = 0; t < idx.length; t += 3) {
    const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3
    const ux = p[ib] - p[ia], uy = p[ib + 1] - p[ia + 1], uz = p[ib + 2] - p[ia + 2]
    const vx = p[ic] - p[ia], vy = p[ic + 1] - p[ia + 1], vz = p[ic + 2] - p[ia + 2]
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
    const L = Math.hypot(gx, gy, gz)
    if (L < 1e-6 || gy / L < 0.7) continue
    for (const [a, b, w] of [[1 / 3, 1 / 3, 1 / 3], [0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8]]) {
      check(p[ia] * a + p[ib] * b + p[ic] * w, p[ia + 1] * a + p[ib + 1] * b + p[ic + 1] * w, p[ia + 2] * a + p[ib + 2] * b + p[ic + 2] * w, 'stone')
    }
  }
  // Paving: a polar grid over its level part, and densely across the bevel and rim.
  if (shape.paving) {
    const top = drawnSurface(shape.paving)
    const pp = shape.paving.position
    let rim = 0
    for (let i = 0; i < pp.length; i += 3) rim = Math.max(rim, Math.hypot(pp[i], pp[i + 2]))
    const R = rim - PAVING_RIM * site.scale
    const sample = (r: number, a: number) => {
      const lx = r * Math.cos(a), lz = r * Math.sin(a), ly = top(lx, lz)
      if (Number.isFinite(ly)) check(lx, ly, lz, r < R - 0.3 ? 'paving' : 'bevel')
    }
    for (let r = 0.31; r < R - 0.3; r += 0.37) for (let k = 0, n = Math.max(8, Math.ceil((2 * Math.PI * r) / 0.53)); k < n; k++) sample(r, (k + 0.37) / n * 2 * Math.PI)
    for (let r = R - 0.3; r < rim; r += 0.047) for (let k = 0; k < 96; k++) sample(r, (k + 0.29) / 96 * 2 * Math.PI)
  }
  // Reverse check (#491): no stone collider stands more than 6 cm outside drawn stone at ground
  // level (0..3 m) or in open air above. Projecting the ray hit onto stoneOnly removes grazing
  // GJK raycast noise on tall vertical faces so only true collider surfaces are measured.
  const bumperTol = 0.06
  const probeOutside = (x: number, y: number, z: number, kind: string) => {
    const surf = stoneOnly.projectPoint({ x, y, z }, true)
    const hx = surf ? surf.point.x : x, hy = surf ? surf.point.y : y, hz = surf ? surf.point.z : z
    const g = G(hx, hz)
    if (hy < g + 0.15) return
    const proj = drawn.projectPoint({ x: hx, y: hy, z: hz }, true)
    if (!proj || proj.isInside) return
    const d = Math.hypot(proj.point.x - hx, proj.point.y - hy, proj.point.z - hz)
    if (d > bumperTol) misfits.push({ where: `${label} ${kind} proud at (${(hx - site.x).toFixed(1)}, ${(hz - site.z).toFixed(1)})`, gap: d, up: hy - g })
  }
  const ringR = 28
  for (const hOff of [0.4, 1.0, 1.8, 2.6]) {
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2
      const ox = site.x + Math.cos(a) * ringR, oz = site.z + Math.sin(a) * ringR
      const dx = -Math.cos(a), dz = -Math.sin(a), y = site.y + hOff
      const hit = stoneOnly.castRay(new RAPIER.Ray({ x: ox, y, z: oz }, { x: dx, y: 0, z: dz }), ringR * 2, true)
      if (!hit || hit.timeOfImpact < 1e-4) continue
      const rx = ox + dx * hit.timeOfImpact, rz = oz + dz * hit.timeOfImpact
      if (y > G(rx, rz) + 3.0) continue
      probeOutside(rx, y, rz, 'ground bumper')
    }
  }
  for (let gx = -24; gx <= 24; gx += 0.75) {
    for (let gz = -24; gz <= 24; gz += 0.75) {
      const [x, z] = toWorld(gx, gz)
      const hit = stoneOnly.castRay(new RAPIER.Ray({ x, y: site.y + 60, z }, { x: 0, y: -1, z: 0 }), 80, true)
      if (!hit || hit.timeOfImpact < 1e-4) continue
      probeOutside(x, site.y + 60 - hit.timeOfImpact, z, 'open-air collider')
    }
  }
  world.free(); pavingOnly.free(); stoneOnly.free(); drawn.free()
  return { checked, misfits, count: shape.colliders.length + shape.fitted.length }
}

const KINDS: readonly ArchitectureKind[] = ['launch-ramp', 'spine-ramp', 'sky-overlook', 'chevron-arcade', 'split-kickers']
const worst = (m: Misfit[]) => m.sort((a, b) => b.gap - a.gap).slice(0, 5).map(f => `${f.where}: ${(f.gap * 100).toFixed(1)} cm, ${f.up.toFixed(2)} m up`)

describe('every surface a landmark or structure draws matches its solid colliders at all heights (#484, #491)', () => {
  it('keeps the Glacial core solid, the flutes open and the outer dial clear for driving (#1279)', () => {
    const tyre = tyreGeometry(1)
    const steeringWidth = 2 * (tyre.x + tyre.radius)
    // Nymlineth's monument sub-seed, then other cuts of the crown. A hull across a flute
    // would stop a probe in open air, while a triangle shell alone has a hollow centre.
    for (const seed of [884562705, 3, 977, 40213]) {
      const site = { x: 0, y: 0, z: 0, dirX: 0.6, dirZ: 0.8, kind: 4, radius: 15, scale: 1.04, seed }
      const shape = buildMonumentShape(site, -1, (x, z) => 0.1 * x - 0.06 * z)
      const drawn = buildDrawnWorld(shape, site)
      const solid = new RAPIER.World({ x: 0, y: 0, z: 0 })
      try {
        const stone = placeColliders(solid, shape, site, 'stone')
        solid.step()
        const radius = MONUMENT_PAVING_RADIUS[site.kind] * site.scale
        for (const y of [1, shape.height * 0.36, shape.height * 0.65]) {
          expect(stone.some(c => c.containsPoint({ x: 0, y, z: 0 }))).toBe(true)
          for (let i = 0; i < 48; i++) {
            const a = i * Math.PI / 24, x = Math.cos(a), z = Math.sin(a)
            const ray = new RAPIER.Ray({ x: x * radius, y, z: z * radius }, { x: -x, y: 0, z: -z })
            const hit = solid.castRay(ray, radius, true)
            expect(hit?.timeOfImpact).toBeGreaterThan(steeringWidth)
            // Above the high side of the paving, compare to the first visible face.
            if (y > 2) expect(hit!.timeOfImpact).toBeCloseTo(drawn.castRay(ray, radius, true)!.timeOfImpact, 3)
          }
        }
      } finally {
        drawn.free()
        solid.free()
      }
    }
  })

  it.each(Array.from({ length: MONUMENT_VARIANT_COUNT }, (_, k) => k))('landmark design %i on creased, sloping ground', kind => {
    let checked = 0, maxCount = 0
    const misfits: Misfit[] = []
    for (const seed of [3, 977, 40213]) {
      const site: MonumentPlacement = { x: 30, y: G(30, -20), z: -20, dirX: 0.6, dirZ: 0.8, kind, radius: 15, scale: 1.07, seed }
      const r = checkSurfaces(`design ${kind} seed ${seed}`, buildMonumentShape(site, -1, localGround(site)), site)
      checked += r.checked
      maxCount = Math.max(maxCount, r.count)
      misfits.push(...r.misfits)
    }
    expect(checked).toBeGreaterThan(5000)
    expect(maxCount).toBeLessThanOrEqual(110)
    expect(worst(misfits)).toEqual([])
  }, 60_000)

  it.each(KINDS)('structure %s on creased, sloping ground', kind => {
    let checked = 0, maxCount = 0
    const misfits: Misfit[] = []
    for (const seed of [5, 1312, 77001]) {
      const site: ArchitecturePlacement = { x: -40, y: G(-40, 25), z: 25, dirX: -0.8, dirZ: 0.6, kind, look: seed % 9, radius: 22, scale: 0.97, seed }
      const r = checkSurfaces(`${kind} seed ${seed}`, buildArchitectureShape(site, localGround(site)), site)
      checked += r.checked
      maxCount = Math.max(maxCount, r.count)
      misfits.push(...r.misfits)
    }
    expect(checked).toBeGreaterThan(300)
    expect(maxCount).toBeLessThanOrEqual(50)
    expect(worst(misfits)).toEqual([])
  }, 60_000)
})

/** A world's landmark, its ground, and a Rapier world holding the terrain and the landmark's colliders. */
function landmarkWorld(planet: string) {
  const seed = canonicalSeed(planet)
  applyPlanet(planet, seed)
  const data: TerrainData = generateTerrain(seed, currentTerrainSettings(), { passes: [shapePass, roadsPass, lavaPass, monumentPass] })
  const m = data.monument!
  const sampler = new HeightSampler(data)
  const yaw = Math.atan2(m.dirX, m.dirZ), c = Math.cos(yaw), s = Math.sin(yaw)
  const ground: GroundFn = (lx, lz) => {
    const x = lx * m.scale, z = lz * m.scale
    return (sampler.heightAt(m.x + x * c + z * s, m.z - x * s + z * c) - m.y) / m.scale
  }
  const shape = buildMonumentShape(m, -1, ground)
  const h = harness(9.81, false)
  Object.assign(h.terrain, {
    size: data.size,
    heightAt: (x: number, z: number) => sampler.heightAt(x, z),
    normalAt: (x: number, z: number, out: THREE.Vector3) => sampler.normalAt(x, z, out),
  })
  createTerrainCollider(h.world, data, m.x, m.z)
  const top = drawnSurface(shape.paving!)
  /** The drawn paving's top at a world point. */
  const pavingAt = (x: number, z: number): number => {
    const dx = x - m.x, dz = z - m.z
    return m.y + top(dx * c - dz * s, dx * s + dz * c)
  }
  let rim = 0
  const pp = shape.paving!.position
  for (let i = 0; i < pp.length; i += 3) rim = Math.max(rim, Math.hypot(pp[i], pp[i + 2]))
  return { data, m, shape, h, pavingAt, sampler, R: rim - PAVING_RIM * m.scale, yaw }
}

/** Heading whose forward (local -Z) points along (fx, fz). */
const headingFor = (fx: number, fz: number) => Math.atan2(-fx, -fz)

/** The paving spot nearest `from` where nothing of the stone stands over a vehicle's footprint. */
function clearSpot(L: ReturnType<typeof landmarkWorld>, from: number, to: number, step: number) {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const yaw = Math.atan2(L.m.dirX, L.m.dirZ)
  for (const spec of [...L.shape.colliders, ...L.shape.fitted.filter(c => c.kind !== 'mesh')]) world.createCollider(monumentColliderDesc(spec, L.m, yaw).desc)
  world.step()
  const box = new RAPIER.Cuboid(1.8, 0.8, 2.8)
  try {
    for (let r = from; step > 0 ? r <= to : r >= to; r += step) {
      for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2, x = L.m.x + r * Math.cos(a), z = L.m.z + r * Math.sin(a)
        const heading = headingFor(-Math.sin(a), Math.cos(a))
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading)
        // Down from high above to just over the paving: any hit is stone over the footprint.
        const floor = L.pavingAt(x, z) + 0.05 + 0.8
        if (!world.castShape({ x, y: L.m.y + 60, z }, q, { x: 0, y: -1, z: 0 }, box, 0, L.m.y + 60 - floor, true)) return { x, z, heading, r }
      }
    }
  } finally { world.free() }
  throw new Error(`no clear paving between ${from} and ${to} m`)
}

function buggyAt(L: ReturnType<typeof landmarkWorld>, x: number, z: number, heading: number, y?: number) {
  const v = createVehicle(L.h.game, L.h.terrain, 'buggy', new THREE.Vector3(x, y ?? L.pavingAt(x, z) + 1.2, z), heading) as MiraBuggy
  v.isLocal = true
  return v
}

/** Every grounded wheel's contact against the drawn paving under it: how far below it lies. */
function wheelSink(L: ReturnType<typeof landmarkWorld>, v: MiraBuggy): { grounded: number; worst: number } {
  let grounded = 0, worstSink = -Infinity
  for (const e of v.wheelEffects) {
    if (!e.grounded) continue
    grounded++
    worstSink = Math.max(worstSink, L.pavingAt(e.point.x, e.point.z) - e.point.y)
  }
  return { grounded, worst: worstSink }
}

const upOf = (v: MiraBuggy) => new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y

describe('a buggy rests on the paving it is drawn on', () => {
  it.each(['alpine', 'desert'])('on %s, at the paving nearest the centre and near the rim', planet => {
    const L = landmarkWorld(planet)
    placeColliders(L.h.world, L.shape, L.m)
    L.h.world.step()
    for (const spot of [clearSpot(L, 0, L.R, 0.5), clearSpot(L, L.R - 2.4, 0, -0.4)]) {
      const v = buggyAt(L, spot.x, spot.z, spot.heading)
      L.h.step(v, 200)
      const { grounded, worst: sink } = wheelSink(L, v)
      const where = `${planet} r ${spot.r.toFixed(1)} m`
      expect(grounded, where).toBe(v.wheelEffects.length)
      // Every contact is at the drawn top, give or take a couple of centimetres.
      expect(sink, where).toBeLessThan(0.02)
      expect(sink, where).toBeGreaterThan(-0.02)
      expect(upOf(v), where).toBeGreaterThan(0.97)
      const vel = v.body.linvel()
      expect(Math.hypot(vel.x, vel.y, vel.z), where).toBeLessThan(0.05)
      v.dispose()
    }
    L.h.world.free()
  }, 60_000)

  it('drives onto the Alpine dial from outside at walking pace without stopping at the rim', () => {
    const L = landmarkWorld('alpine')
    placeColliders(L.h.world, L.shape, L.m)
    L.h.world.step()
    const inner = clearSpot(L, L.R - 2.8, 0, -0.4)
    const ax = (inner.x - L.m.x) / inner.r, az = (inner.z - L.m.z) / inner.r
    const start = L.R + 6
    const x0 = L.m.x + ax * start, z0 = L.m.z + az * start
    const v = buggyAt(L, x0, z0, headingFor(-ax, -az), L.sampler.heightAt(x0, z0) + 1.2)
    // Driven by its own input here, as a remote or bot is, not by the player's keys.
    v.isLocal = false
    L.h.step(v, 100)
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation()))
    expect(fwd.x * -ax + fwd.z * -az).toBeGreaterThan(0.98)
    const radius = () => { const p = v.body.translation(); return Math.hypot(p.x - L.m.x, p.z - L.m.z) }
    let slowest = Infinity, reached = false, fastest = 0
    const log: string[] = []
    for (let i = 0; i < 1500 && !reached; i++) {
      const vel = v.body.linvel(), speed = Math.hypot(vel.x, vel.z)
      fastest = Math.max(fastest, speed)
      // Walking pace: a little throttle below 1.4 m/s, none above.
      v.input.y = speed < 1.4 ? 0.5 : 0
      L.h.step(v)
      const r = radius()
      if (r < L.R + 1.5 && r > L.R - 1.5) slowest = Math.min(slowest, speed)
      reached = r < L.R - 2.5
      if (i % 100 === 0) log.push(`t ${(i * FIXED_DT).toFixed(1)} r ${r.toFixed(2)} v ${speed.toFixed(2)}`)
    }
    expect(reached, `R ${L.R.toFixed(2)} fastest ${fastest.toFixed(2)} ${log.join('; ')}`).toBe(true)
    // Across the rim it keeps rolling: no wall, no lip to stop it dead.
    expect(slowest).toBeGreaterThan(0.6)
    expect(upOf(v)).toBeGreaterThan(0.95)
    v.dispose()
    L.h.world.free()
  }, 60_000)

  it('holds a hovercraft as high over the dial as over open ground', () => {
    // The hovercraft reads every heightfield as the terrain under heightAt, so a paving
    // collider that was one would leave it hovering 17 cm low over the dial.
    const settle = (h: ReturnType<typeof harness>, x: number, y: number, z: number) => {
      const v = createVehicle(h.game, h.terrain, 'hovercraft', new THREE.Vector3(x, y, z), 0)
      v.isLocal = false
      h.step(v as MiraBuggy, 300)
      const p = v.body.translation()
      v.dispose()
      return p.y
    }
    const flat = harness()
    const open = settle(flat, 0, 2, 0)
    flat.world.free()
    const L = landmarkWorld('alpine')
    placeColliders(L.h.world, L.shape, L.m)
    L.h.world.step()
    const spot = clearSpot(L, 0, L.R, 0.5)
    const top = L.pavingAt(spot.x, spot.z)
    const over = settle(L.h, spot.x, top + 2, spot.z) - top
    expect(Math.abs(over - open)).toBeLessThan(0.04)
    L.h.world.free()
  }, 60_000)

  it.each(VEHICLE_KINDS.map(k => k.kind))('lifts a %s parked on the bare ground under the paving gently when its collider appears', kind => {
    // A save from before #484, or a same-world rebuild (reseatPosition reads heightAt), seats a
    // vehicle 17 cm under the paving's top. Only its own suspension or hover may take it up.
    const L = landmarkWorld('alpine')
    const spot = clearSpot(L, 0, L.R, 0.5)
    const v = createVehicle(L.h.game, L.h.terrain, kind, new THREE.Vector3(spot.x, L.sampler.heightAt(spot.x, spot.z) + 1.5, spot.z), spot.heading)
    v.isLocal = false
    L.h.step(v as MiraBuggy, 300)
    const before = v.body.translation()
    placeColliders(L.h.world, L.shape, L.m)
    let fastest = 0, highest = -Infinity
    for (let i = 0; i < 300; i++) {
      L.h.step(v as MiraBuggy)
      const vel = v.body.linvel()
      fastest = Math.max(fastest, Math.hypot(vel.x, vel.y, vel.z))
      highest = Math.max(highest, v.body.translation().y)
    }
    const after = v.body.translation()
    expect(fastest).toBeLessThan(2)
    expect(highest - after.y).toBeLessThan(0.15)
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(0.3)
    expect(after.y).toBeGreaterThan(before.y + 0.05)
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y).toBeGreaterThan(0.97)
    v.dispose()
    L.h.world.free()
  }, 60_000)

  it('lifts a buggy parked on the bare ground under the paving gently onto it when its collider appears', () => {
    // A save from before #484 rests with its tyres 17 cm into the paving. When the world is
    // built the paving's collider appears under those wheels: only the springs may take it up.
    const L = landmarkWorld('alpine')
    const spot = clearSpot(L, 0, L.R, 0.5)
    const ground = L.sampler.heightAt(spot.x, spot.z)
    const v = buggyAt(L, spot.x, spot.z, spot.heading, ground + 1.2)
    // Settle on the bare terrain: the old floor.
    L.h.step(v, 200)
    const before = v.body.translation()
    placeColliders(L.h.world, L.shape, L.m)
    let fastest = 0, highest = -Infinity
    for (let i = 0; i < 200; i++) {
      L.h.step(v)
      const vel = v.body.linvel()
      fastest = Math.max(fastest, Math.hypot(vel.x, vel.y, vel.z))
      highest = Math.max(highest, v.body.translation().y)
    }
    const after = v.body.translation()
    // Taken up by its springs, not thrown: no faster than a brisk walk, and no hop past where it settles.
    expect(fastest).toBeLessThan(2)
    expect(highest - after.y).toBeLessThan(0.1)
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(0.3)
    expect(after.y - before.y).toBeGreaterThan(PAVING_LIFT * L.m.scale - 0.03)
    expect(upOf(v)).toBeGreaterThan(0.97)
    expect(wheelSink(L, v).worst).toBeLessThan(0.02)
    v.dispose()
    L.h.world.free()
  }, 60_000)
})

describe('the paving is drawn bent with the ground, the stone with itself', () => {
  it('keeps every paving mesh out from under a rigid curve root, and every collider in the world', () => {
    // The planet's curve bends a rigid root as one piece about its centre, which draws a point
    // d metres out about d^2 / 2R higher than the ground there: 15 cm at an Alpine dial's rim.
    const L = landmarkWorld('alpine')
    const sampler = L.sampler
    sampler.data.architectures = [
      { x: L.m.x + 300, y: sampler.heightAt(L.m.x + 300, L.m.z), z: L.m.z, dirX: 0, dirZ: 1, kind: 'split-kickers', look: 2, radius: 22, scale: 1, seed: 4 },
    ]
    const scene = new THREE.Scene()
    const before = L.h.world.colliders.len()
    const system = new Monument(scene, L.h.world, sampler)
    const meshes: THREE.Mesh[] = []
    scene.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh) })
    const rigid = (o: THREE.Object3D | null): boolean => { for (; o; o = o.parent) if (o.userData.rigidCurveRoot) return true; return false }
    const paving = meshes.filter(m => m.name.endsWith('paving'))
    expect(paving.map(m => m.name).sort()).toEqual(['monument-architecture-split-kickers-paving', 'monument-paving'])
    for (const m of paving) expect(rigid(m), m.name).toBe(false)
    expect(rigid(meshes.find(m => m.name === 'monument-structure')!)).toBe(true)
    // Each paving has one mesh; the rest are the stone's primitives and fitted hulls.
    const shapes = system as unknown as { colliders: unknown[]; archEntries: { colliders: unknown[] }[] }
    expect(L.h.world.colliders.len() - before).toBe(shapes.colliders.length + shapes.archEntries[0].colliders.length)
    system.dispose()
    expect(L.h.world.colliders.len()).toBe(before)
    L.h.world.free()
  }, 60_000)
})

describe('a buggy set down on high drawn stone tops rests on them (#491)', () => {
  it('rests upright on Dolmen Sanctum crown slats (~16 m up) and Sky Overlook hex deck', () => {
    const cases: { name: string; shape: MonumentShape; site: Site; lx: number; lz: number; minTop: number }[] = []
    const dolmenSite: MonumentPlacement = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 8, radius: 15, scale: 1, seed: 3 }
    const dolmenShape = buildMonumentShape(dolmenSite, -1, () => 0)
    const dolmenTop = drawnSurface(dolmenShape)
    // Pick a slat ring point around r = 6.2 m (right over the Dolmen ring beam + radial slats).
    let bestDolmen: { lx: number; lz: number; y: number } = { lx: 6.2, lz: 0, y: -Infinity }
    for (let k = 0; k < 36; k++) {
      const a = (k / 36) * Math.PI * 2, lx = 6.2 * Math.cos(a), lz = 6.2 * Math.sin(a)
      const y = dolmenTop(lx, lz)
      if (y > bestDolmen.y) bestDolmen = { lx, lz, y }
    }
    cases.push({ name: 'dolmen-crown', shape: dolmenShape, site: dolmenSite, lx: bestDolmen.lx, lz: bestDolmen.lz, minTop: 12 })

    const overlookSite: ArchitecturePlacement = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 'sky-overlook', look: 2, radius: 22, scale: 1, seed: 5 }
    const overlookShape = buildArchitectureShape(overlookSite, () => 0)
    // Hex deck outer corner (z = 11.5, x = 5.5) that the old rectangular box collider missed.
    cases.push({ name: 'sky-overlook-hex-deck', shape: overlookShape, site: overlookSite, lx: 4.0, lz: 11.5, minTop: 6 })

    for (const c of cases) {
      const top = drawnSurface(c.shape)(c.lx, c.lz)
      expect(top, `${c.name} drawn top height`).toBeGreaterThan(c.minTop)
      const h = harness()
      placeColliders(h.world, c.shape, c.site)
      h.world.step()
      const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(c.lx, top + 0.8, c.lz), 0) as MiraBuggy
      v.isLocal = true
      v.input.brakes = true
      h.step(v, 180)
      const pos = v.body.translation()
      expect(pos.y, `${c.name} vehicle stays above drawn top`).toBeGreaterThan(top)
      expect(pos.y - top, `${c.name} vehicle rests on top, not floating`).toBeLessThan(1.4)
      expect(upOf(v), `${c.name} vehicle upright`).toBeGreaterThan(0.9)
      v.dispose()
      h.world.free()
    }
  }, 60_000)
})
