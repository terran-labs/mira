/**
 * Layer 2 of the cave foundation (issue #288): a cavern's rock, meshed from its field.
 *
 * `buildCavernVolume` turns a placement (cavernLayout.ts) into the arrays a renderer and a
 * physics world need, with no three.js or Rapier in sight, so it runs in a test or a worker:
 *
 *  - `ground`: the hill's own surface over the carved pit. Most of it is the terrain's grid,
 *    cell for cell, at the heights and normals the ground had before the carve, so it is drawn
 *    with the terrain's own material and looks exactly as the hill did. Where the tunnel breaks
 *    out of the slope the grid gives way to the meshed field's skin. At its outer edge the
 *    surface dives under the terrain, which the carve sank a little there (cavernLayout.ts), so
 *    the two cross cleanly with the same normals and colour on both sides: no crease.
 *  - `rock`: the tunnel, chamber, pillar, lip and portal collar, one welded skin with normals
 *    taken from the field, so nothing is faceted (docs/ART-STYLE.md, section 3).
 *  - `collider`: both of the above as one triangle list. The floor is not in it: the floor is
 *    the height grid, which every other system already stands on.
 *
 * Positions are metres from (centreX, 0, centreZ) of the placement, so one translation moves
 * the mesh and its collider to whichever image of the tile is nearest the player.
 */
import type { TerrainData } from '../generate'
import { ROAD_DIST_CAP } from '../generate'
import { AO_LEAST, CAVITY_FULL_SLOPE, cavityRadiiFor } from '../cavity'
import { smoothstep } from '../noise'
import type { SliceStep } from '../../../core/sliced'
import {
  CAVERN_REACH, FLOOR_LIFT, VOLUME_HEADROOM, type CavernPlacement, type RockSample,
  centreline, floorAt, hasChamber, hasLiftedRockFloor, isVolcanoChamber, magmaBasinDrop, springBed, openGroundSink, planDistance, rockField, rockFieldColumn, samplePatch, toLocal, toWorld, tunnelEndS,
} from './cavernShape'
import { noise3 } from './field'
import { wrapDelta } from '../../../../shared/wrap'
import { createSurfaceNetsStepper, fieldGradient, sampleField, type NetMesh, type SurfaceNetsStepper } from './surfaceNets'
import { borderStrip, realHoleOwnSurface, realHoleSkinFor } from './realHoles'

export interface CavernGroundMesh {
  positions: Float32Array
  normals: Float32Array
  volcanic: Float32Array
  road: Float32Array
  /** Pre-carve baked terrain cavity AO (#428, AO_LEAST..1) so cavern-ground matches surrounding clipmap cliffs (#662). */
  ao: Float32Array
  indices: Uint32Array
}

export interface CavernRockMesh {
  positions: Float32Array
  normals: Float32Array
  volcanic: Float32Array
  /** 1 where this rock is the hill's skin and takes the ground's colour, 0 deep inside. */
  skin: Float32Array
  /** Light let in: 1 in the open, falling with depth past the portal. */
  occlusion: Float32Array
  /** Pre-carve baked terrain cavity AO (#428, AO_LEAST..1) for seamless exterior collar join (#662). */
  ao: Float32Array
  /**
   * Sunlight bounced in through the mouth (#602), 0 to 1: 0 in front of the portal and on the hill's
   * skin (the open ground, which the sun reaches directly), full from a couple of metres past the
   * portal inward, where the bounce off the sunlit ground in front of the mouth lands. rockMaterial.ts
   * turns it into sunlight bounced in through the mouth, so the deep floor stays readable when the sun cannot reach it.
   */
  fill: Float32Array
  /**
   * Where the rock's sky light is the mouth's (#644), 0 to 1: from 8 m in front of the portal,
   * on the mouth's own rock only. 0 on the hill's skin (the open ground) everywhere.
   */
  mouth: Float32Array
  /** Interior volcanic magma-fissure and ember-wall bounce glow (#705 Phase 3; 0 on cold caverns). */
  glow: Float32Array
  indices: Uint32Array
}

/**
 * Turn the cut back into solid rock (#1364). Surface Nets samples a different
 * lattice at each LOD, so its last row cannot double as the terrain's cut.
 * Both triangles of the return share the actual cut indices and a single
 * recessed row. Never put this overlap in the driving or collision mesh.
 */
function closeMouth(ground: CavernGroundMesh, rim: Uint32Array, row: ReadonlyMap<number, number>): void {
  const { positions: p, normals: n, indices } = ground
  let j = indices.length - rim.length * 3
  for (let e = 0; e < rim.length; e += 2) {
    const a = rim[e], b = rim[e + 1], u = row.get(a)!, v = row.get(b)!
    indices[j++] = b; indices[j++] = a; indices[j++] = u
    indices[j++] = b; indices[j++] = u; indices[j++] = v
    // Sum both incident tangents before turning the normal into the opening.
    for (let k = 0; k < 3; k++) {
      const d = p[b * 3 + k] - p[a * 3 + k]
      n[u * 3 + k] += d
      n[v * 3 + k] += d
    }
  }
  for (const [a, b] of row) {
    const i = a * 3, k = b * 3
    const tx = n[k], ty = n[k + 1], tz = n[k + 2]
    const x = ty * n[i + 2] - tz * n[i + 1]
    const y = tz * n[i] - tx * n[i + 2]
    const z = tx * n[i + 1] - ty * n[i]
    const len = Math.hypot(x, y, z)
    if (len > 1e-6) {
      n[k] = x / len; n[k + 1] = y / len; n[k + 2] = z / len
    } else n.set(n.subarray(i, i + 3), k)
    // The lip turns away from the tunnel and ends behind the coarser
    // two metre shell. Keep the same profile when its LOD changes.
    for (let d = 0; d < 3; d++) p[k + d] = p[i + d] - 1.65 * n[i + d] - 0.65 * n[k + d]
    ground.ao[b] = ground.ao[a]
    ground.volcanic[b] = ground.volcanic[a]
  }
}

export interface CavernVolume {
  ground: CavernGroundMesh
  rock: CavernRockMesh
  collider: { vertices: Float32Array; indices: Uint32Array }
  /** Milliseconds spent sampling the field and meshing it, for the report. */
  ms: number
}

/** The skin starts to dive under the terrain at this plan distance from the cavity. */
const SKIN_DIVE = 17
/** How far the meshed volume reaches past the cavity in plan. */
const VOLUME_MARGIN = 9
/** The tunnel and its collar break the hill's surface only within this plan distance of the outline. */
const BREACH_REACH = 7
/** Meshed skin under a grid cell of the same surface sits this far below it, out of its way. */
const UNDERLAP = 0.08
/**
 * How strongly a magma pool lights the rock of its chamber (#1028). The shader lays it on the rock's own
 * colour and relief (magmaLight.ts). At 0 the mesh and the shader are the ones without it.
 */
export const MAGMA_LIGHT = 0.6
/**
 * The pool's own light fades from the first to the second number of pool radii from its middle. The nearest wall
 * of a chamber stands about 2.5 of them away, the far wall 8.
 */
export const MAGMA_LIGHT_REACH = [3, 6.5] as const
/**
 * Past that a weaker light goes on to all rock that sees the pool, so the far wall is dim and warm. It fades from
 * the first to the second number of pool radii above the lava: the upper vault stays dark (#724).
 */
export const MAGMA_LIGHT_HEIGHT = [1.2, 3.5] as const
/** The pool looks round itself in this many directions, and in this many steps from just below level to straight up. */
const POOL_TURNS = 96, POOL_RISES = 28, POOL_LOWEST = -0.26
/** Metres the pool looks out to. A chamber's far wall stands about 40 m away. */
const POOL_SIGHT = 80

/**
 * Exact local `#428` cavity AO (`cavity.ts`) over a cavern's uncarved hill patch using a 2D prefix
 * sum on a padded pre-carve height window (`g.heights` inside the patch, toroidally wrapped
 * `data.heights` outside). Runs in < 0.1 ms per cavern with zero extra textures or pipelines (#662).
 */
