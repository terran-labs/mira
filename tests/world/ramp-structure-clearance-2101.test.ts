/**
 * Ramp and structure deck-clearance invariants (#2101).
 *
 * Bugs these catch:
 * 1. Foundation collar or skirt geometry in `addRampDeck` rising above the curved
 *    drivable ramp deck on cross-slopes or ridges (Mire Seed 462129 `split-kickers`
 *    near (-660.4, 422.3), plus `sky-overlook` and other seeds).
 * 2. Circular plaza paving (`b.drape`) on `split-kickers` protruding above lower
 *    kicker approach decks on sloped ground.
 * 3. The `split-kickers` central divider monolith fin clipping inner guardrails or
 *    drivable decks on seeds with narrow lane offsets.
 * 4. Overlapping world placements between jump ramps/architectures and arrival pads,
 *    monuments, space bases, or sibling architectures across biomes.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Ray, Vector3 } from 'three'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { ArchitectureKind, ArchitecturePlacement } from '../../src/world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { dice, type GroundFn, type MonumentCollider } from '../../src/world/terrain/monumentShapes'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

const RAMP_KINDS: readonly ArchitectureKind[] = [
  'launch-ramp',
  'spine-ramp',
  'sky-overlook',
  'split-kickers',
]

const triA = new Vector3()
const triB = new Vector3()
const triC = new Vector3()
const triPt = new Vector3()

function raycastColliderMaxY(col: MonumentCollider, x: number, z: number): number {
  if (!col.points || !col.indices) return -Infinity
  const ray = new Ray(new Vector3(x, 80, z), new Vector3(0, -1, 0))
  const pts = col.points
  const idx = col.indices
  let best = -Infinity
  for (let i = 0; i < idx.length; i += 3) {
    triA.fromArray(pts, 3 * idx[i])
    triB.fromArray(pts, 3 * idx[i + 1])
    triC.fromArray(pts, 3 * idx[i + 2])
    if (ray.intersectTriangle(triA, triB, triC, false, triPt) && triPt.y > best) {
      best = triPt.y
    }
  }
  return best
}

function colliderBoundsXZ(col: MonumentCollider) {
  const pts = col.points!
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], z = pts[i + 2]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minX, maxX, minZ, maxZ }
}

/** Measure maximum height by which any non-deck structural mesh or paving exceeds a rampDeck surface. */
function measureDeckProtrusion(site: ArchitecturePlacement, ground: GroundFn) {
  const shape = buildArchitectureShape(site, ground)
  const decks = shape.fitted.filter(f => f.rampDeck && f.points && f.indices)
  // Non-deck solid trimeshes (collar, skirt) exclude outer guardrails (friction 0.08).
  const nonDeckSolids = shape.fitted.filter(f => !f.rampDeck && f.kind === 'trimesh' && f.friction !== 0.08 && f.points && f.indices)
  const pavings = shape.fitted.filter(f => f.kind === 'mesh' && f.points && f.indices)
  const xInset = site.kind === 'launch-ramp' ? 2.5 : 1.6

  let maxSolidOver = 0
  let maxPavingOver = 0
  for (const deck of decks) {
    const bb = colliderBoundsXZ(deck)
    const xLo = bb.minX + xInset
    const xHi = bb.maxX - xInset
    const zLo = bb.minZ + 0.35
    const zHi = bb.maxZ - 0.35
    for (let iz = 0; iz <= 16; iz++) {
      const z = zLo + ((zHi - zLo) * iz) / 16
      for (let ix = 0; ix <= 8; ix++) {
        const x = xLo + ((xHi - xLo) * ix) / 8
        const dy = raycastColliderMaxY(deck, x, z)
        if (!Number.isFinite(dy)) continue
        for (const other of nonDeckSolids) {
          const oy = raycastColliderMaxY(other, x, z)
          if (oy - dy > maxSolidOver) maxSolidOver = oy - dy
        }
        for (const pav of pavings) {
          const py = raycastColliderMaxY(pav, x, z)
          if (py - dy > maxPavingOver) maxPavingOver = py - dy
        }
      }
    }
  }
  return { shape, maxSolidOver, maxPavingOver }
}

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('ramp and structure deck-clearance invariants (#2101)', () => {
  it('eliminates collar, paving, and Rapier collider protrusions on Mire Seed 462129 near (-660.4, 422.3)', () => {
    applyPlanet('swamp', 462129, { fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(462129, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const site = (data.architectures ?? []).find(
      a => a.kind === 'split-kickers' && Math.hypot(wrapDelta(-660.4, a.x, data.size), wrapDelta(422.3, a.z, data.size)) < 40,
    )
    expect(site, 'Mire Seed 462129 split-kickers near (-660.4, 422.3)').toBeDefined()

    const yaw = Math.atan2(site!.dirX, site!.dirZ)
    const sinY = Math.sin(yaw)
    const cosY = Math.cos(yaw)
    const ground: GroundFn = (lx, lz) => {
      const wx = site!.x + (lx * cosY + lz * sinY) * site!.scale
      const wz = site!.z + (-lx * sinY + lz * cosY) * site!.scale
      return (sampler.heightAt(wx, wz) - site!.y) / site!.scale
    }

    const { shape, maxSolidOver, maxPavingOver } = measureDeckProtrusion(site!, ground)
    expect(maxSolidOver, 'zero collar/skirt protrusion above split-kickers decks').toBeLessThanOrEqual(0.005)
    expect(maxPavingOver, 'zero circular plaza protrusion above split-kickers decks').toBeLessThanOrEqual(0.005)

    // Verify Rapier top surface matches the rampDeck surface across Lane +1 (the exact ramp
    // visible from camera (-664.4, 22.6, 420.3)) with no collar wedge intercepting rays above the deck.
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const spec of [...shape.colliders, ...shape.fitted]) {
        world.createCollider(monumentColliderDesc(spec, site!, yaw).desc)
      }
      world.step()
      const lane1Deck = shape.fitted.filter(f => f.rampDeck && f.points && f.indices)[1]
      expect(lane1Deck).toBeDefined()
      const bb = colliderBoundsXZ(lane1Deck)
      for (let iz = 1; iz <= 15; iz++) {
        const lz = bb.minZ + ((bb.maxZ - bb.minZ) * iz) / 16
        for (const frac of [0.22, 0.5, 0.78]) {
          const lx = bb.minX + 1.4 + (bb.maxX - bb.minX - 2.8) * frac
          const deckLocalY = raycastColliderMaxY(lane1Deck, lx, lz)
          if (!Number.isFinite(deckLocalY)) continue
          const wx = site!.x + (lx * cosY + lz * sinY) * site!.scale
          const wz = site!.z + (-lx * sinY + lz * cosY) * site!.scale
          const hit = world.castRay(new RAPIER.Ray({ x: wx, y: site!.y + 40, z: wz }, { x: 0, y: -1, z: 0 }), 80, true)
          expect(hit, `Rapier hit on Lane +1 at local (${lx.toFixed(1)}, ${lz.toFixed(1)})`).not.toBeNull()
          const hitLocalY = (site!.y + 40 - hit!.timeOfImpact - site!.y) / site!.scale
          expect(
            hitLocalY - deckLocalY,
            `no solid obstacle above Lane +1 deck at local (${lx.toFixed(1)}, ${lz.toFixed(1)})`,
          ).toBeLessThanOrEqual(0.01)
        }
      }
    } finally {
      world.free()
    }
  })

  it('prevents collar, skirt, paving, and divider-fin intrusions across all ramp archetypes, seeds, and slopes', () => {
    const grounds: ReadonlyArray<readonly [string, GroundFn]> = [
      ['flat', () => 0],
      ['crossSlope+0.12', x => 0.12 * x],
      ['crossSlope-0.12', x => -0.12 * x],
      ['longSlope+0.08', (_x, z) => 0.08 * z],
      ['longSlope-0.08', (_x, z) => -0.08 * z],
      ['diagSlope', (x, z) => 0.10 * x + 0.07 * z],
      ['bowl', (x, z) => 0.008 * (x * x + z * z) - 0.5],
      ['ridge', (x, z) => -0.008 * (x * x + z * z) + 0.8],
    ]

    for (const kind of RAMP_KINDS) {
      for (const seed of [1, 42, 2093149446]) {
        for (const [label, ground] of grounds) {
          const site: ArchitecturePlacement = {
            x: 0, y: 10, z: 0, dirX: 0, dirZ: 1, kind, look: seed % 9, radius: 22, scale: 1, seed,
          }
          const { maxSolidOver, maxPavingOver } = measureDeckProtrusion(site, ground)
          expect(maxSolidOver, `${kind} seed=${seed} ${label} collar/skirt clear`).toBeLessThanOrEqual(0.005)
          expect(maxPavingOver, `${kind} seed=${seed} ${label} paving clear`).toBeLessThanOrEqual(0.005)
        }
      }
    }

    // Split-kickers central divider monolith fin must stay strictly clear of both inner guardrails
    // and drivable decks across seeds.
    for (let seed = 1; seed <= 60; seed++) {
      const site: ArchitecturePlacement = {
        x: 0, y: 10, z: 0, dirX: 0, dirZ: 1, kind: 'split-kickers', look: seed % 9, radius: 24, scale: 1, seed,
      }
      const shape = buildArchitectureShape(site, () => 0)
      const finHulls = shape.fitted.filter(f => f.kind === 'hull' && f.points)
      expect(finHulls.length).toBeGreaterThan(0)
      let finMaxAbsX = 0
      for (const h of finHulls) {
        const pts = h.points!
        for (let i = 0; i < pts.length; i += 3) {
          const ax = Math.abs(pts[i])
          if (ax > finMaxAbsX) finMaxAbsX = ax
        }
      }
      const d = dice(seed)
      const rawLaneOffX = d.f(5.4, 6.2)
      const halfW = d.f(4.2, 4.8)
      const laneOffX = Math.max(rawLaneOffX, halfW + 1.42)
      const innerCurbInnerEdge = laneOffX - (halfW + 0.28 + 0.36)
      expect(innerCurbInnerEdge - finMaxAbsX, `seed ${seed} divider fin clears inner guardrails`).toBeGreaterThan(0.1)
    }
  })

  it('keeps generated ramp decks and world structures clear of overlaps across every planet biome', () => {
    for (const planet of PLANETS) {
      const seed = planet.id === 'swamp' ? 462129 : 17
      applyPlanet(planet.id, seed, { fresh: true })
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const matPad = materializationPointOf(sampler)
      const archs = data.architectures ?? []
      const sbDiscs = (data.spaceBases ?? []).flatMap(spaceBaseDiscs)

      for (const site of archs) {
        const r = site.radius * site.scale
        const dist = (x: number, z: number) => Math.hypot(wrapDelta(site.x, x, data.size), wrapDelta(site.z, z, data.size))
        expect(dist(matPad.x, matPad.z), `${planet.id} ${site.kind} clear of MaterializationPad`).toBeGreaterThanOrEqual(r + PAD_DECK_RADIUS)
        if (data.monument) {
          expect(dist(data.monument.x, data.monument.z), `${planet.id} ${site.kind} clear of Monument`).toBeGreaterThanOrEqual(r + data.monument.radius * data.monument.scale)
        }
        for (const other of archs) {
          if (other === site) continue
          expect(dist(other.x, other.z), `${planet.id} ${site.kind} clear of ${other.kind}`).toBeGreaterThanOrEqual(r + other.radius * other.scale)
        }
        for (const sb of sbDiscs) {
          expect(dist(sb.x, sb.z), `${planet.id} ${site.kind} clear of SpaceBase`).toBeGreaterThanOrEqual(r + sb.r)
        }

        if (site.kind === 'chevron-arcade') continue
        const yaw = Math.atan2(site.dirX, site.dirZ)
        const sinY = Math.sin(yaw)
        const cosY = Math.cos(yaw)
        const ground: GroundFn = (lx, lz) => {
          const wx = site.x + (lx * cosY + lz * sinY) * site.scale
          const wz = site.z + (-lx * sinY + lz * cosY) * site.scale
          return (sampler.heightAt(wx, wz) - site.y) / site.scale
        }
        const { maxSolidOver, maxPavingOver } = measureDeckProtrusion(site, ground)
        expect(maxSolidOver, `${planet.id} seed=${seed} ${site.kind} zero solid protrusion`).toBeLessThanOrEqual(0.005)
        expect(maxPavingOver, `${planet.id} seed=${seed} ${site.kind} zero paving protrusion`).toBeLessThanOrEqual(0.005)
      }
    }
  }, 120_000)
})
