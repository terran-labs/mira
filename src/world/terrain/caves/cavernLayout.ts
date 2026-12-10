/**
 * Where a world's prototype cavern goes, and the portal it cuts into the ground (issue #288).
 *
 * Layer 1 of the cave foundation, the part that touches the height grid. The pass picks one
 * hillside per world, keeps a copy of the ground under it, and carves the cavern's floor into
 * `data.heights`: a level-floored pit the shape of the tunnel and chamber, open to the slope at
 * the mouth. The drawn roof, walls and the hill's skin over the pit come from the rock field
 * (cavernVolume.ts), built from the copy.
 *
 * The floor stays in the height grid on purpose. `heightAt`, the Rapier heightfield, the chase
 * camera, bots and the nets for broken states (AGENTS.md, nothing but physics moves a player)
 * all read the grid, so inside the cavern the ground they know is the floor a vehicle is on.
 *
 * Behind `terrain.caves` (shared/previewParams.ts): off, this pass leaves `data.caverns` empty
 * and touches nothing.
 *
 * Pure TypeScript with zero Three.js, DOM or Rapier imports, deterministic (see ../noise.ts).
 */
import { type TerrainData, type TerrainPass, rimRadius } from '../generate'
import { smoothstep, subSeed } from '../noise'
import { distanceToPolyline } from '../raster'
import { HeightSampler } from '../sampler'
import { wrapDelta } from '../../../../shared/wrap'
import {
  CAVERN_REACH, FLOOR_MARGIN, PIT_EDGE, type CavernPlacement,
  centreline, floorAt, groundBefore, planDistance, toLocal, toWorld,
} from './cavernShape'

/**
 * Biomes that get the prototype: bare rock and sand, where a roof without grass on it reads as
 * the hill it is. Volcanic, Desert, Obsidian, Badlands, Ares IV (indices into shared/recipes.ts
 * BIOME_NAMES). Grassed worlds wait for ground cover that can grow on a cavern's roof.
 */
export const CAVERN_LOOKS: readonly number[] = [0, 1, 5, 6, 9]

/** Sizes of the prototype, in metres. */
const SHAPE = {
  length: 58, tunnelHalf: 6.5, tunnelHeight: 6.2,
  chamberLong: 19, chamberWide: 16, chamberHeight: 12, apron: 12, bend: 9,
} as const

/** The ground is sunk by up to this much in a ring round the pit, so the hill's skin stands clear of it. */
const RING_DEPTH = 1.2
const CHAMBER_RING_COS = new Float64Array(9)
const CHAMBER_RING_SIN = new Float64Array(9)
for (let k = 0; k < 8; k++) {
  const a = (k * Math.PI) / 4
  CHAMBER_RING_COS[k] = Math.cos(a) * 0.9
  CHAMBER_RING_SIN[k] = Math.sin(a) * 0.9
}
CHAMBER_RING_COS[8] = 0
CHAMBER_RING_SIN[8] = 0
const EMPTY_F32 = new Float32Array(0)

/** True where (x, z) is within `margin` metres of a cavern's cavity in plan. Scenery keeps out. */
const nearCavernLocal = { s: 0, t: 0 }

export function nearCavern(data: TerrainData, x: number, z: number, margin: number, belowRoofAt?: number): boolean {
  const caverns = data.caverns
  if (!caverns || caverns.length === 0) return false
  for (const c of caverns) {
    const dx = wrapDelta(x, c.centreX, data.size), dz = wrapDelta(z, c.centreZ, data.size)
    if (dx * dx + dz * dz > (c.clearRadius + margin) * (c.clearRadius + margin)) continue
    const cx = c.centreX - dx, cz = c.centreZ - dz
    toLocal(c, cx, cz, nearCavernLocal)
    if (planDistance(c, nearCavernLocal.s, nearCavernLocal.t) >= margin) continue
    // From the portal inward, the hillside roofs the tunnel. A vehicle on top is in daylight.
    if (belowRoofAt === undefined || (nearCavernLocal.s >= c.portal && belowRoofAt < groundBefore(c, data.cell, data.size / 2, cx, cz))) return true
  }
  return false
}