function bakePatchCavityAo(data: TerrainData, g: CavernPlacement['ground']): Float32Array {
  const gNx = g.nx, gNz = g.nz
  const ao = new Float32Array(gNx * gNz)
  const row = data.resolution, n = row - 1
  const maxR = (n - 1) >> 1
  const radii = cavityRadiiFor(data.cell)
  const pad = Math.min(radii[radii.length - 1][0], maxR)
  if (pad < 1 || gNx <= 0 || gNz <= 0) return ao.fill(1)
  const w = gNx + pad * 2, h = gNz + pad * 2
  const stride = w + 1
  const sum = new Float64Array((h + 1) * stride)
  for (let pz = 0; pz < h; pz++) {
    const lz = pz - pad
    const inZ = lz >= 0 && lz < gNz
    const gz = (((g.iz0 + lz) % n) + n) % n
    const dataRow = gz * row
    const gRow = lz * gNx
    const sumRow = (pz + 1) * stride
    const prevRow = pz * stride
    let run = 0
    for (let px = 0; px < w; px++) {
      const lx = px - pad
      let v: number
      if (inZ && lx >= 0 && lx < gNx) {
        v = g.heights[gRow + lx]
      } else {
        const gx = (((g.ix0 + lx) % n) + n) % n
        v = data.heights[dataRow + gx]
      }
      run += Number.isFinite(v) ? v : 0
      sum[sumRow + px + 1] = sum[prevRow + px + 1] + run
    }
  }
  const occluded = new Float32Array(gNx * gNz)
  for (const [r, share] of radii) {
    const radius = Math.min(r, pad)
    if (radius < 1) continue
    const span = 2 * radius + 1
    const invArea = 1 / (span * span)
    const perSlope = 1 / (radius * data.cell)
    const invFull = 1 / CAVITY_FULL_SLOPE
    for (let iz = 0; iz < gNz; iz++) {
      const pz = iz + pad
      const r1 = (pz - radius) * stride
      const r2 = (pz + radius + 1) * stride
      const gRow = iz * gNx
      for (let ix = 0; ix < gNx; ix++) {
        const px = ix + pad
        const c1 = px - radius
        const c2 = px + radius + 1
        const mean = (sum[r2 + c2] - sum[r1 + c2] - sum[r2 + c1] + sum[r1 + c1]) * invArea
        const idx = gRow + ix
        const hv = g.heights[idx]
        const slope = (mean - (Number.isFinite(hv) ? hv : 0)) * perSlope
        const t = slope * invFull
        occluded[idx] += share * (t <= 0 ? 0 : t >= 1 ? 1 : t)
      }
    }
  }
  for (let i = 0; i < occluded.length; i++) {
    const o = occluded[i] > 1 ? 1 : occluded[i]
    ao[i] = 1 - (1 - AO_LEAST) * o * o * (3 - 2 * o)
  }
  return ao
}

/** The meshed volume's box in the cavern's frame, and the grid cells of the hill's surface it draws. */
export interface CavernGroundPlan {
  endS: number
  s0: number
  s1: number
  t0: number
  t1: number
  maxCavityH: number
  y0: number
  yTop: number
  /** Plan distance, cavern-local s and t at each vertex of the patch (`c.ground`). */
  pv: Float32Array
  ps: Float32Array
  pt: Float32Array
  cellsX: number
  cellsZ: number
  /** 1 where a grid cell of the hill's surface is drawn by the cavern's ground mesh. */
  covered: Uint8Array
  /** Plan distance past which no cell is drawn. */
  limit: number
}

/**
 * Where the cavern's meshed volume sits and which cells of the patch its ground mesh draws as a
 * copy of the uncarved hill. Split out of buildCavernVolume (#762) so the terrain inset registry
 * (../terrainInsets.ts) can say which terrain cells a cavern covers without meshing its rock.
 * Independent of the voxel size, so both levels of detail draw the same cells.
 */
