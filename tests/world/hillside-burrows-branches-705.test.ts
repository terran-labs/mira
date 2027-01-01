/** Current dry caves earn their portals with real side galleries and a circuit. */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { INSET_CARVE_ROAD_CLEAR } from '../../src/world/terrain/terrainInsets'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import {
  floorAt, hasSpringFan, isBurrow, toWorld,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { FINDS_PER_CAVE, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { mineralSpring } from '../../src/world/terrain/caves/mineralSpring'
import { isSeaCavern } from '../../src/world/terrain/caves/seaCaveLayout'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function buildWorld(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return { data, ground: new HeightSampler(data) }
}

function meshHealth(positions: Float32Array, normals: Float32Array, indices: Uint32Array) {
  let agree = 0
  let inRange = true
  const count = positions.length / 3
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    if (indices[i] >= count || indices[i + 1] >= count || indices[i + 2] >= count) inRange = false
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    const dot = fx * (normals[a] + normals[b] + normals[c])
      + fy * (normals[a + 1] + normals[b + 1] + normals[c + 1])
      + fz * (normals[a + 2] + normals[b + 2] + normals[c + 2])
    if (dot > 0) agree++
  }
  return {
    agree: indices.length > 0 ? agree / (indices.length / 3) : 0,
    inRange,
    finite: positions.every(Number.isFinite) && normals.every(Number.isFinite),
  }
}

function segmentHitsCollider(
  vertices: Float32Array,
  indices: Uint32Array,
  px: number,
  y0: number,
  y1: number,
  pz: number,
): boolean {
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, d = indices[i + 2] * 3
    const ax = vertices[a] - px, az = vertices[a + 2] - pz
    const bx = vertices[b] - px, bz = vertices[b + 2] - pz
    const dx = vertices[d] - px, dz = vertices[d + 2] - pz
    const w0 = bx * dz - bz * dx, w1 = dx * az - dz * ax, w2 = ax * bz - az * bx
    if ((w0 < 0 || w1 < 0 || w2 < 0) && (w0 > 0 || w1 > 0 || w2 > 0)) continue
    const sum = w0 + w1 + w2
    if (Math.abs(sum) < 1e-9) continue
    const y = (w0 * vertices[a + 1] + w1 * vertices[b + 1] + w2 * vertices[d + 1]) / sum
    if (y > y0 && y < y1) return true
  }
  return false
}