/**
 * True where (x, z) is by a cave whose rock is joined to the ground it stands in (a cavern, or a
 * spring cave welded into its slope with `terrain.caves` on). The drawn ground there must be
 * the ground the join was built on, so the terrain mesh keeps its plain cells (cliffSubdivision.ts).
 */
export function nearWeldedRock(data: TerrainData, x: number, z: number): boolean {
  // Bare terrain data (a tool or a test with heights alone) has no settings, and no caves.
  if (!data.settings?.caves) return false
  if (nearCavern(data, x, z, CAVERN_REACH + data.cell)) return true
  for (const c of data.caves ?? []) {
    const dx = wrapDelta(x, c.x, data.size), dz = wrapDelta(z, c.z, data.size)
    const r = c.clearRadius + 10
    if (dx * dx + dz * dz < r * r) return true
  }
  return false
}

/**
 * How much rock stands over the cavern's floor at local (s, t), or -1 where the site fails.
 * Reads the uncarved ground.
 */
function cover(s: HeightSampler, c: CavernPlacement, ls: number, lt: number, w: { x: number; z: number }): number {
  toWorld(c, ls, lt, w)
  return s.heightAt(w.x, w.z) - floorAt(c, ls)
}

function clearOfEverything(data: TerrainData, x: number, z: number): boolean {
  const size = data.size
  const far = (ox: number, oz: number, r: number) => {
    const dx = wrapDelta(x, ox, size), dz = wrapDelta(z, oz, size)
    return dx * dx + dz * dz >= r * r
  }
  const n = data.resolution, half = size / 2
  const ix = Math.min(n - 1, Math.max(0, Math.round((x + half) / data.cell)))
  const iz = Math.min(n - 1, Math.max(0, Math.round((z + half) / data.cell)))
  if (data.roadDist[iz * n + ix] < 34) return false
  const v = data.layout.volcano
  if (!far(v.x, v.z, rimRadius(v) * 2.2 + 70)) return false
  const lake = data.lava.lake
  if (lake && !far(lake.x, lake.z, lake.radius + 45)) return false
  for (const p of data.lava.pools) if (!far(p.x, p.z, p.radius + 34)) return false
  for (const r of data.lava.rivers) {
    const b = r.bounds
    if (x < b.minX - 40 || x > b.maxX + 40 || z < b.minZ - 40 || z > b.maxZ + 40) continue
    if (distanceToPolyline(r.points, false, x, z) - r.width * 0.5 < 34) return false
  }
  for (const pad of data.layout.spawns) if (!far(pad.x, pad.z, 120)) return false
  if (data.monument && !far(data.monument.x, data.monument.z, data.monument.radius + 60)) return false
  for (const a of data.architectures ?? []) if (!far(a.x, a.z, a.radius * a.scale + 60)) return false
  for (const a of data.arches ?? []) if (!far(a.x, a.z, a.halfSpan + 60)) return false
  for (const cave of data.caves ?? []) if (!far(cave.x, cave.z, cave.clearRadius + 50)) return false
  return true
}