export function cavernGroundPlan(data: TerrainData, c: CavernPlacement): CavernGroundPlan {
  const cell = data.cell, half = data.size / 2
  const g = c.ground
  const local = { s: 0, t: 0 }
  const endS = tunnelEndS(c)
  let s0 = -c.apron - VOLUME_MARGIN
  // A chamberless mouth's rounded end reaches tunnelHalf past its length: a 60 m shelter's 30 m,
  // which the margin alone cut open (#762). Narrow tunnels (half under 7 m) are unchanged.
  let s1 = c.through ? endS + VOLUME_MARGIN : c.length + c.chamberLong + VOLUME_MARGIN + Math.max(0, c.tunnelHalf + 2 - VOLUME_MARGIN)
  const reachT = Math.max(hasChamber(c) ? c.chamberWide : 0, c.tunnelHalf * 1.25) + VOLUME_MARGIN
  const tailT = centreline(c, endS)
  let t0 = Math.min(0, c.bend, tailT) - reachT, t1 = Math.max(0, c.bend, tailT) + reachT
  let maxCavityH = Math.max(c.tunnelHeight, hasChamber(c) ? c.chamberHeight : 0)
  const expandBranch = (b: { startS: number; startT: number; dirS: number; dirT: number; length: number; halfWidth: number; height: number; pocketRadius: number; pocketHeight: number }) => {
    const eS = b.startS + b.dirS * b.length
    const eT = b.startT + b.dirT * b.length
    const padS = b.pocketRadius + VOLUME_MARGIN
    const padT = b.pocketRadius + VOLUME_MARGIN
    if (b.startS - b.halfWidth - VOLUME_MARGIN < s0) s0 = b.startS - b.halfWidth - VOLUME_MARGIN
    if (eS - padS < s0) s0 = eS - padS
    if (b.startS + b.halfWidth + VOLUME_MARGIN > s1) s1 = b.startS + b.halfWidth + VOLUME_MARGIN
    if (eS + padS > s1) s1 = eS + padS
    if (b.startT - b.halfWidth - VOLUME_MARGIN < t0) t0 = b.startT - b.halfWidth - VOLUME_MARGIN
    if (eT - padT < t0) t0 = eT - padT
    if (b.startT + b.halfWidth + VOLUME_MARGIN > t1) t1 = b.startT + b.halfWidth + VOLUME_MARGIN
    if (eT + padT > t1) t1 = eT + padT
    if (b.height > maxCavityH) maxCavityH = b.height
    if (b.pocketHeight > maxCavityH) maxCavityH = b.pocketHeight
  }
  for (const b of c.branches ?? []) expandBranch(b)
  for (const b of c.subBranches ?? []) expandBranch(b)
  for (const loop of c.loops ?? []) {
    const pad = loop.halfWidth + VOLUME_MARGIN
    for (const p of loop.points) {
      if (p.s - pad < s0) s0 = p.s - pad
      if (p.s + pad > s1) s1 = p.s + pad
      if (p.t - pad < t0) t0 = p.t - pad
      if (p.t + pad > t1) t1 = p.t + pad
    }
    if (loop.height > maxCavityH) maxCavityH = loop.height
  }
  for (const ch of c.chambers ?? []) {
    const padS = ch.radiusLong + VOLUME_MARGIN
    const padT = ch.radiusWide + VOLUME_MARGIN
    if (ch.s - padS < s0) s0 = ch.s - padS
    if (ch.s + padS > s1) s1 = ch.s + padS
    if (ch.t - padT < t0) t0 = ch.t - padT
    if (ch.t + padT > t1) t1 = ch.t + padT
    if (ch.height > maxCavityH) maxCavityH = ch.height
  }
  for (const sk of c.skylights ?? []) {
    const pad = sk.radius * 1.5 + VOLUME_MARGIN
    if (sk.s - pad < s0) s0 = sk.s - pad
    if (sk.s + pad > s1) s1 = sk.s + pad
    if (sk.t - pad < t0) t0 = sk.t - pad
    if (sk.t + pad > t1) t1 = sk.t + pad
  }
  const minFloorY = c.through && c.exitY !== undefined ? Math.min(c.y, c.exitY) : floorAt(c, c.length)
  const maxFloorY = c.through && c.exitY !== undefined ? Math.max(c.y, c.exitY) : c.y
  const y0 = minFloorY - 2.5
  // Extra vertical headroom on through-tunnels ensures steep mountain cliff cells straddling
  // either valley portal mouth sit cleanly inside the meshed volume (no hanging grid triangles).
  const headroom = c.through ? VOLUME_HEADROOM + 10 : VOLUME_HEADROOM
  const baseYTop = maxFloorY + maxCavityH + headroom
  // --- Grid cells of the hill's surface: which exist, and which the meshed skin replaces -----
  const gNx = g.nx, gNz = g.nz
  const patchCount = gNx * gNz
  const pv = new Float32Array(patchCount) // plan distance at each patch vertex
  const ps = new Float32Array(patchCount) // cavern-local s at each patch vertex
  const pt = new Float32Array(patchCount) // cavern-local t at each patch vertex
  for (let iz = 0; iz < gNz; iz++) {
    const wz = -half + (g.iz0 + iz) * cell
    const rowOff = iz * gNx
    for (let ix = 0; ix < gNx; ix++) {
      const idx = rowOff + ix
      toLocal(c, -half + (g.ix0 + ix) * cell, wz, local)
      ps[idx] = local.s; pt[idx] = local.t
      pv[idx] = planDistance(c, local.s, local.t)
    }
  }
  const cellsX = gNx - 1, cellsZ = gNz - 1
  // Only cells dipping near the tunnel portal crown need extra cliff-lip headroom; tall deep
  // interior cathedral vaults sit well inside the mountain and must not inflate yTop everywhere.
  const portalBandY = maxFloorY + c.tunnelHeight + 8
  const maxYTop = baseYTop + (c.through ? 44 : 26)
  // Expand the meshed volume box to enclose every hillside patch cell where the carved cavity or
  // portal collar actually breaks the uncarved surface (minPv < 2.5, rising above the floor and
  // dipping within tunnelHeight + 4 of the local floor). Wide mouths (shelters, flared portals)
  // project their semicircular front cap further forward than VOLUME_MARGIN alone; leaving those
  // cells outside the box made `covered` keep them as raw 4 m uncarved hillside triangles poking
  // out in front of the opening (#762).
  const boxPad = 4
  for (let iz = 1; iz < cellsZ - 1; iz++) {
    for (let ix = 1; ix < cellsX - 1; ix++) {
      const a = iz * gNx + ix, b = a + 1, c0 = a + gNx, d0 = c0 + 1
      if (Math.min(pv[a], pv[b], pv[c0], pv[d0]) >= 2.5) continue
      const hi = Math.max(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0])
      const lo = Math.min(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0])
      const minS = Math.min(ps[a], ps[b], ps[c0], ps[d0])
      const maxS = Math.max(ps[a], ps[b], ps[c0], ps[d0])
      const fMin = Math.min(floorAt(c, minS), floorAt(c, maxS))
      const fMax = Math.max(floorAt(c, minS), floorAt(c, maxS))
      if (hi <= fMin + 0.15 || lo >= fMax + c.tunnelHeight + 4 || hi >= maxYTop - 1) continue
      const minT = Math.min(pt[a], pt[b], pt[c0], pt[d0])
      const maxT = Math.max(pt[a], pt[b], pt[c0], pt[d0])
      if (Math.floor(minS - boxPad) < s0) s0 = Math.floor(minS - boxPad)
      if (Math.ceil(maxS + boxPad) > s1) s1 = Math.ceil(maxS + boxPad)
      if (Math.floor(minT - boxPad) < t0) t0 = Math.floor(minT - boxPad)
      if (Math.ceil(maxT + boxPad) > t1) t1 = Math.ceil(maxT + boxPad)
    }
  }
  const sMinIn = s0 + 3, sMaxIn = s1 - 3, tMinIn = t0 + 3, tMaxIn = t1 - 3
  const skylights = c.skylights
  let yTop = baseYTop
  {
    // On sheer mountain/volcano cliffs, a single 4 m cell straddling the portal lip can jump
    // steeply; ensure yTop clears the upper corner of any cell dipping into the mouth. Every cave,
    // not only through-tunnels and volcano chambers: a single-mouth Alpine 7 cavern on a steep
    // approach otherwise kept such a cell as drawn grid, its low corner hanging 2.4 m over the
    // floor of the open mouth, in the lane (#705, clear lane).
    for (let iz = 1; iz < cellsZ - 1; iz++) {
      for (let ix = 1; ix < cellsX - 1; ix++) {
        const a = iz * gNx + ix, b = a + 1, c0 = a + gNx, d0 = c0 + 1
        if (Math.min(pv[a], pv[b], pv[c0], pv[d0]) >= BREACH_REACH) continue
        if (
          ps[a] < sMinIn || ps[a] > sMaxIn || pt[a] < tMinIn || pt[a] > tMaxIn ||
          ps[b] < sMinIn || ps[b] > sMaxIn || pt[b] < tMinIn || pt[b] > tMaxIn ||
          ps[c0] < sMinIn || ps[c0] > sMaxIn || pt[c0] < tMinIn || pt[c0] > tMaxIn ||
          ps[d0] < sMinIn || ps[d0] > sMaxIn || pt[d0] < tMinIn || pt[d0] > tMaxIn
        ) continue
        const lo = Math.min(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0])
        if (lo >= portalBandY) continue
        const hi = Math.max(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0]) + 2
        if (hi <= yTop) continue
        // One that reaches down into the opening itself has to go, however high the cliff: on a sheer face a single
        // cell climbs sixty metres, and left as grid it hung across the doorway (#1236).
        const hangs = Math.min(pv[a], pv[b], pv[c0], pv[d0]) < 0 && lo < floorAt(c, Math.min(ps[a], ps[b], ps[c0], ps[d0])) + c.tunnelHeight + 1
        yTop = hangs || hi < maxYTop ? hi : Math.max(yTop, maxYTop)
      }
    }
  }
  const nonSkyYTopLim = yTop - 1
  if (skylights && skylights.length > 0) {
    const skyMaxY = Math.max(yTop, baseYTop + (c.yetiSanctuary ? 74 : 34))
    for (let si = 0; si < skylights.length; si++) {
      const needY = skylights[si].rimY + (c.yetiSanctuary ? 6 : 4)
      if (needY > yTop) yTop = needY < skyMaxY ? needY : skyMaxY
    }
  }
  /** 1 where a grid cell of the hill's surface is drawn. */
  const covered = new Uint8Array(cellsX * cellsZ)
  const limit = CAVERN_REACH - 2
  const yTopLim = yTop - 1
  for (let iz = 1; iz < cellsZ - 1; iz++) {
    for (let ix = 1; ix < cellsX - 1; ix++) {
      const a = iz * gNx + ix, b = a + 1, c0 = a + gNx, d0 = c0 + 1
      const pva = pv[a], pvb = pv[b], pvc = pv[c0], pvd = pv[d0]
      if (pva > limit || pvb > limit || pvc > limit || pvd > limit) continue
      // Replaced by the meshed skin where the whole cell lies inside the volume, under its top.
      const inside =
        ps[a] >= sMinIn && ps[a] <= sMaxIn && pt[a] >= tMinIn && pt[a] <= tMaxIn &&
        ps[b] >= sMinIn && ps[b] <= sMaxIn && pt[b] >= tMinIn && pt[b] <= tMaxIn &&
        ps[c0] >= sMinIn && ps[c0] <= sMaxIn && pt[c0] >= tMinIn && pt[c0] <= tMaxIn &&
        ps[d0] >= sMinIn && ps[d0] <= sMaxIn && pt[d0] >= tMinIn && pt[d0] <= tMaxIn
      const top = Math.max(g.heights[a], g.heights[b], g.heights[c0], g.heights[d0])
      // Only near the cavity's outline, where the tunnel and its collar can break the surface.
      const near = Math.min(pva, pvb, pvc, pvd) < BREACH_REACH
      if (inside && near && top < nonSkyYTopLim) continue
      // Hand cells surrounding any skylight chimney opening to the meshed skin so the flat hill
      // grid never caps over a skylight vent (#805).
      if (inside && skylights && skylights.length > 0 && top < yTopLim) {
        let nearSky = false
        const cellS = (ps[a] + ps[b] + ps[c0] + ps[d0]) * 0.25
        const cellT = (pt[a] + pt[b] + pt[c0] + pt[d0]) * 0.25
        for (let si = 0; si < skylights.length; si++) {
          const sk = skylights[si]
          const cutR = sk.radius * 1.45 + 5.5
          const ds = cellS - sk.s, dt = cellT - sk.t
          if (ds * ds + dt * dt < cutR * cutR) { nearSky = true; break }
        }
        if (nearSky) continue
      }
      covered[iz * cellsX + ix] = 1
    }
  }
  return { endS, s0, s1, t0, t1, maxCavityH, y0, yTop, pv, ps, pt, cellsX, cellsZ, covered, limit }
}

export interface CavernVolumeStepper {
  /** Advance volume construction up to `budgetMs` ms; returns the completed `CavernVolume` when done, else null. */
  step(budgetMs: number): CavernVolume | null
  /** Finish all remaining stages synchronously and return the completed `CavernVolume`. */
  finish(): CavernVolume
}

/**
 * Incremental builder for `buildCavernVolume`, sharing 100% of the exact same math so sliced
 * non-urgent builds produce bit-identical meshes and Rapier colliders while capping per-frame
 * main-thread work (#408).
 */