describe('Connected mountain caves', () => {
  it('never fills an unused slot with a shelter, burrow or unbranched bore', () => {
    const worlds = [
      ['volcanic', 3], ['desert', 7], ['alpine', 7], ['alpine', 373048], ['archipelago', 8526],
      ['ice', 7], ['badlands', 3], ['moon', 1], ['swamp', 7], ['ares', 1], ['obsidian', 1],
    ] as const
    for (const [planet, seed] of worlds) {
      const { data } = buildWorld(planet, seed)
      for (const c of data.caverns ?? []) {
        expect(c.shelter || isBurrow(c), planet).toBeFalsy()
        if (isSeaCavern(c) || c.yetiSanctuary) continue
        expect(c.branches?.length ?? 0, planet).toBeGreaterThanOrEqual(2)
        expect(c.loops?.length ?? 0, planet).toBeGreaterThan(0)
        if (c.through) expect(c.exitPortal!, planet).toBeGreaterThan(c.portal)
      }
    }
  })

  it('keeps the Ares drive-out open and joins both side chambers through solid rock', () => {
    const { data } = buildWorld('ares', 4)
    applyRealHoleOpenings(data)
    const c = data.caverns!.find(c => Math.hypot(c.x - 817, c.z + 352) < c.tunnelHalf)!
    expect(c.realHole).toBe(true)
    expect(c.branches?.length).toBeGreaterThanOrEqual(2)
    const loop = c.loops![0].points
    const { vertices, indices } = buildCavernVolume(data, c, 1).collider
    const point = { x: 0, z: 0 }
    for (let i = 1; i < loop.length; i++) {
      const a = loop[i - 1], b = loop[i]
      const steps = Math.ceil(Math.hypot(b.s - a.s, b.t - a.t) / 2)
      for (let j = 0; j <= steps; j++) {
        const s = a.s + (b.s - a.s) * j / steps
        toWorld(c, s, a.t + (b.t - a.t) * j / steps, point)
        const x = point.x - c.centreX, z = point.z - c.centreZ, y = floorAt(c, s)
        expect(segmentHitsCollider(vertices, indices, x, y - 1, y + 1, z)).toBe(true)
        expect(segmentHitsCollider(vertices, indices, x, y + 1, y + 4, z)).toBe(false)
        expect(segmentHitsCollider(vertices, indices, x, y + 4, y + 20, z)).toBe(true)
      }
    }
  })

  // The old exit at (409.7, -492.9) moved with the mountain. Check every
  // road-adjacent cut on the original seed and a through crossing on Fire 6.
  it.each([805284, 6])('keeps Fire galleries off the downhill road shoulder on %i', seed => {
    const { data } = buildWorld('volcanic', seed)
    let adjacent = 0
    for (const c of data.caverns!) {
      const { nx, nz, ix0, iz0, heights } = c.ground
      let touches = false
      for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
        const i = (iz0 + z) * data.resolution + ix0 + x
        if (data.roadDist[i] >= INSET_CARVE_ROAD_CLEAR) continue
        touches = true
        expect(data.heights[i]).toBe(heights[z * nx + x])
      }
      if (!touches) continue
      expect(c.loops?.length).toBeGreaterThan(0)
      expect(c.branches?.length).toBeGreaterThanOrEqual(2)
      if (seed !== 6 || c.through) adjacent++
    }
    expect(adjacent).toBeGreaterThan(0)
  })

  it.each([['alpine', 856324], ['swamp', 7]] as const)(
    'feeds a real pool from the rock and embeds minerals in the %s crossing', (planet, seed) => {
      const { data } = buildWorld(planet, seed)
      applyRealHoleOpenings(data)
      const c = data.caverns!.find(a => a.archetype === 'grand-cathedral')!
      expect(c.realHole && c.through && c.hasCrystals).toBe(true)
      const p = c.mineralPool!
      const vol = buildCavernVolume(data, c, 1)
      const { vertices, indices } = vol.collider
      const x = p.x - c.centreX, z = p.z - c.centreZ
      expect(segmentHitsCollider(vertices, indices, x, p.surface - 2, p.surface, z)).toBe(true)
      expect(segmentHitsCollider(vertices, indices, x, p.surface, p.surface + 3, z)).toBe(false)
      const spring = mineralSpring(c, vol)
      try {
        const flow = spring.geometry.getAttribute('springFlow')
        if (hasSpringFan(c)) {
          // In a hall the source is on the wall. Every visible run must
          // stay against solid stone all the way down from the source.
          const pos = spring.geometry.getAttribute('position')
          let top = -Infinity
          for (let i = 0; i < flow.count; i++) {
            if (flow.getZ(i) > -2 || !flow.getW(i)) continue
            const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i)
            let nearest = Infinity
            for (let k = 0; k < vertices.length; k += 3) {
              const dx = vertices[k] - px, dy = vertices[k + 1] - py, dz = vertices[k + 2] - pz
              nearest = Math.min(nearest, dx * dx + dy * dy + dz * dz)
            }
            expect(nearest).toBeLessThan(0.02 ** 2)
            top = Math.max(top, py)
          }
          expect(top - p.surface).toBeGreaterThan(3)
        } else {
          let height = 0
          for (let i = 0; i < flow.count; i++) height = Math.max(height, flow.getZ(i) - 1)
          expect(height).toBeGreaterThan(3)
          expect(segmentHitsCollider(vertices, indices, p.fallX - c.centreX,
            p.surface + 2, p.surface + height, p.fallZ - c.centreZ)).toBe(true)
        }
      } finally {
        spring.geometry.dispose()
      }
      const finds = planCaveFinds(data, c, vol)
      expect(finds.some(f => f.family === 'slab' && f.surface)).toBe(true)
    },
  )

  it('welds branching subterranean galleries and turnaround pockets cleanly into parent cavern meshes and colliders', () => {
    const w = { x: 0, z: 0 }
    let verifiedBranchedCaverns = 0

    for (const [planet, seed] of [['volcanic', 3], ['alpine', 7], ['ice', 7]] as const) {
      const { data, ground } = buildWorld(planet, seed)
      const caverns = data.caverns ?? []

      // Check branched caverns / volcano chambers.
      for (const c of caverns) {
        const branches = c.branches ?? []
        if (branches.length === 0) continue
        verifiedBranchedCaverns++
        expect(branches.length).toBeLessThanOrEqual(c.descent ? 7 : 5)

        const vol = buildCavernVolume(data, c, 1)
        const rock = meshHealth(vol.rock.positions, vol.rock.normals, vol.rock.indices)
        const hill = meshHealth(vol.ground.positions, vol.ground.normals, vol.ground.indices)
        expect(rock.finite && hill.finite && rock.inRange && hill.inRange, `${planet} ${seed} branched mesh finite`).toBe(true)
        expect(rock.agree, `${planet} ${seed} branched rock outward normals`).toBeGreaterThan(0.995)
        expect(hill.agree, `${planet} ${seed} branched hill outward normals`).toBeGreaterThan(0.99)

        for (const br of branches) {
          // Unobstructed vehicle lane from fork into back turnaround pocket.
          for (let u = 2; u <= br.length; u += 4) {
            const ls = br.startS + u * br.dirS
            const lt = br.startT + u * br.dirT
            toWorld(c, ls, lt, w)
            const fl = ground.heightAt(w.x, w.z)
            expect(Number.isFinite(fl)).toBe(true)
            expect(
              segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - c.centreX, fl + 0.35, fl + 3.6, w.z - c.centreZ),
              `${planet} ${seed} clear branch lane u=${u}`,
            ).toBe(false)
          }
          // Solid rock roof overhead at back turnaround pocket centre.
          const pS = br.startS + br.length * br.dirS
          const pT = br.startT + br.length * br.dirT
          toWorld(c, pS, pT, w)
          const pFl = ground.heightAt(w.x, w.z)
          expect(
            segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - c.centreX, pFl + 3.8, pFl + 90, w.z - c.centreZ),
            `${planet} ${seed} solid branch pocket roof`,
          ).toBe(true)
        }

        // A few deliberate finds, one more for each branch pocket, never a scatter (#724).
        const finds = planCaveFinds(data, c, vol)
        expect(finds.length, `${planet} ${seed} branched cavern finds`).toBeGreaterThanOrEqual(2)
        expect(finds.length).toBeLessThanOrEqual(FINDS_PER_CAVE.maxChamber)
      }

    }

    expect(verifiedBranchedCaverns, 'at least one major cavern/volcano chamber welds branching galleries').toBeGreaterThanOrEqual(2)
  }, 120000)
})