/** The best hillside for a cavern on this world, or null where none qualifies. */
export function findCavernSite(data: TerrainData): CavernPlacement | null {
  const s = new HeightSampler(data)
  const half = data.size / 2
  const seed = subSeed(data.seed, 288)
  const pad = data.layout.spawns[0]
  const edge = SHAPE.length + SHAPE.chamberLong + CAVERN_REACH + 40
  const w = { x: 0, z: 0 }
  let best: CavernPlacement | null = null
  let bestScore = Infinity
  const STEP = 20

  const bend = ((seed >>> 3) & 1 ? 1 : -1) * SHAPE.bend
  const maxG = data.layout.summitHeight * 0.6
  const tunnelOff = SHAPE.tunnelHalf + 3
  const chamberLongPad = SHAPE.chamberLong + 4
  const chamberWidePad = SHAPE.chamberWide + 4
  const cand: CavernPlacement = {
    x: 0, z: 0, y: 0, dirX: 0, dirZ: 0, ...SHAPE,
    bend, portal: 0, centreX: 0, centreZ: 0, clearRadius: 0, seed,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 },
  }

  for (let z = -half + edge; z <= half - edge; z += STEP) {
    for (let x = -half + edge; x <= half - edge; x += STEP) {
      const g = s.heightAt(x, z)
      if (g < 12 || g > maxG) continue
      const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
      const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
      const slopeSq = gx * gx + gz * gz
      if (slopeSq < 0.25 || slopeSq > 2.89) continue
      const slope = Math.sqrt(slopeSq)
      cand.x = x; cand.z = z; cand.y = g - 0.4; cand.dirX = gx / slope; cand.dirZ = gz / slope

      // Open, falling ground in front of the mouth, and a mouth that is not on a knife edge.
      if (cover(s, cand, -12, 0, w) > -2) continue
      const c26 = cover(s, cand, -26, 0, w)
      if (c26 > -4 || c26 < -34) continue
      if (Math.abs(cover(s, cand, 0, 10, w)) > 6.5 || Math.abs(cover(s, cand, 0, -10, w)) > 6.5) continue

      // Rock over the tunnel from a few metres in, and over the whole chamber.
      let ok = true
      for (let ls = 10; ls <= cand.length && ok; ls += 6) {
        const mid = centreline(cand, ls)
        const need = ls < 20 ? 3.5 : cand.tunnelHeight + 3.5
        const h0 = cover(s, cand, ls, mid - tunnelOff, w)
        if (h0 < need || h0 > 95) { ok = false; break }
        const h1 = cover(s, cand, ls, mid, w)
        if (h1 < need || h1 > 95) { ok = false; break }
        const h2 = cover(s, cand, ls, mid + tunnelOff, w)
        if (h2 < need || h2 > 95) { ok = false; break }
      }
      for (let k = 0; k < 9 && ok; k++) {
        const cs = cand.length + CHAMBER_RING_COS[k] * chamberLongPad
        const ct = cand.bend + CHAMBER_RING_SIN[k] * chamberWidePad
        const h = cover(s, cand, cs, ct, w)
        if (h < cand.chamberHeight + 4 || h > 95) ok = false
      }
      if (!ok) continue

      // Clear of roads, liquid, the pad, the summit and every built thing, across the footprint.
      for (let ls = -30; ls <= cand.length + cand.chamberLong + 24 && ok; ls += 12) {
        const mid = centreline(cand, ls)
        for (let li = -1; li <= 1; li++) {
          toWorld(cand, ls, li * 40 + mid, w)
          if (s.heightAt(w.x, w.z) < 4 || !clearOfEverything(data, w.x, w.z)) { ok = false; break }
        }
      }
      if (!ok) continue

      // Near the arrival pad, with the mouth turned toward it, on a slope near 42 degrees.
      let score = 60 * Math.abs(slope - 0.9)
      if (pad) {
        const dx = wrapDelta(pad.x, x, data.size), dz = wrapDelta(pad.z, z, data.size)
        const dist = Math.sqrt(dx * dx + dz * dz)
        score += dist - 150 * ((dx * cand.dirX + dz * cand.dirZ) / (dist || 1))
      }
      if (score < bestScore) {
        bestScore = score
        best = { ...cand, ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: EMPTY_F32, volcanic: EMPTY_F32 } }
      }
    }
  }
  if (!best) return null

  // Where the hill first covers the crown: the portal.
  const c = best
  c.portal = 4
  for (let ls = 0; ls <= 30; ls += 0.5) {
    if (cover(s, c, ls, centreline(c, ls), w) >= c.tunnelHeight + 1.5) { c.portal = ls; break }
  }
  const mid = (c.length + c.chamberLong - c.apron) / 2
  toWorld(c, mid, c.bend * 0.5, w)
  c.centreX = w.x
  c.centreZ = w.z
  c.clearRadius = (c.length + c.chamberLong + c.apron) / 2 + Math.abs(c.bend) + c.chamberWide
  return c
}