export function createCavernVolumeStepper(data: TerrainData, c: CavernPlacement, voxel = 1): CavernVolumeStepper {
  const cell = data.cell, half = data.size / 2
  const g = c.ground
  const world = { x: 0, z: 0 }
  const heightBefore = (x: number, z: number) => samplePatch(g, g.heights, cell, half, x, z, true)

  let totalMs = 0
  let stage: 0 | 1 | 2 | 3 | 4 | 5 = 0
  let result: CavernVolume | null = null

  // Populated in stage 0
  let patchAo!: Float32Array
  let groundNormals!: Float32Array
  let endS = 0, s0 = 0, s1 = 0, t0 = 0, t1 = 0, y0 = 0, yTop = 0, limit = 0
  let pv!: Float32Array, ps!: Float32Array, pt!: Float32Array, covered!: Uint8Array
  let cellsX = 0, cellsZ = 0
  let nx = 0, ny = 0, nz = 0
  let field!: Float32Array
  let kCursor = 0

  // Populated in stage 2
  let netStepper: SurfaceNetsStepper | null = null
  let net!: NetMesh

  // Populated in stage 3
  let count = 0
  let vPos!: Float32Array, vNor!: Float32Array
  let vVol!: Float32Array, vSkin!: Float32Array, vOcc!: Float32Array, vAo!: Float32Array, vFill!: Float32Array, vMouth!: Float32Array, vGlow!: Float32Array
  let under!: Uint8Array, floorVertex!: Uint8Array
  let vCursor = 0

  const gNx = g.nx, gNz = g.nz
  const invCell = 1 / cell, inv2Cell = 0.5 * invCell
  const nxM1 = gNx - 1, nzM1 = gNz - 1
  const maxGx = gNx - 1.0001, maxGz = gNz - 1.0001, gRow3 = gNx * 3
  const patchCount = gNx * gNz
  const real = c.realHole === true
  const liftedFloor = real || hasLiftedRockFloor(c)
  const sample: RockSample = { value: 0, skin: 0 }
  const fastSkipPlan = VOLUME_MARGIN + 3
  const isVolcano = isVolcanoChamber(c)
  const volcanicGlow = c.volcanicGlow ?? (isVolcano ? 0.85 : 0)
  const grad = { x: 0, y: 0, z: 0 }, nb = { x: 0, y: 0, z: 0 }

  const aoBefore = (x: number, z: number) => samplePatch(g, patchAo, cell, half, x, z, false)
  const normalBefore = (x: number, z: number, out: { x: number; y: number; z: number }) => {
    let gx = (x + half) * invCell - g.ix0, gz = (z + half) * invCell - g.iz0
    gx = gx < 0 ? 0 : gx > maxGx ? maxGx : gx
    gz = gz < 0 ? 0 : gz > maxGz ? maxGz : gz
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
    const i = (iz * g.nx + ix) * 3, j = i + gRow3
    const a0 = groundNormals[i] + (groundNormals[i + 3] - groundNormals[i]) * fx
    const b0 = groundNormals[j] + (groundNormals[j + 3] - groundNormals[j]) * fx
    out.x = a0 + (b0 - a0) * fz
    const a1 = groundNormals[i + 1] + (groundNormals[i + 4] - groundNormals[i + 1]) * fx
    const b1 = groundNormals[j + 1] + (groundNormals[j + 4] - groundNormals[j + 1]) * fx
    out.y = a1 + (b1 - a1) * fz
    const a2 = groundNormals[i + 2] + (groundNormals[i + 5] - groundNormals[i + 2]) * fx
    const b2 = groundNormals[j + 2] + (groundNormals[j + 5] - groundNormals[j + 2]) * fx
    out.z = a2 + (b2 - a2) * fz
    return out
  }
  /** How far the meshed skin is sunk at (s, t): only near the box's sides, to dive under what covers it. */
  const boxSink = (s: number, t: number) => {
    const edge = Math.min(s - s0, s1 - s, t - t0, t1 - t)
    return 2.5 * (1 - smoothstep(0, 3, edge))
  }
  /** The hill's surface at (s, t) as the field takes it: sunk at the box's sides and on open ground. */
  // A real-hole cavern (realHoles.ts) keeps the uncarved hill: its rock meets the terrain's
  // own surface, sunk only at the meshed box's sides where nothing is drawn.
  const fieldGround = (s: number, t: number, before: number) => real ? before - boxSink(s, t) : before - Math.max(
    boxSink(s, t), openGroundSink(before - floorAt(c, s)), 2.5 * smoothstep(SKIN_DIVE, CAVERN_REACH - 2, planDistance(c, s, t)))
  const coveredAt = (x: number, z: number): boolean => {
    const ix = Math.floor((x + half) * invCell) - g.ix0, iz = Math.floor((z + half) * invCell) - g.iz0
    return ix >= 0 && iz >= 0 && ix < cellsX && iz < cellsZ && covered[iz * cellsX + ix] === 1
  }

  const pool = c.magmaPool
  /** The driven ground round the magma pool, on the patch: the grid as the carve left it. */
  let poolGround: Float32Array | null = null
  const drivenAt = (x: number, z: number) => {
    if (!poolGround) {
      poolGround = new Float32Array(patchCount)
      const row = data.resolution, n = row - 1
      for (let iz = 0; iz < gNz; iz++) for (let ix = 0; ix < gNx; ix++) {
        poolGround[iz * gNx + ix] = data.heights[(((g.iz0 + iz) % n + n) % n) * row + ((g.ix0 + ix) % n + n) % n]
      }
    }
    return samplePatch(g, poolGround, cell, half, x, z, true)
  }
  const poolLocal = pool ? toLocal(c, pool.x, pool.z, { s: 0, t: 0 }) : null
  /** The magma pool's view of its chamber: the metres to the rock in each direction from a metre over the lava. Only where there is a pool that lights rock. */
  const poolView = pool && volcanicGlow > 0 && (MAGMA_LIGHT as number) > 0 ? new Float32Array(POOL_TURNS * (POOL_RISES + 1)) : null
  let poolRow = 0, poolX = 0, poolY = 0, poolZ = 0
  /** One row of that view, all the way round at one height. */
  const lookFromPool = (view: Float32Array, r: number): void => {
    const rise = POOL_LOWEST + (Math.PI / 2 - POOL_LOWEST) * r / POOL_RISES, up = Math.sin(rise) / voxel, out = Math.cos(rise) / voxel
    for (let a = 0, i = r * POOL_TURNS; a < POOL_TURNS; a++, i++) {
      const turn = 2 * Math.PI * a / POOL_TURNS, dx = out * Math.cos(turn), dz = out * Math.sin(turn)
      // The field is about the metres of air to the nearest rock, so in the open a step may be nearly that long.
      let d = 1, step = 1, before = -1
      view[i] = POOL_SIGHT
      while (d < POOL_SIGHT) {
        const rock = sampleField(field, nx, ny, nx - 1.001, ny - 1.001, nz - 1.001, nx, nx * ny, poolX + dx * d, poolY + up * d, poolZ + dz * d)
        if (rock >= 0) { view[i] = d - step * rock / (rock - before); break }
        before = rock; step = Math.max(0.8, -0.9 * rock); d += step
      }
    }
  }
  /** How much of the magma pool a corner of the rock sees, 0 to 1. Behind a pillar or round a corner it is 0. */
  const poolSeen = (view: Float32Array, gx: number, gy: number, gz: number): number => {
    // From a metre off the rock.
    const dx = (gx - poolX) * voxel - grad.x, dy = (gy - poolY) * voxel - grad.y, dz = (gz - poolZ) * voxel - grad.z
    const flat = Math.sqrt(dx * dx + dz * dz)
    const turn = (Math.atan2(dz, dx) / (2 * Math.PI) + 1) * POOL_TURNS
    const rise = Math.min(POOL_RISES - 1e-3, Math.max(0, (Math.atan2(dy, flat) - POOL_LOWEST) / (Math.PI / 2 - POOL_LOWEST) * POOL_RISES))
    const a = turn | 0, r = rise | 0, u = turn - a, v = rise - r, a0 = a % POOL_TURNS, a1 = (a + 1) % POOL_TURNS, low = r * POOL_TURNS, high = low + POOL_TURNS
    const clear = (view[low + a0] * (1 - u) + view[low + a1] * u) * (1 - v) + (view[high + a0] * (1 - u) + view[high + a1] * u) * v
    return smoothstep(3, 1, Math.sqrt(flat * flat + dy * dy) - clear)
  }
  /**
   * The rock's relief round a corner: the mean of the field 1.8 m to four sides along the wall, in metres.
   * Above 0 in a hollow, where rock stands on both sides; below 0 on a ridge.
   */
  const reliefAt = (gx: number, gy: number, gz: number): number => {
    // Two directions along the wall, square to its normal and to each other.
    const flat = Math.hypot(grad.x, grad.z), level = flat > 0.1
    const ax = level ? -grad.z / flat : 1, az = level ? grad.x / flat : 0
    const bx = grad.y * az, by = grad.z * ax - grad.x * az, bz = -grad.y * ax, q = 1.8 / voxel
    const at = (x: number, y: number, z: number) => sampleField(field, nx, ny, nx - 1.001, ny - 1.001, nz - 1.001, nx, nx * ny, gx + x * q, gy + y * q, gz + z * q)
    return (at(ax, 0, az) + at(-ax, 0, -az) + at(bx, by, bz) + at(-bx, -by, -bz)) / 4
  }

  const step = (budgetMs: number): CavernVolume | null => {
    if (result) return result
    const sliceStart = performance.now()
    const deadline = budgetMs === Infinity ? Infinity : sliceStart + budgetMs
    try {
      if (stage === 0) {
        patchAo = bakePatchCavityAo(data, g)
        groundNormals = new Float32Array(gNx * gNz * 3)
        for (let iz = 0; iz < gNz; iz++) {
          const scaleZ = iz > 0 && iz < nzM1 ? inv2Cell : invCell
          const rowOff = iz * gNx
          const dOff = iz > 0 ? -gNx : 0, uOff = iz < nzM1 ? gNx : 0
          for (let ix = 0; ix < gNx; ix++) {
            const i = rowOff + ix, i3 = i * 3
            const l = g.heights[ix > 0 ? i - 1 : i], r = g.heights[ix < nxM1 ? i + 1 : i]
            const d = g.heights[i + dOff], u = g.heights[i + uOff]
            const dx = (r - l) * (ix > 0 && ix < nxM1 ? inv2Cell : invCell)
            const dz = (u - d) * scaleZ
            const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz)
            groundNormals[i3] = -dx * inv
            groundNormals[i3 + 1] = inv
            groundNormals[i3 + 2] = -dz * inv
          }
        }
        const plan = cavernGroundPlan(data, c)
        endS = plan.endS; s0 = plan.s0; s1 = plan.s1; t0 = plan.t0; t1 = plan.t1
        y0 = plan.y0; yTop = plan.yTop
        pv = plan.pv; ps = plan.ps; pt = plan.pt; cellsX = plan.cellsX; cellsZ = plan.cellsZ
        covered = plan.covered; limit = plan.limit
        nx = Math.ceil((s1 - s0) / voxel) + 1
        ny = Math.ceil((yTop - y0) / voxel) + 1
        nz = Math.ceil((t1 - t0) / voxel) + 1
        field = new Float32Array(nx * ny * nz)
        kCursor = 0
        stage = 1
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 1) {
        const sliceStride = ny * nx
        let kDone = 0
        for (; kCursor < nz; kCursor++) {
          const t = t0 + kCursor * voxel
          const kBase = kCursor * sliceStride
          for (let i = 0; i < nx; i++) {
            const s = s0 + i * voxel
            toWorld(c, s, t, world)
            const before = heightBefore(world.x, world.z)
            const pd = planDistance(c, s, t)
            const ground = real
              ? before - boxSink(s, t)
              : before - Math.max(
                boxSink(s, t), openGroundSink(before - floorAt(c, s)), 2.5 * smoothstep(SKIN_DIVE, CAVERN_REACH - 2, pd))
            // Tight corridor skip: outside cavity + collar reach, the field is strictly the hill skin (ground - y).
            if (pd > fastSkipPlan) {
              for (let j = 0, fi = kBase + i; j < ny; j++, fi += nx) field[fi] = ground - (y0 + j * voxel)
              continue
            }
            rockFieldColumn(c, s, t, y0, voxel, ny, ground, field, kBase + i, nx)
          }
          kDone++
          if (deadline !== Infinity && kDone >= 2 && performance.now() >= deadline) {
            kCursor++
            return null
          }
        }
        netStepper = createSurfaceNetsStepper(field, nx, ny, nz)
        stage = 2
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 2) {
        const remaining = deadline === Infinity ? Infinity : Math.max(0.25, deadline - performance.now())
        const done = netStepper!.step(remaining)
        if (!done) return null
        net = done
        netStepper = null
        count = net.positions.length / 3
        vPos = new Float32Array(count * 3); vNor = new Float32Array(count * 3)
        vVol = new Float32Array(count); vSkin = new Float32Array(count); vOcc = new Float32Array(count)
        vAo = new Float32Array(count); vFill = new Float32Array(count); vMouth = new Float32Array(count); vGlow = new Float32Array(count)
        under = new Uint8Array(count)
        floorVertex = new Uint8Array(count)
        vCursor = 0
        if (poolView) {
          poolX = (poolLocal!.s - s0) / voxel; poolY = (pool!.surface + 1 - y0) / voxel; poolZ = (poolLocal!.t - t0) / voxel
        }
        stage = 3
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 3) {
        // A row at a time, so a slice ends as soon with a pool's light as without.
        while (poolView && poolRow <= POOL_RISES) {
          lookFromPool(poolView, poolRow++)
          if (deadline !== Infinity && performance.now() >= deadline) return null
        }
        let vDone = 0
        for (; vCursor < count; vCursor++) {
          const v = vCursor
          const v3 = v * 3
          const gx = net.positions[v3], gy = net.positions[v3 + 1], gz = net.positions[v3 + 2]
          const s = s0 + gx * voxel, t = t0 + gz * voxel
          let y = y0 + gy * voxel
          toWorld(c, s, t, world)
          const original = heightBefore(world.x, world.z)
          const ground = fieldGround(s, t, original)
          // Deep underground interior vertices (`ground - y > 4.5`) always have `cavity - hill < 0.4`
          // so `rockField(...).skin` is identically 0; skip full SDF evaluation on ~90% of vertices.
          const hillSkin = ground - y > 4.5 ? 0 : rockField(c, s, t, y, ground, sample).skin
          const distIn = c.through && c.exitPortal !== undefined
            ? Math.min(s - c.portal, c.exitPortal - s)
            : s - c.portal
          let skin = hillSkin
          let onFloor = false, underFloor = false
          const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
          const floorY = floorAt(c, sc)
          if (hillSkin < 0.5) {
            const nearFloor = y < floorY + 0.3 && y > floorY - 0.3
            const belowFloor = y < floorY - 0.45
            if (nearFloor || belowFloor) {
              const pd = planDistance(c, s, t)
              if (nearFloor && pd < 0) {
                floorVertex[v] = 1
                if (liftedFloor) {
                  onFloor = true
                  // On real-hole caverns (#705), keep roofed interior floors cave rock while smoothly
                  // handing sunlit exterior apron floor right at the ground transition over to terrain
                  // shading (capped below 0.999 so floor triangles stay watertight).
                  skin = real
                    ? 0.95 * (1 - smoothstep(0.2, 0.85, Math.abs(y - original))) * smoothstep(1.5, -2.5, distIn)
                    : 0
                }
              } else if (belowFloor && pd < 2.5) {
                underFloor = true
              }
            }
          } else if (distIn < 0 && y < floorY - 0.45 && planDistance(c, s, t) < 2.0) {
            // Outside a steep portal, drop the sunk openGroundSink vertical skirt below the floor
            // so vehicles driving off a convex valley lip never clip a buried skin triangle (#662).
            underFloor = true
          }
          fieldGradient(field, nx, ny, nz, gx, gy, gz, grad)
          // Out of the rock, turned from the cavern's frame into the world's.
          let nX = -(grad.x * c.dirX - grad.z * c.dirZ), nY = -grad.y, nZ = -(grad.x * c.dirZ + grad.z * c.dirX)
          let vx = world.x, vz = world.z
          if (hillSkin > 0 || (c.yetiSanctuary && y > original - 6)) {
            normalBefore(world.x, world.z, nb)
            const nbInv = 1 / (Math.sqrt(nb.x * nb.x + nb.y * nb.y + nb.z * nb.z) || 1)
            const nbx = nb.x * nbInv, nby = nb.y * nbInv, nbz = nb.z * nbInv
            const aligned = nX * nbx + nY * nby + nZ * nbz
            const home = c.yetiSanctuary
            let surfaceFade = 0, snowCap = 0
            if (home && !onFloor && !underFloor) {
              const atVent = y > home.hearthY + 12 &&
                Math.hypot(s - home.hearthS, t - home.hearthT) < home.chimneyRadius + 6
              // The steep entrance has more vertical cover than the ridge.
              // Roll the snow down the first metres of the flue, carrying
              // the bank normal across the thin, steep cut at its crest.
              const depth = Math.abs(y - original)
              if (atVent) snowCap = 1 - smoothstep(1.7, 5.5, depth)
              surfaceFade = atVent ? 1 - smoothstep(.6, 2.1, depth) : 1 - smoothstep(1.45, 5.5, depth)
            }
            // At the opening's exterior, rock keeps the cliff's band and snow colour even where
            // the lip bends sharply enough for its own normal to be visible.
            // A full skin value transfers the triangle to HoleSkin. Keep
            // the bevel in the rock mesh even when it has pure snow colour.
            skin = Math.max(skin, c.yetiSanctuary ? .95 * surfaceFade : surfaceFade)
            const normalBlend = Math.max(hillSkin, snowCap, surfaceFade * smoothstep(-0.05, 0.7, aligned))
            nX += (nbx - nX) * normalBlend; nY += (nby - nY) * normalBlend; nZ += (nbz - nZ) * normalBlend
            const invL = 1 / (Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1)
            nX *= invL; nY *= invL; nZ *= invL
            // On #705 real-hole caverns, once past the HoleSkin cut contour (cavity >= 1.4 ->
            // hillSkin >= 0.58) the uncarved HoleSkin already covers the cliff face, so gently
            // duck outer collar vertices behind HoleSkin along -nb to prevent Z-fighting while
            // keeping zero gap at the cut lip itself.
            if (real && hillSkin > 0.62 && !onFloor && !underFloor) {
              const tuck = 0.14 * smoothstep(0.62, 0.98, hillSkin)
              vx -= nbx * tuck
              y -= nby * tuck
              vz -= nbz * tuck
            }
          }
          // Where the rock is the hill on carved caverns, put it exactly on the hill: the heightfield's
          // own surface. Real-hole caverns keep their outer collar tucked behind HoleSkin instead.
          if (!real && hillSkin > 0.999) {
            const skinY = ground - (coveredAt(world.x, world.z) ? UNDERLAP : 0)
            y = skinY
          }
          // At ground level the field's 1.4 m smooth minimum scoops out
          // 35 cm exactly where the cut grass stops. Restore the driven
          // grade, letting the apron follow the falling hill outside.
          if (real && distIn < 1 && y < floorY + FLOOR_LIFT && y > floorY - 1.5
            && original > floorY - 1.5 && nY > 0.3 && planDistance(c, s, t) < 0) {
            const grade = floorY + FLOOR_LIFT
            // Never raise the outside apron above the meadow. Keep a
            // small buried overlap where the terrain falls below grade.
            y = Math.max(y, Math.min(grade, original - 0.015))
            // Both sides of the overlap use the clipmap rather than
            // alternating dotted patches of grass and bare rock.
            skin = Math.max(skin, 0.95 * (1 - smoothstep(0.08, 0.65, Math.abs(y - original))))
          }
          if (onFloor && c.mineralPool) y = springBed(c, world.x, world.z, y)
          if (onFloor && c.magmaPool) {
            y -= magmaBasinDrop(c, world.x, world.z)
            // The driven ground is the 4 m grid, whose straight cells cut across the round dish. Where one
            // stood over both this floor and the lava, it showed as a black slit at the pool's edge (#1028).
            // Half a metre to each side counts too, or a crease of the grid comes through between two corners.
            if (Math.hypot(world.x - c.magmaPool.x, world.z - c.magmaPool.z) < c.magmaPool.radius + 2.6 + cell) {
              const h = voxel * 0.5
              y = Math.max(y, FLOOR_LIFT + Math.max(drivenAt(world.x, world.z), drivenAt(world.x - h, world.z), drivenAt(world.x + h, world.z),
                drivenAt(world.x, world.z - h), drivenAt(world.x, world.z + h)))
            }
          }
          vPos[v3] = vx - c.centreX; vPos[v3 + 1] = y; vPos[v3 + 2] = vz - c.centreZ
          vNor[v3] = nX; vNor[v3 + 1] = nY; vNor[v3 + 2] = nZ
          const rawVol = samplePatch(g, g.volcanic, cell, half, world.x, world.z, false)
          vVol[v] = isVolcano ? Math.max(rawVol, 0.85 * (1 - skin)) : rawVol
          vSkin[v] = skin
          vAo[v] = aoBefore(world.x, world.z)
          // A cavern darkens over its first 16 m past the portal; a shallow shelter over most of its roof,
          // and further, so a 10 m overhang reads as a shadowed recess from across a lake (#762).
          const depth = c.shelter ? smoothstep(-2, Math.max(4, (c.length - c.portal) * 0.6), distIn) : smoothstep(-3, 16, distIn)
          const darkest = c.shelter ? 0.8 : 0.62
          let occ = onFloor ? 1 - darkest * depth : 1 - darkest * depth * (1 - skin)
          // The bounce off the sunlit ground in front of each open mouth is strongest at the threshold, so it
          // is full a couple of metres past either portal (#602, #662), not as slowly as the darkening.
          // From the skin as stored (float32): a skin that reads as 1, the hill's own surface, gets none at
          // all, not a float64 remainder such as 2.4e-8 (#705 phase 4 branches put such skins near a mouth).
          const skin32 = Math.fround(skin)
          if (c.mineralPool && skin < 0.5) {
            const p = c.mineralPool
            const shore = 1 - smoothstep(p.radius * 0.72, p.radius + 2, Math.hypot(world.x - p.x, world.z - p.z))
            occ *= 1 - 0.36 * shore * (1 - smoothstep(p.surface, p.surface + 1.8, y))
          }
          vFill[v] = smoothstep(-3, 2, distIn) * (onFloor ? 1 : 1 - skin32)
          // Keep mouth-sky tinting focused on the recessed portal throat and inner lip rather
          // than staining the sunlit exterior hillside collar (#644, #662, #705).
          let mouthVal = smoothstep(-4.5, 0.5, distIn) * (1 - smoothstep(0.15, 0.7, skin32))
          const skyList = c.skylights
          if (skyList && skyList.length > 0 && skin32 < 0.999) {
            let skyGlow = 0
            for (let si = 0; si < skyList.length; si++) {
              const sk = skyList[si]
              const sr = Math.hypot(s - sk.s, t - sk.t)
              if (sr >= sk.radius * 2.6) continue
              const shaftReach = 1 - smoothstep(sk.radius * 0.9, sk.radius * 2.5, sr)
              const heightReach = smoothstep(floorY - 0.5, Math.min(sk.rimY, floorY + 12), y)
              const glow = shaftReach * (0.45 + 0.55 * heightReach)
              if (glow > skyGlow) skyGlow = glow
            }
            if (skyGlow > 0) {
              occ = occ + (1 - occ) * skyGlow * 0.85
              const skyMouth = skyGlow * (1 - smoothstep(0.15, 0.7, skin32))
              if (skyMouth > mouthVal) mouthVal = skyMouth
            }
          }
          vOcc[v] = occ
          vMouth[v] = mouthVal
          // The signed glow channel interpolates continuously between ice
          // and the fire. No colour threshold around the hearth.
          const yeti = c.yetiSanctuary
          if (yeti && skin < 0.72) {
            const dsH = s - yeti.hearthS
            const dtH = t - yeti.hearthT
            const dyH = y - (yeti.hearthY + 1.8)
            const distH = Math.hypot(dsH, dtH, dyH * 0.85)
            const rockMask = 1 - smoothstep(.02, .63, skin)
            // Modulate hearth bounce with rock facing + gentle surface variation so walls keep depth.
            const facingHearth = Math.max(0.28, Math.min(1, (-dsH * (nX * c.dirX + nZ * c.dirZ) - dtH * (-nX * c.dirZ + nZ * c.dirX) - dyH * nY) / Math.max(1.5, distH) * 0.55 + 0.55))
            const wall = 1 - smoothstep(.52, .94, Math.abs(nY))
            const grain = noise3(s * .43, y * .55, t * .43, c.seed + 1272)
            // The draft lifts heat into the funnel. Snow light catches only
            // the rock high in the flue, leaving a dark throat between them.
            const rise = y - yeti.hearthY
            const radial = Math.hypot(dsH, dtH)
            const shaft = smoothstep(19, 30, rise) *
              (1 - smoothstep(yeti.chimneyRadius, yeti.chimneyRadius + 5, radial))
            const snow = smoothstep(yeti.chimneyRimY - 19, yeti.chimneyRimY - 3, y)
            const vault = smoothstep(.4, 4, rise) * smoothstep(4, 15, distIn)
            const hallGlow = (.195 + .02 * grain) * facingHearth / (1 + .026 * distH * distH)
            let ice = (.037 + wall * (.013 + .012 * grain)) * (1 - .91 * vault)
              + shaft * (.012 + .14 * snow)
            for (const b of c.branches ?? []) {
              const step = b.length * .64
              const r = Math.hypot(s - b.startS - step * b.dirS, t - b.startT - step * b.dirT, y - floorY - 2)
              ice += .05 * (1 - smoothstep(1, 14, r))
            }
            // Lanterns at the jambs, with a broad pool extending down the ramp.
            const throat = Math.abs(t - centreline(c, Math.max(0, s)))
            const jamb = Math.hypot(s - c.portal, throat - c.tunnelHalf * .76, y - c.y - 3)
            const low = 1 - smoothstep(2, 7.5, y - floorY)
            const lamp = (.2 + .14 * low) / (1 + .042 * jamb * jamb) * (1 - smoothstep(7, 18, jamb))
            const recess = smoothstep(-.6, 2.2, distIn) * smoothstep(1, 5, original - y)
            const spill = .105 * low * (1 - smoothstep(4, 19, Math.abs(s - c.portal - 3)))
              * (1 - smoothstep(c.tunnelHalf * .85, c.tunnelHalf * 2.3, throat))
            const reflected = vault * facingHearth * (.078 + .018 * grain) *
              (1 - smoothstep(4, 24, radial)) * (1 - smoothstep(15, 24, rise))
            const heat = hallGlow * (1 - shaft) + reflected + lamp + spill
            vGlow[v] = (heat - ice * smoothstep(1, 9, distIn)) * rockMask * recess
            const hallOccLift = 0.24 * (1 - smoothstep(14, 48, distH)) * rockMask
            if (hallOccLift > 0) vOcc[v] = Math.min(1, vOcc[v] + (1 - vOcc[v]) * hallOccLift)
          }
          if (volcanicGlow > 0 && skin < 0.5) {
            const depthFactor = smoothstep(c.portal + 4, c.portal + 24, s) * (1 - skin)
            if (depthFactor > 0.001) {
              // Light only from what a driver can see (#724): the floor's fissures glow near the magma pool
              // and only faintly elsewhere, and the pool lights the walls and the vault that face it (#1028).
              // Nothing glows evenly across a chamber, and a chamber with no pool has no light on its walls at all.
              const mp = c.magmaPool
              if (onFloor) {
                const poolLight = mp ? 1 - smoothstep(mp.radius * 0.7, mp.radius + 7, Math.hypot(world.x - mp.x, world.z - mp.z)) : 0
                const n1 = 1 - Math.abs(noise3(s * 0.21, 0.4, t * 0.21, c.seed + 7051))
                const n2 = 1 - Math.abs(noise3(s * 0.48 + 7, 1.3, t * 0.48 - 5, c.seed + 7059))
                const crack = Math.pow(Math.max(0, n1), 7) * 1.05 + Math.pow(Math.max(0, n2), 9) * 0.55
                const hearth = mp ? 0.72 * (1 - smoothstep(mp.radius * 0.7, mp.radius + 4.5, Math.hypot(world.x - mp.x, world.z - mp.z))) : 0
                // The glow is stored per vertex on a 1 m floor, which smears noise cracks into broad
                // patches: bright only near a pool, faint embers elsewhere (#724 frames: the whole
                // Volcanic 3 chamber floor read as one orange flood).
                vGlow[v] = Math.min(1.25, volcanicGlow * depthFactor * (crack * (mp ? 0.05 + 0.95 * poolLight : 0.05) + hearth))
              } else if (mp && poolView) {
                const dx = world.x - mp.x, dy = y - mp.surface, dz = world.z - mp.z
                const d = Math.sqrt(dx * dx + dy * dy + dz * dz), r2 = mp.radius * mp.radius
                const facing = -(dx * nX + dy * nY + dz * nZ) / Math.max(0.5, d)
                if (facing > 0) {
                  // A lying disc shines up more than sideways, and weaker with the square of the distance. From
                  // 3 radii on the light that crosses the chamber falls with the distance alone.
                  const square = r2 / (r2 + d * d)
                  let light = facing * (0.5 + 0.5 * Math.max(0, dy) / Math.max(0.5, d)) * Math.max(
                    square * smoothstep(mp.radius * MAGMA_LIGHT_REACH[1], mp.radius * MAGMA_LIGHT_REACH[0], d),
                    Math.max(square, Math.sqrt(square * 0.1)) * smoothstep(mp.radius * MAGMA_LIGHT_HEIGHT[1], mp.radius * MAGMA_LIGHT_HEIGHT[0], dy))
                  if (light > 0.002 && (light *= poolSeen(poolView, gx, gy, gz)) > 0) {
                    // Hollows stay darker and ridges catch more, with patches of 2 to 4 m over both. Nothing
                    // narrower: there is one value per metre of rock. The rock's grain is the shader's. On the
                    // far wall the light is too dim to show more than the larger patches.
                    const patch = 0.75 + 0.5 * noise3(s * 0.27, y * 0.31, t * 0.27, c.seed + 1028)
                    const close = smoothstep(mp.radius * 5, mp.radius * 3.5, d), dim = 0.85 * patch
                    light *= close === 0 ? dim : dim + close * (Math.min(1.5, Math.max(0.15, 0.85 - 1.1 * reliefAt(gx, gy, gz)))
                      * Math.max(0.2, patch + 0.3 * noise3(s * 0.52, y * 0.6, t * 0.52, c.seed + 1029)) - dim)
                    // Negative: light that falls on the rock, where a positive glow is the ground's own.
                    vGlow[v] = -Math.min(0.85, volcanicGlow * depthFactor * MAGMA_LIGHT * light)
                  }
                }
              }
            }
          }
          if (underFloor) under[v] = 1
          // Skin well inside the grid's cells is hidden under them: only a 1.5 m lap is kept.
          else if (hillSkin > 0.999 && coveredAt(world.x + 1.5, world.z + 1.5) && coveredAt(world.x - 1.5, world.z + 1.5)
            && coveredAt(world.x + 1.5, world.z - 1.5) && coveredAt(world.x - 1.5, world.z - 1.5)) under[v] = 1

          vDone++
          if (deadline !== Infinity && vDone >= 1024 && (vCursor & 511) === 511 && performance.now() >= deadline) {
            vCursor++
            return null
          }
        }
        stage = 4
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 4) {
        // --- Split the volume's triangles: hill skin (terrain material) or rock, and drop the hidden bottom
        const skinTris: number[] = [], rockTris: number[] = []
        /** Rock triangles that are only looked at: the floor inside. Listed last, left out of the collider. */
        const floorTris: number[] = []
        for (let i = 0; i < net.indices.length; i += 3) {
          const a = net.indices[i], b = net.indices[i + 1], d = net.indices[i + 2]
          if (under[a] && under[b] && under[d]) continue
          if (vSkin[a] > 0.999 && vSkin[b] > 0.999 && vSkin[d] > 0.999) skinTris.push(a, b, d)
          else if (floorVertex[a] && floorVertex[b] && floorVertex[d]) floorTris.push(a, b, d)
          else rockTris.push(a, b, d)
        }
        const solidRockIndices = rockTris.length
        for (let i = 0; i < floorTris.length; i++) rockTris.push(floorTris[i])

        // --- The grid part of the hill's surface ---------------------------------------------------
        const gridIndex = new Int32Array(patchCount).fill(-1)
        const gPos: number[] = [], gNor: number[] = [], gVol: number[] = [], gAo: number[] = [], gIdx: number[] = []
        const gridVertex = (ix: number, iz: number): number => {
          const i = iz * gNx + ix
          if (gridIndex[i] >= 0) return gridIndex[i]
          const x = -half + (g.ix0 + ix) * cell, z = -half + (g.iz0 + iz) * cell
          // Dive under the terrain toward the edge: it was sunk less than this there, so they cross.
          const sink = Math.max(2.5 * smoothstep(SKIN_DIVE, limit, pv[i]), openGroundSink(g.heights[i] - floorAt(c, ps[i])))
          const i3 = i * 3
          gPos.push(x - c.centreX, g.heights[i] - sink, z - c.centreZ)
          gNor.push(groundNormals[i3], groundNormals[i3 + 1], groundNormals[i3 + 2])
          gVol.push(g.volcanic[i])
          gAo.push(patchAo[i])
          return (gridIndex[i] = gPos.length / 3 - 1)
        }
        for (let iz = 0; iz < cellsZ; iz++) {
          for (let ix = 0; ix < cellsX; ix++) {
            if (!covered[iz * cellsX + ix]) continue
            const a = gridVertex(ix, iz), b = gridVertex(ix + 1, iz), d = gridVertex(ix, iz + 1), e = gridVertex(ix + 1, iz + 1)
            // The terrain's and the collider's own split of a cell (mesh.ts, sampler.ts).
            gIdx.push(a, d, b, b, d, e)
          }
        }

        // --- Assemble: ground = grid + meshed skin; rock = everything else -------------------------
        const pack = (tris: number[]) => {
          const remap = new Int32Array(count).fill(-1)
          const order = new Int32Array(count)
          let orderLen = 0
          const indices = new Uint32Array(tris.length)
          for (let i = 0; i < tris.length; i++) {
            const v = tris[i]
            let r = remap[v]
            if (r < 0) { r = orderLen; remap[v] = r; order[orderLen++] = v }
            indices[i] = r
          }
          return { order, orderLen, indices }
        }
        const skinPart = pack(skinTris), rockPart = pack(rockTris)

        const gridCount = gPos.length / 3
        const groundCount = gridCount + skinPart.orderLen
        const ground: CavernGroundMesh = {
          positions: new Float32Array(groundCount * 3), normals: new Float32Array(groundCount * 3),
          volcanic: new Float32Array(groundCount), road: new Float32Array(groundCount).fill(ROAD_DIST_CAP),
          ao: new Float32Array(groundCount),
          indices: new Uint32Array(gIdx.length + skinPart.indices.length),
        }
        ground.positions.set(gPos); ground.normals.set(gNor); ground.volcanic.set(gVol); ground.ao.set(gAo)
        ground.indices.set(gIdx)
        for (let i = 0; i < skinPart.orderLen; i++) {
          const v = skinPart.order[i], v3 = v * 3, o = gridCount + i, o3 = o * 3
          ground.positions[o3] = vPos[v3]
          ground.positions[o3 + 1] = vPos[v3 + 1]
          ground.positions[o3 + 2] = vPos[v3 + 2]
          ground.normals[o3] = vNor[v3]
          ground.normals[o3 + 1] = vNor[v3 + 1]
          ground.normals[o3 + 2] = vNor[v3 + 2]
          ground.volcanic[o] = vVol[v]
          ground.ao[o] = vAo[v]
        }
        for (let i = 0; i < skinPart.indices.length; i++) ground.indices[gIdx.length + i] = skinPart.indices[i] + gridCount

        const rockCount = rockPart.orderLen
        const rock: CavernRockMesh = {
          positions: new Float32Array(rockCount * 3), normals: new Float32Array(rockCount * 3),
          volcanic: new Float32Array(rockCount), skin: new Float32Array(rockCount), occlusion: new Float32Array(rockCount),
          ao: new Float32Array(rockCount), fill: new Float32Array(rockCount), mouth: new Float32Array(rockCount),
          glow: new Float32Array(rockCount), indices: rockPart.indices,
        }
        for (let i = 0; i < rockCount; i++) {
          const v = rockPart.order[i], v3 = v * 3, i3 = i * 3
          rock.positions[i3] = vPos[v3]
          rock.positions[i3 + 1] = vPos[v3 + 1]
          rock.positions[i3 + 2] = vPos[v3 + 2]
          rock.normals[i3] = vNor[v3]
          rock.normals[i3 + 1] = vNor[v3 + 1]
          rock.normals[i3 + 2] = vNor[v3 + 2]
          rock.volcanic[i] = vVol[v]; rock.skin[i] = vSkin[v]; rock.occlusion[i] = vOcc[v]; rock.ao[i] = vAo[v]; rock.fill[i] = vFill[v]; rock.mouth[i] = vMouth[v]; rock.glow[i] = vGlow[v]
        }

        if (real) {
          // Real terrain openings (#705): the visual ground mesh is the exact cut HoleSkin (1 m
          // bisected lip + 2-cell ring locked to the 4 m perimeter loop) translated into cavern-local
          // coords, drawn through the clipmap's own ground material. Physics uses the chunked terrain
          // trimesh for the skin + this cavern's rock collider (floor included).
          const skin = realHoleSkinFor(data, c)
          const surfaceCount = skin ? skin.positions.length / 3 : 0
          const rim = skin?.rimEdges
          const row = new Map<number, number>()
          // Under the outer edge, a strip that no sky can be seen past (#1383), then the turned lip's row.
          const strip = skin ? borderStrip(data, skin) : null
          const stripCount = strip ? strip.positions.length / 3 : 0
          if (rim) for (const i of rim) if (!row.has(i)) row.set(i, surfaceCount + stripCount + row.size)
          const vCount = surfaceCount + stripCount + row.size
          const skinPos = new Float32Array(vCount * 3)
          const skinNor = new Float32Array(vCount * 3)
          const skinVol = new Float32Array(vCount)
          const skinAo = new Float32Array(vCount)
          const skinRoad = new Float32Array(vCount).fill(ROAD_DIST_CAP)
          if (skin && vCount > 0) {
            for (let i = 0; i < surfaceCount; i++) {
              const i3 = i * 3
              const wx = skin.positions[i3], wy = skin.positions[i3 + 1], wz = skin.positions[i3 + 2]
              // Lock outer canonical loop vertices to exact 0.000 m terrain height; give interior skin
              // vertices a 2 cm visual lift to prevent coplanar depth fighting if a coarser clipmap ring
              // keeps outer-ring vertices unsunk at distance (collider keeps exact un-offset heights).
              const lift = skin.boundaryVertices[i] ? 0 : 0.02
              skinPos[i3] = wx - c.centreX
              skinPos[i3 + 1] = wy + lift
              skinPos[i3 + 2] = wz - c.centreZ
              skinNor[i3] = skin.normals[i3]
              skinNor[i3 + 1] = skin.normals[i3 + 1]
              skinNor[i3 + 2] = skin.normals[i3 + 2]
              skinVol[i] = samplePatch(g, g.volcanic, cell, half, wx, wz, false)
              skinAo[i] = aoBefore(wx, wz)
            }
          }
          if (strip) for (let k = 0; k < stripCount; k++) {
            const i = surfaceCount + k, wx = strip.positions[k * 3], wz = strip.positions[k * 3 + 2]
            skinPos[i * 3] = wx - c.centreX
            skinPos[i * 3 + 1] = strip.positions[k * 3 + 1]
            skinPos[i * 3 + 2] = wz - c.centreZ
            skinNor.set(strip.normals.subarray(k * 3, k * 3 + 3), i * 3)
            skinVol[i] = samplePatch(g, g.volcanic, cell, half, wx, wz, false)
            skinAo[i] = aoBefore(wx, wz)
          }
          const realGround: CavernGroundMesh = {
            positions: skinPos,
            normals: skinNor,
            volcanic: skinVol,
            road: skinRoad,
            ao: skinAo,
            indices: new Uint32Array((skin?.indices.length ?? 0) + (strip?.indices.length ?? 0) + (rim?.length ?? 0) * 3),
          }
          if (skin) realGround.indices.set(skin.indices)
          // closeMouth writes the turned lip at the end of the list.
          if (skin && strip) realGround.indices.set(strip.indices, skin.indices.length)
          if (rim?.length) closeMouth(realGround, rim, row)
          assertFiniteArrays(realGround.positions, realGround.normals, rock.positions, rock.normals, rock.glow)
          stage = 5
          result = {
            ground: realGround,
            rock,
            collider: { vertices: rock.positions.slice(), indices: rock.indices.slice() },
            ms: totalMs + (performance.now() - sliceStart),
          }
          return result
        }

        // One triangle list for physics: the ground first, then the rock without its floor.
        const vertices = new Float32Array((groundCount + rockCount) * 3)
        vertices.set(ground.positions); vertices.set(rock.positions, groundCount * 3)
        const indices = new Uint32Array(ground.indices.length + solidRockIndices)
        indices.set(ground.indices)
        for (let i = 0; i < solidRockIndices; i++) indices[ground.indices.length + i] = rock.indices[i] + groundCount

        // Anything the field could not place is a bug in the field, not something to draw.
        assertFiniteArrays(ground.positions, ground.normals, rock.positions, rock.normals, rock.glow)
        stage = 5
        result = { ground, rock, collider: { vertices, indices }, ms: totalMs + (performance.now() - sliceStart) }
        return result
      }
      return result
    } finally {
      totalMs += performance.now() - sliceStart
    }
  }

  return {
    step,
    finish: () => step(Infinity)!,
  }
}

