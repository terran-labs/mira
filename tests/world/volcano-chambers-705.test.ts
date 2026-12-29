/**
 * #705 Phase 3: Deep Volcano Interior Chambers & Catenary Lava Tubes.
 *
 * Invariants that must stay true across Volcanic, Alpine, Archipelago, Desert, and Obsidian worlds:
 *  - Deterministic placement of 1 to 2 deep volcano flank chambers / catenary lava tubes per world.
 *  - Strict caldera lava lake wall protection (`dist > lake.radius + 28 m` across cavity & carved cells).
 *  - Strict spiral/rim/plain/hill road protection (`>= 26 m` from cavity outline, `roadDist > 20` on carved cells).
 *  - Drivable wide entrances (`>= 10 m` wide, `>= 7 m` high, `catenary`/`cleft` profiles, approach grade `<= 24 deg`).
 *  - Finite outward-facing Surface Nets rock/ground meshes + welded trimesh collider with unobstructed drive lane.
 *  - Glowing magma-crack interior basalt (`glow > 0` deep inside, strictly `0` on exterior skin) and wide solid
 *    drivable basalt apron around any recessed shallow active-volcano magma pool (non-violence compliant).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import {
  CAVERN_REACH, cavernMagmaPoolSurfaceAt, centreline, floorAt,
  isVolcanoChamber, planDistance, rockField, toLocal, toWorld,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume, cavernRoofAt, MAGMA_LIGHT, MAGMA_LIGHT_HEIGHT, MAGMA_LIGHT_REACH } from '../../src/world/terrain/caves/cavernVolume'
import { FINDS_PER_CAVE, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import {
  MAX_VOLCANO_ENTRY_GRADE, VOLCANO_CALDERA_WALL_CLEARANCE, VOLCANO_ROAD_CLEARANCE,
} from '../../src/world/terrain/caves/volcanoChambers'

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

describe('#705 Phase 3: Deep volcano interior chambers and catenary lava tubes', () => {
  it('keeps looped flank galleries clear of caldera walls and spiral roads', () => {
    const cases: readonly [string, number][] = [
      ['volcanic', 1],
      ['volcanic', 3],
      ['volcanic', 4],
      ['volcanic', 7],
      ['alpine', 1],
      ['alpine', 7],
      ['alpine', 373048],
      ['archipelago', 8526],
      ['desert', 7],
      ['obsidian', 1],
    ]
    const w = { x: 0, z: 0 }
    const local = { s: 0, t: 0 }

    for (const [planet, seed] of cases) {
      const { data, ground } = buildWorld(planet, seed)
      const volcanoCaverns = (data.caverns ?? []).filter(isVolcanoChamber)
      // The Tropic ridge at 8526 fits a bore but cannot carry its return.
      // Active volcanic worlds still need an explorable flank.
      if (planet === 'volcanic') expect(volcanoCaverns.length).toBeGreaterThan(0)
      expect(volcanoCaverns.length, `${planet} ${seed} volcano chamber count <= 2`).toBeLessThanOrEqual(2)

      // Deterministic across rebuilds.
      const again = buildWorld(planet, seed).data
      expect(terrainChecksum(again), `${planet} ${seed} deterministic checksum`).toBe(terrainChecksum(data))
      expect((again.caverns ?? []).filter(isVolcanoChamber).length).toBe(volcanoCaverns.length)

      const v = data.layout.volcano
      const lake = data.lava.lake
      const lakeX = lake ? lake.x : v.x
      const lakeZ = lake ? lake.z : v.z
      const lakeR = Math.max(lake ? lake.radius : 0, v.calderaRadius)

      for (const c of volcanoCaverns) {
        expect(c.branches?.length ?? 0).toBeGreaterThanOrEqual(2)
        expect(c.loops?.length ?? 0).toBeGreaterThan(0)
        // Opening profile and drivable entrance sizing invariants.
        expect(['catenary', 'cleft']).toContain(c.profile)
        expect(c.tunnelHalf * 2, `${planet} ${seed} entrance width >= 10 m`).toBeGreaterThanOrEqual(10)
        expect(c.tunnelHeight, `${planet} ${seed} entrance height >= 7 m`).toBeGreaterThanOrEqual(7)

        // Approach grade <= 24 deg (tan 24 deg ~= 0.445) so every ground vehicle drives in & out smoothly.
        toWorld(c, -8, 0, w)
        const ap8 = ground.heightAt(w.x, w.z)
        toWorld(c, -16, 0, w)
        const ap16 = ground.heightAt(w.x, w.z)
        expect(Math.abs(c.y - ap8) / 8, `${planet} ${seed} 8 m entry grade`).toBeLessThanOrEqual(MAX_VOLCANO_ENTRY_GRADE + 0.01)
        expect(Math.abs(c.y - ap16) / 16, `${planet} ${seed} 16 m entry grade`).toBeLessThanOrEqual(MAX_VOLCANO_ENTRY_GRADE + 0.01)

        // Strict caldera wall clearance (> lake.radius + 28 m) and road clearance (>= 26 m) across cavity span.
        for (let ls = -c.apron; ls <= c.length + c.chamberLong; ls += 8) {
          const sc = Math.max(-c.apron, Math.min(c.length, ls))
          const mid = centreline(c, sc)
          const halfSpan = ls > c.length - c.chamberLong ? Math.max(c.tunnelHalf, c.chamberWide) : c.tunnelHalf
          for (const off of [-halfSpan, 0, halfSpan]) {
            toWorld(c, ls, mid + off, w)
            const dLake = Math.hypot(wrapDelta(w.x, lakeX, data.size), wrapDelta(w.z, lakeZ, data.size))
            expect(dLake, `${planet} ${seed} caldera clearance s=${ls}`).toBeGreaterThan(lakeR + VOLCANO_CALDERA_WALL_CLEARANCE)
            for (const road of data.roads) {
              expect(
                distanceToPolyline(road.points, road.closed, w.x, w.z),
                `${planet} ${seed} road (${road.kind}) clearance s=${ls}`,
              ).toBeGreaterThanOrEqual(VOLCANO_ROAD_CLEARANCE)
            }
          }
        }

        // Exact carved grid-cell audit: every heightfield sample touched stays > lakeR + 28 m and roadDist > 20 m.
        const g = c.ground
        const half = data.size / 2
        for (let iz = g.iz0; iz < g.iz0 + g.nz; iz++) {
          const wz = -half + iz * data.cell
          for (let ix = g.ix0; ix < g.ix0 + g.nx; ix++) {
            const wx = -half + ix * data.cell
            toLocal(c, wx, wz, local)
            if (planDistance(c, local.s, local.t) >= CAVERN_REACH) continue
            const idx = iz * data.resolution + ix
            expect(data.roadDist[idx], `${planet} ${seed} carved cell roadDist`).toBeGreaterThan(20)
            const dLake = Math.hypot(wrapDelta(wx, lakeX, data.size), wrapDelta(wz, lakeZ, data.size))
            expect(dLake, `${planet} ${seed} carved cell caldera clearance`).toBeGreaterThan(lakeR + VOLCANO_CALDERA_WALL_CLEARANCE)
          }
        }
      }
    }
  }, 120000)

  it('builds finite smooth trimesh volumes with unobstructed drive lanes, magma-crack glow, and non-trap aprons', () => {
    const w = { x: 0, z: 0 }
    const rockSample = { value: 0, skin: 0 }
    let checkedMagmaPool = false

    for (const [planet, seed] of [['volcanic', 3], ['alpine', 7]] as const) {
      const { data, ground } = buildWorld(planet, seed)
      const volcanoCaverns = (data.caverns ?? []).filter(isVolcanoChamber)
      expect(volcanoCaverns.length).toBeGreaterThanOrEqual(1)

      for (const c of volcanoCaverns) {
        const vol = buildCavernVolume(data, c, 1)
        const rock = meshHealth(vol.rock.positions, vol.rock.normals, vol.rock.indices)
        const hill = meshHealth(vol.ground.positions, vol.ground.normals, vol.ground.indices)
        expect(rock.finite && hill.finite && rock.inRange && hill.inRange, `${planet} ${seed} mesh finite`).toBe(true)
        expect(rock.agree, `${planet} ${seed} smooth outward rock normals`).toBeGreaterThan(0.995)
        expect(hill.agree, `${planet} ${seed} smooth outward hill normals`).toBeGreaterThan(0.99)
        expect(vol.rock.glow.every(Number.isFinite)).toBe(true)

        // Light only from what a driver can see (#724): on a hot world the floor's fissures glow and
        // the magma pool lights the rock that sees it; on a cold
        // world (Alpine) a chamber has no heat and no glow at all. Never on the hill's skin.
        let maxInteriorGlow = 0
        for (let i = 0; i < vol.rock.glow.length; i++) {
          if (vol.rock.skin[i] >= 0.5) {
            expect(vol.rock.glow[i], `${planet} ${seed} zero exterior glow`).toBe(0)
          } else if (vol.rock.glow[i] > maxInteriorGlow) {
            maxInteriorGlow = vol.rock.glow[i]
          }
        }
        if (planet === 'volcanic') expect(maxInteriorGlow, `${planet} ${seed} fissure and pool glow`).toBeGreaterThan(0)
        else expect(maxInteriorGlow, `${planet} ${seed} a cold world's chamber does not glow`).toBe(0)
        // The pool lights the rock that faces it (#1028), the far wall dimly. The upper vault and rock that
        // cannot see it stay dark, or the chamber reads as one orange flood (#724).
        const mp = c.magmaPool
        let lit = 0, far = 0, farCorners = 0
        for (let i = 0; i < vol.rock.glow.length; i++) {
          if (vol.rock.glow[i] === 0 || vol.rock.skin[i] >= 0.5) continue
          const lx = vol.rock.positions[i * 3], ly = vol.rock.positions[i * 3 + 1], lz = vol.rock.positions[i * 3 + 2]
          const ls = { s: 0, t: 0 }
          toLocal(c, lx + c.centreX, lz + c.centreZ, ls)
          if (ly - floorAt(c, Math.max(0, Math.min(c.length, ls.s))) < 1.5) continue
          expect(mp, `${planet} ${seed} wall glow without a pool`).toBeDefined()
          const dx = lx + c.centreX - mp!.x, dy = ly - mp!.surface, dz = lz + c.centreZ - mp!.z, d = Math.hypot(dx, dy, dz)
          // Below 0: light that falls on the rock. A wall that glowed by itself would be one flat orange plate.
          expect(vol.rock.glow[i], `${planet} ${seed} a wall that glows by itself`).toBeLessThan(0)
          const arrives = -vol.rock.glow[i]
          lit = Math.max(lit, arrives)
          if (d > mp!.radius * 5) { far += arrives; farCorners++ }
          if (dy > mp!.radius * MAGMA_LIGHT_HEIGHT[1]) expect(d, `${planet} ${seed} light on the upper vault`).toBeLessThan(mp!.radius * MAGMA_LIGHT_REACH[1])
          expect(dx * vol.rock.normals[i * 3] + dy * vol.rock.normals[i * 3 + 1] + dz * vol.rock.normals[i * 3 + 2], `${planet} ${seed} lit rock turned from its pool`).toBeLessThan(0.01)
          if (arrives < MAGMA_LIGHT * 0.01) continue
          for (let q = 0.25; q < 0.8; q += 0.05) {
            const x = lx + c.centreX - dx * q, z = lz + c.centreZ - dz * q, y = ly + (mp!.surface + 1 - ly) * q
            toLocal(c, x, z, ls)
            expect(rockField(c, ls.s, ls.t, y, cavernRoofAt(data, c, x, z), rockSample).value, `${planet} ${seed} lit rock behind rock`).toBeLessThan(1)
          }
        }
        if (mp) {
          expect(lit, `${planet} ${seed} the pool lights its chamber`).toBeGreaterThan(MAGMA_LIGHT * 0.03)
          expect(farCorners, `${planet} ${seed} the far wall is lit`).toBeGreaterThan(0)
          expect(far / farCorners, `${planet} ${seed} and dimly`).toBeLessThan(lit * 0.25)
          // The 4 m ground never stands over both the rock's floor and the lava: a black slit at the pool's edge.
          const floor = new Map<string, number[]>(), { positions: p, indices: ix } = vol.rock
          const X = mp.x - c.centreX, Z = mp.z - c.centreZ, rim = mp.radius + 3
          for (let k = 0; k < ix.length; k += 3) {
            const [a, b, d] = [ix[k] * 3, ix[k + 1] * 3, ix[k + 2] * 3]
            if (Math.max(p[a + 1], p[b + 1], p[d + 1]) > mp.surface + 1 || Math.hypot(p[a] - X, p[a + 2] - Z) > rim + 2) continue
            for (let gx = Math.floor(Math.min(p[a], p[b], p[d])); gx <= Math.max(p[a], p[b], p[d]); gx++) for (let gz = Math.floor(Math.min(p[a + 2], p[b + 2], p[d + 2])); gz <= Math.max(p[a + 2], p[b + 2], p[d + 2]); gz++) {
              const key = `${gx},${gz}`
              if (!floor.has(key)) floor.set(key, [])
              floor.get(key)!.push(a, b, d)
            }
          }
          for (let r = mp.radius - 1; r <= rim; r += 0.2) for (let k = 0; k < 180; k++) {
            const x = X + r * Math.cos(k * Math.PI / 90), z = Z + r * Math.sin(k * Math.PI / 90), near = floor.get(`${Math.floor(x)},${Math.floor(z)}`) ?? []
            let top = r <= mp.radius + 1.5 ? mp.surface : -Infinity
            for (let m = 0; m < near.length; m += 3) {
              const [a, b, d] = [near[m], near[m + 1], near[m + 2]]
              const den = (p[b + 2] - p[d + 2]) * (p[a] - p[d]) + (p[d] - p[b]) * (p[a + 2] - p[d + 2])
              const u = ((p[b + 2] - p[d + 2]) * (x - p[d]) + (p[d] - p[b]) * (z - p[d + 2])) / den, v = ((p[d + 2] - p[a + 2]) * (x - p[d]) + (p[a] - p[d]) * (z - p[d + 2])) / den
              if (u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6) top = Math.max(top, u * p[a + 1] + v * p[b + 1] + (1 - u - v) * p[d + 1])
            }
            expect(ground.heightAt(x + c.centreX, z + c.centreZ), `${planet} ${seed} dark ground at the pool's edge, ${r.toFixed(1)} m out, ${k * 2} degrees`).toBeLessThan(top)
          }
        }

        // Unobstructed vehicle corridor from approach apron through portal into chamber, with solid roof overhead.
        for (let s = -c.apron; s <= c.length - 2; s += 4) {
          for (const t of [-2.5, 0, 2.5]) {
            toWorld(c, s, centreline(c, Math.max(0, s)) + t, w)
            const floor = ground.heightAt(w.x, w.z)
            expect(Number.isFinite(floor)).toBe(true)
            expect(
              segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - c.centreX, floor + 0.35, floor + 3.8, w.z - c.centreZ),
              `${planet} ${seed} clear drive lane s=${s} t=${t}`,
            ).toBe(false)
          }
        }
        toWorld(c, c.length, c.bend, w)
        const chamberFloor = ground.heightAt(w.x, w.z)
        expect(
          segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - c.centreX, chamberFloor + 4, chamberFloor + 80, w.z - c.centreZ),
          `${planet} ${seed} solid volcanic chamber roof`,
        ).toBe(true)

        // A few mineral finds, never a scatter (#724).
        const finds = planCaveFinds(data, c, vol)
        expect(finds.length, `${planet} ${seed} chamber finds`).toBeGreaterThanOrEqual(1)
        expect(finds.length).toBeLessThanOrEqual(FINDS_PER_CAVE.maxChamber)

        // Non-violence check on active volcanic recessed magma pool: shallow basin + wide dry basalt shelf.
        if (c.magmaPool) {
          checkedMagmaPool = true
          const mp = c.magmaPool
          const basinCenterY = ground.heightAt(mp.x, mp.z)
          expect(basinCenterY, 'magma pool sits in recessed dish below surface').toBeLessThan(mp.surface)
          expect(mp.surface - basinCenterY, 'non-trap shallow magma depth <= 1.2 m').toBeLessThanOrEqual(1.2)
          expect(cavernMagmaPoolSurfaceAt([c], mp.x, mp.z, -Infinity)).toBe(mp.surface)

          // Front chamber entry shelf stays completely dry solid basalt for full vehicle turnaround.
          toWorld(c, c.length - 2, c.bend, w)
          expect(cavernMagmaPoolSurfaceAt([c], w.x, w.z, -Infinity), 'front chamber basalt shelf is dry').toBe(-Infinity)
          expect(Math.abs(ground.heightAt(w.x, w.z) - floorAt(c, c.length - 2))).toBeLessThan(0.15)
        }
      }
    }

    expect(checkedMagmaPool, 'Volcanic world places an interior recessed magma pool with drivable shelf').toBe(true)
  }, 120000)
})