/** Keep the ground under the cavern, then cut the cavern's floor and the ring round it. */
export function carveCavern(data: TerrainData, c: CavernPlacement): void {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  const reach = c.clearRadius + CAVERN_REACH + 3 * cell
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell))
  const ix1 = Math.min(n - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell))
  const iz1 = Math.min(n - 1, Math.ceil((c.centreZ + reach + half) / cell))
  const nx = ix1 - ix0 + 1, nz = iz1 - iz0 + 1
  const heights = new Float32Array(nx * nz), volcanic = new Float32Array(nx * nz)
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      heights[(iz - iz0) * nx + (ix - ix0)] = data.heights[iz * n + ix]
      volcanic[(iz - iz0) * nx + (ix - ix0)] = data.volcanic[iz * n + ix]
    }
  }
  c.ground = { ix0, iz0, nx, nz, heights, volcanic }

  const local = { s: 0, t: 0 }
  // Keep the original banks close to the pilot bore. A wide excavated ring leaves
  // a suspended strip of restored hillside when viewed from the fall.
  const floorMargin = c.outletPilot ? 1 : FLOOR_MARGIN
  const pitEdge = c.outletPilot ? 6 : PIT_EDGE
  for (let iz = iz0; iz <= iz1; iz++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      toLocal(c, -half + ix * cell, -half + iz * cell, local)
      const d = planDistance(c, local.s, local.t)
      if (d >= CAVERN_REACH) continue
      const i = iz * n + ix
      const before = data.heights[i]
      // The floor inside, the pit's side out to PIT_EDGE, then a shallow ring that fades out.
      // No ring where the hill is no higher than the floor: nothing is roofed over there.
      const floor = floorAt(c, local.s)
      const ring = c.outletPilot ? before
        : before - RING_DEPTH * smoothstep(CAVERN_REACH, PIT_EDGE, d) * smoothstep(0.15, 1.5, before - floor)
      // Under the lip, let the fine cavern skin own the walls. Otherwise the
      // coarse terrain triangles can rise through it as pointed snow wedges.
      const wallClearance = c.outletPilot
        ? smoothstep(-4, -1, local.s) * (1 - smoothstep(c.length + c.chamberLong - 4, c.length + c.chamberLong + 2, local.s)) : 0
      const target = floor + (ring - floor) * smoothstep(floorMargin + 2.8 * wallClearance, pitEdge + 1.5 * wallClearance, d)
      // Only ever downward: the cut never raises ground, so nothing is buried by it.
      if (target < before) data.heights[i] = target
      if (c.outletPilot) {
        // Follow the surveyed dry bank on the right into the bore. The outer
        // shoulder eases onto the existing cliff while the fall retains its bed.
        const approach = smoothstep(-6, -2.5, local.s) * (1 - smoothstep(3, 8, local.s))
        const bank = smoothstep(3.8, 5.2, local.t) * (1 - smoothstep(8.5, 11, local.t))
        const shoulder = floor + 0.25 + 0.08 * (local.t - 5) - 0.08 * Math.max(0, 1 - local.s)
        const delta = shoulder - data.heights[i]
        data.heights[i] += Math.min(delta, 2.25) * bank * approach
      }
      // Dark, damp rock underfoot once inside the portal.
      const dark = 0.9 * smoothstep(4, -1, d) * smoothstep(c.portal - 4, c.portal + 6, local.s)
      if (dark > data.volcanic[i]) data.volcanic[i] = dark
    }
  }
}

export const cavernPass: TerrainPass = {
  name: 'caverns',
  run(data: TerrainData): void {
    if (data.caverns?.some(c => c.outletPilot)) return
    data.caverns = []
    if (!data.settings.caves || !CAVERN_LOOKS.includes(data.settings.look)) return
    const site = findCavernSite(data)
    if (!site) return
    carveCavern(data, site)
    data.caverns = [site]
  },
}