/** The cavern nearest the start, by its index in `data.caverns`: the one that is built first. -1 without any. */
export function nearestCavern(data: TerrainData): number {
  const start = data.layout.spawns?.[0], x = start ? start.x : 0, z = start ? start.z : 0
  let nearest = -1, best = Infinity
  data.caverns?.forEach((c, i) => {
    const dx = wrapDelta(c.centreX, x, data.size), dz = wrapDelta(c.centreZ, z, data.size), d2 = dx * dx + dz * dz
    if (d2 < best) { best = d2; nearest = i }
  })
  return nearest
}

/** Keep the enlarged Yeti hall's rendered and solid surfaces identical on the worker and the page. */
export function nearVoxel(c: CavernPlacement): number {
  return c.yetiSanctuary ? 1.6 : 1
}

/** The same volume in pieces of about `sliceMs`. */
export function* cavernVolumeSteps(data: TerrainData, c: CavernPlacement, voxel = 1, sliceMs = 8): Generator<SliceStep, CavernVolume> {
  const stepper = createCavernVolumeStepper(data, c, voxel)
  for (;;) {
    const volume = stepper.step(sliceMs)
    if (volume) return volume
    yield
  }
}

export function buildCavernVolume(data: TerrainData, c: CavernPlacement, voxel = 1): CavernVolume {
  return createCavernVolumeStepper(data, c, voxel).finish()
}

function assertFiniteArrays(...arrays: Float32Array[]): void {
  for (const a of arrays) for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('cavern volume: non-finite vertex')
}

/** Height of the hill's surface over a cavern at a world position, as it was before the carve. */
export function cavernRoofAt(data: TerrainData, c: CavernPlacement, x: number, z: number): number {
  return samplePatch(c.ground, c.ground.heights, data.cell, data.size / 2, x, z, true)
}

export { centreline }

/** Least height (m) by which the cavern's drawn hill stands over the terrain grid, at every corner of a cell it owns. */
export const OWN_SURFACE_COVER = 0.25
/**
 * How far outside the cavity's plan outline (m) every corner of a cell it owns must be. Over the
 * cavity the grid is the floor a driver sees and stands on inside, so it is never given up.
 */
export const OWN_SURFACE_CAVITY_CLEAR = 3

/** Cells of the terrain grid, in a box of whole-grid indices, that an inset draws itself. */
export interface InsetCells {
  ix0: number
  iz0: number
  cellsX: number
  cellsZ: number
  /** 1 where the inset draws the cell's surface itself, row-major from (ix0, iz0). */
  cells: Uint8Array
}

/**
 * The terrain cells a cavern's ground mesh draws over completely (#762): cells it draws as a copy
 * of the uncarved hill (`cavernGroundPlan`), clear of the cavity, whose drawn corners all stand at
 * least OWN_SURFACE_COVER over the carved grid. Under such a cell the grid is the hidden pit; the
 * rim, where the hill dives under the terrain, is left to the grid. Reads `data.heights` as it is.
 */
export function cavernOwnSurface(data: TerrainData, c: CavernPlacement): InsetCells {
  if (c.realHole) {
    const owned = realHoleOwnSurface(data, c)
    if (owned) return owned
  }
  const g = c.ground
  const { pv, ps, cellsX, cellsZ, covered, limit } = cavernGroundPlan(data, c)
  const gNx = g.nx, row = data.resolution
  const over = new Float32Array(gNx * g.nz)
  for (let iz = 0; iz < g.nz; iz++) {
    for (let ix = 0; ix < gNx; ix++) {
      const i = iz * gNx + ix
      // The height buildCavernVolume gives this patch vertex (its gridVertex), less the grid's.
      const sink = Math.max(2.5 * smoothstep(SKIN_DIVE, limit, pv[i]), openGroundSink(g.heights[i] - floorAt(c, ps[i])))
      over[i] = pv[i] >= OWN_SURFACE_CAVITY_CLEAR
        ? g.heights[i] - sink - data.heights[(iz + g.iz0) * row + ix + g.ix0]
        : -Infinity
    }
  }
  const cells = new Uint8Array(cellsX * cellsZ)
  for (let iz = 0; iz < cellsZ; iz++) {
    for (let ix = 0; ix < cellsX; ix++) {
      if (!covered[iz * cellsX + ix]) continue
      const a = iz * gNx + ix
      if (Math.min(over[a], over[a + 1], over[a + gNx], over[a + gNx + 1]) >= OWN_SURFACE_COVER) cells[iz * cellsX + ix] = 1
    }
  }
  return { ix0: g.ix0, iz0: g.iz0, cellsX, cellsZ, cells }
}
