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
import { AO_LEAST, CAVITY_FULL_SLOPE, CAVITY_RADII } from '../cavity'
import { smoothstep } from '../noise'
import type { SliceStep } from '../../../core/sliced'
import {
  CAVERN_REACH, FLOOR_LIFT, VOLUME_HEADROOM, type CavernPlacement, type RockSample,
  centreline, floorAt, hasChamber, hasLiftedRockFloor, isSpringOutlet, isVolcanoChamber, magmaBasinDrop, openGroundSink, planDistance, rockField, rockFieldColumn, samplePatch, toLocal, toWorld, tunnelEndS,
} from './cavernShape'
import { noise3 } from './field'
import { solvedRockAt } from './springSolve'
import { daylightAt, daylightSteps, openAt } from './daylight'
import { wrapDelta } from '../../../../shared/wrap'
import { createSurfaceNetsStepper, fieldGradient, type NetMesh, type SurfaceNetsStepper } from './surfaceNets'
import { HOLE_SKIN_LIFT, LATTICE, realHoleOwnSurface, realHoleSkinFor, realHoleZoneFor, terrainNormalAt, terrainSurfaceAt } from './realHoles'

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
  /**
   * Solved spring caves only (#819), 0 to 1: how far inside a point stands, from the day to 1.5 m
   * along the way in. The hill's light and ground are right on every face the day falls on, whatever
   * rock hangs over it in plan. Present, the ground's material is worn by the whole doorway.
   */
  own?: Float32Array
  /** With `own`: the sky the rock round a point leaves it, on top of the hill's own hollows. */
  shade?: Float32Array
  /** With `own`: how much of the cave's pool a point looks on, 0 to 1. The pool throws its light there. */
  lit?: Float32Array
  indices: Uint32Array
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
/** Metres in from a solved cave's door where its walls begin to turn from the hill's rock to the cave's, and are all cave. */
const DOOR_FROM = 0.5, DOOR_DARK = 5.5, DOOR_TO = 13
/** How much of the hill is left in the rock `day` metres in from daylight (#819): all of it at the lip, and the last of it goes in the dark. */
const hillLeft = (day: number): number => 1 - 0.8 * smoothstep(DOOR_FROM, DOOR_DARK, day) - 0.2 * smoothstep(DOOR_DARK - 1, DOOR_TO, day)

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
  const pad = Math.min(12, maxR)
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
  for (const [r, share] of CAVITY_RADII) {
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
  /** 1 where a grid cell of the hill's surface is drawn by the cavern's ground mesh (before the outlet test). */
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
  // A solved cave says how far it reaches itself.
  if (c.solved) {
    const box = [0, 1, 2, 3].map(k => toLocal(c, c.solved!.x + (k & 1 ? c.solved!.nx - 1 : 0), c.solved!.z + (k & 2 ? c.solved!.nz - 1 : 0), { s: 0, t: 0 }))
    s0 = Math.min(...box.map(p => p.s)); s1 = Math.max(...box.map(p => p.s))
    t0 = Math.min(...box.map(p => p.t)); t1 = Math.max(...box.map(p => p.t))
    maxCavityH = c.solved.top - c.y
  }
  const minFloorY = c.solved ? c.solved.y + 2.5 : c.through && c.exitY !== undefined ? Math.min(c.y, c.exitY) : floorAt(c, c.length)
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
        if (hi > yTop) yTop = hi < maxYTop ? hi : maxYTop
      }
    }
  }
  const nonSkyYTopLim = yTop - 1
  if (skylights && skylights.length > 0) {
    const skyMaxY = Math.max(yTop, baseYTop + 34)
    for (let si = 0; si < skylights.length; si++) {
      const needY = skylights[si].rimY + 4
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
  let endS = 0, s0 = 0, s1 = 0, t0 = 0, t1 = 0, maxCavityH = 0, y0 = 0, yTop = 0, limit = 0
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
  /** Solved caves only (#819): metres in from daylight by sample, and per vertex how far its own light and ground values replace the heightfield's. */
  let day: Float32Array | null = null, vOwn: Float32Array | null = null, vShade: Float32Array | null = null, vLit: Float32Array | null = null
  let dayWork: ReturnType<typeof daylightSteps> | null = null
  let vCursor = 0

  const gNx = g.nx, gNz = g.nz
  const invCell = 1 / cell, inv2Cell = 0.5 * invCell
  const nxM1 = gNx - 1, nzM1 = gNz - 1
  const maxGx = gNx - 1.0001, maxGz = gNz - 1.0001, gRow3 = gNx * 3
  const patchCount = gNx * gNz
  const real = c.realHole === true
  const liftedFloor = real || hasLiftedRockFloor(c)
  const sample: RockSample = { value: 0, skin: 0 }
  // A real opening (#817): the cave's mesh is also the hill inside the cells the terrain gave up
  // (realHoles.ts, changed cells), and ends on their outer edges at the terrain's own lattice points.
  // For that its voxels are set square to the world, with a voxel's centre on every lattice point,
  // so the vertex the mesher puts in a voxel the hill crosses can be put exactly on that point.
  const zone = real ? realHoleZoneFor(data, c) : null
  const worldFrame = zone !== null
  const stepL = cell / LATTICE
  /** A voxel's side in lattice steps, and in metres. */
  const vL = worldFrame ? Math.max(1, Math.round(voxel / stepL)) : 1
  const vox = worldFrame ? vL * stepL : voxel
  /** Lattice index of voxel 0's centre along x and z, and the world position of sample 0. */
  let gx0L = 0, gz0L = 0, originX = 0, originZ = 0
  /** The hill's height at each sample column (z * nx + x), world frame only. */
  let groundCol: Float32Array = new Float32Array(0)
  /** Per vertex, world frame only: on the hill's surface; its lattice point's place in the zone (0 outside, 1 edge, 2 inside); its visual lift. */
  let hillV: Uint8Array = new Uint8Array(0), closureV: Uint8Array = new Uint8Array(0), vLift: Float32Array = new Float32Array(0)
  /** The vertex each vertex is welded to (itself, or the first vertex put on the same lattice point). */
  let canon: Int32Array = new Int32Array(0)
  /** Lattice key of a vertex put exactly on a lattice point on the zone's edge, or -1. */
  let edgeKey: Float64Array = new Float64Array(0)
  const seated = new Map<number, number>()
  const local = { s: 0, t: 0 }, partnerLocal = { s: 0, t: 0 }
  const partners = zone ? zone.partners : []
  let partnerColumn: Float32Array = new Float32Array(0)
  /** Sample (gx, gz) of the lattice: sets `world` and `local`. */
  const place = (gx: number, gz: number): void => {
    if (worldFrame) {
      world.x = originX + gx * vox; world.z = originZ + gz * vox
      toLocal(c, world.x, world.z, local)
    } else {
      local.s = s0 + gx * voxel; local.t = t0 + gz * voxel
      toWorld(c, local.s, local.t, world)
    }
  }
  /** 0 where lattice point (lx, lz) touches no cell of the zone, 1 on the zone's edge, 2 inside it. */
  const pointClass = (lx: number, lz: number): number => {
    const ix = Math.floor(lx / LATTICE), iz = Math.floor(lz / LATTICE)
    const onX = lx - ix * LATTICE === 0, onZ = lz - iz * LATTICE === 0
    let any = false, all = true
    for (let dz = onZ ? -1 : 0; dz <= 0; dz++) for (let dx = onX ? -1 : 0; dx <= 0; dx++) {
      if (zone!.changed(ix + dx, iz + dz)) any = true
      else all = false
    }
    return all ? 2 : any ? 1 : 0
  }
  const nScratch = [0, 0, 0]
  const fastSkipPlan = VOLUME_MARGIN + 3
  const isOutlet = isSpringOutlet(c)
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
    // Square to the world the box has no sides to dive at: the mesh ends on the zone's edge instead.
    if (worldFrame) return 0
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

  /**
   * The far level's voxels are two lattice steps wide, so along the zone's edge its mesh has a vertex
   * on every second lattice point, while the ring beside it has one on every point. Give the mesh the
   * points between: each open edge that runs along the zone's edge between two seated vertices is
   * split at the lattice point in its middle, which lies on the terrain exactly as the ring has it.
   */
  const splitSeamEdges = (rockTris: number[], floorTris: number[]): void => {
    const lists = [rockTris, floorTris]
    const uses = new Map<number, number>()
    const edgeId = (u: number, w: number) => (u < w ? u * 4194304 + w : w * 4194304 + u)
    for (const tris of lists) for (let i = 0; i < tris.length; i += 3) for (let e = 0; e < 3; e++) {
      const k = edgeId(tris[i + e], tris[i + (e + 1) % 3])
      uses.set(k, (uses.get(k) ?? 0) + 1)
    }
    const added: number[][] = []
    const made = new Map<number, number>()
    const midpoint = (u: number, w: number): number => {
      // Vertices added here carry no key: an edge that ends on one is already split.
      if (u >= edgeKey.length || w >= edgeKey.length) return -1
      const ku = edgeKey[u], kw = edgeKey[w]
      if (ku < 0 || kw < 0) return -1
      const ux = Math.floor(ku / 8388608) - 4194304, uz = ku % 8388608 - 4194304
      const wx = Math.floor(kw / 8388608) - 4194304, wz = kw % 8388608 - 4194304
      const dx = Math.abs(ux - wx), dz = Math.abs(uz - wz)
      if (!((dx === vL && dz === 0) || (dx === 0 && dz === vL)) || vL !== 2) return -1
      const id = edgeId(u, w)
      if (uses.get(id) !== 1) return -1
      const known = made.get(id)
      if (known !== undefined) return known
      const lx = (ux + wx) / 2, lz = (uz + wz) / 2
      if (pointClass(lx, lz) !== 1) return -1
      const x = -half + lx * stepL, z = -half + lz * stepL
      terrainNormalAt(data, x, z, nScratch, 0)
      const v = count + added.length
      added.push([
        Math.fround(x) - c.centreX, Math.fround(terrainSurfaceAt(data, x, z)) + HOLE_SKIN_LIFT, Math.fround(z) - c.centreZ,
        nScratch[0], nScratch[1], nScratch[2], samplePatch(g, g.volcanic, cell, half, x, z, false), aoBefore(x, z),
      ])
      made.set(id, v)
      return v
    }
    for (const tris of lists) {
      // A triangle in a corner of the zone has two such edges: it is looked at again after each split,
      // and so are the halves it leaves.
      for (let i = 0; i < tris.length; i += 3) {
        for (let e = 0; e < 3; e++) {
          const u = tris[i + e], w = tris[i + (e + 1) % 3], o = tris[i + (e + 2) % 3]
          const m = midpoint(u, w)
          if (m < 0) continue
          // (u, w, o) becomes (u, m, o) and (m, w, o): same winding, same surface.
          tris[i] = u; tris[i + 1] = m; tris[i + 2] = o
          tris.push(m, w, o)
          i -= 3
          break
        }
      }
    }
    if (!added.length) return
    const total = count + added.length
    const growF = (old: Float32Array, width: number): Float32Array => { const out = new Float32Array(total * width); out.set(old); return out }
    const growB = (old: Uint8Array): Uint8Array => { const out = new Uint8Array(total); out.set(old); return out }
    vPos = growF(vPos, 3); vNor = growF(vNor, 3)
    vVol = growF(vVol, 1); vSkin = growF(vSkin, 1); vOcc = growF(vOcc, 1); vAo = growF(vAo, 1)
    vFill = growF(vFill, 1); vMouth = growF(vMouth, 1); vGlow = growF(vGlow, 1); vLift = growF(vLift, 1)
    if (vOwn) vOwn = growF(vOwn, 1)
    if (vShade) vShade = growF(vShade, 1).fill(1, count)
    if (vLit) vLit = growF(vLit, 1)
    under = growB(under); floorVertex = growB(floorVertex); hillV = growB(hillV); closureV = growB(closureV)
    for (let i = 0; i < added.length; i++) {
      const v = count + i, a = added[i]
      vPos[v * 3] = a[0]; vPos[v * 3 + 1] = a[1]; vPos[v * 3 + 2] = a[2]
      vNor[v * 3] = a[3]; vNor[v * 3 + 1] = a[4]; vNor[v * 3 + 2] = a[5]
      vVol[v] = a[6]; vAo[v] = a[7]
      vSkin[v] = 1; vOcc[v] = 1; vLift[v] = HOLE_SKIN_LIFT; hillV[v] = 1; closureV[v] = 1
    }
    count = total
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
        maxCavityH = plan.maxCavityH; y0 = plan.y0; yTop = plan.yTop
        pv = plan.pv; ps = plan.ps; pt = plan.pt; cellsX = plan.cellsX; cellsZ = plan.cellsZ
        covered = plan.covered; limit = plan.limit
        if (worldFrame) {
          // The box in the world's axes: round the cavern's own box and every cell of the zone.
          let minX = -half + zone!.ix0 * cell, maxX = -half + (zone!.ix1 + 1) * cell
          let minZ = -half + zone!.iz0 * cell, maxZ = -half + (zone!.iz1 + 1) * cell
          for (const [bs, bt] of [[s0, t0], [s1, t0], [s0, t1], [s1, t1]]) {
            toWorld(c, bs, bt, world)
            if (world.x < minX) minX = world.x
            if (world.x > maxX) maxX = world.x
            if (world.z < minZ) minZ = world.z
            if (world.z > maxZ) maxZ = world.z
          }
          gx0L = Math.floor(((minX + half) / stepL - vL) / vL) * vL
          gz0L = Math.floor(((minZ + half) / stepL - vL) / vL) * vL
          const cubesX = Math.ceil(((maxX + half) / stepL + vL - gx0L) / vL) + 1
          const cubesZ = Math.ceil(((maxZ + half) / stepL + vL - gz0L) / vL) + 1
          originX = -half + (gx0L - vL / 2) * stepL
          originZ = -half + (gz0L - vL / 2) * stepL
          // The hill must cross the lattice in every cell of the zone, or that cell would have no ground.
          if (zone!.yMin - 2 * vox < y0) y0 = zone!.yMin - 2 * vox
          if (zone!.yMax + 2 * vox > yTop) yTop = zone!.yMax + 2 * vox
          nx = cubesX + 1
          ny = Math.ceil((yTop - y0) / vox) + 1
          nz = cubesZ + 1
          groundCol = new Float32Array(nx * nz)
          if (partners.length) partnerColumn = new Float32Array(ny)
        } else {
          nx = Math.ceil((s1 - s0) / voxel) + 1
          ny = Math.ceil((yTop - y0) / voxel) + 1
          nz = Math.ceil((t1 - t0) / voxel) + 1
        }
        field = new Float32Array(nx * ny * nz)
        kCursor = 0
        stage = 1
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 1) {
        const sliceStride = ny * nx
        let kDone = 0
        for (; kCursor < nz; kCursor++) {
          const kBase = kCursor * sliceStride
          for (let i = 0; i < nx; i++) {
            place(i, kCursor)
            const s = local.s, t = local.t
            const before = worldFrame ? terrainSurfaceAt(data, world.x, world.z) : heightBefore(world.x, world.z)
            if (worldFrame) groundCol[kCursor * nx + i] = before
            const pd = planDistance(c, s, t)
            const ground = real
              ? before - boxSink(s, t)
              : before - Math.max(
                boxSink(s, t), openGroundSink(before - floorAt(c, s)), 2.5 * smoothstep(SKIN_DIVE, CAVERN_REACH - 2, pd))
            // Tight corridor skip: outside cavity + collar reach, the field is strictly the hill skin (ground - y).
            if (pd > fastSkipPlan) {
              for (let j = 0, fi = kBase + i; j < ny; j++, fi += nx) field[fi] = ground - (y0 + j * vox)
            } else {
              rockFieldColumn(c, s, t, y0, vox, ny, ground, field, kBase + i, nx)
            }
            // A cave whose opening shares cells with this one is cut out of the same rock here, so the
            // lip they share is one surface in whichever mesh draws the cell.
            for (let pi = 0; pi < partners.length; pi++) {
              const o = partners[pi]
              toLocal(o, world.x, world.z, partnerLocal)
              if (planDistance(o, partnerLocal.s, partnerLocal.t) > fastSkipPlan) continue
              rockFieldColumn(o, partnerLocal.s, partnerLocal.t, y0, vox, ny, ground, partnerColumn, 0, 1)
              for (let j = 0, fi = kBase + i; j < ny; j++, fi += nx) if (partnerColumn[j] < field[fi]) field[fi] = partnerColumn[j]
            }
          }
          kDone++
          if (deadline !== Infinity && kDone >= 2 && performance.now() >= deadline) {
            kCursor++
            return null
          }
        }
        netStepper = createSurfaceNetsStepper(field, nx, ny, nz, worldFrame ? { cells: true, terrainDiagonal: true } : {})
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
        vOwn = c.solved && worldFrame ? new Float32Array(count) : null
        vShade = vOwn ? new Float32Array(count).fill(1) : null
        vLit = vOwn ? new Float32Array(count) : null
        floorVertex = new Uint8Array(count)
        if (worldFrame) {
          hillV = new Uint8Array(count); closureV = new Uint8Array(count); vLift = new Float32Array(count)
          canon = new Int32Array(count)
          for (let i = 0; i < count; i++) canon[i] = i
          edgeKey = new Float64Array(count).fill(-1)
          seated.clear()
        }
        if (c.solved && worldFrame) dayWork = daylightSteps(field, nx, ny, nz, groundCol, y0, vox)
        vCursor = 0
        stage = 3
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 3) {
        while (dayWork) {
          const turn = dayWork.next()
          if (turn.done) { day = turn.value; dayWork = null }
          if (deadline !== Infinity && performance.now() >= deadline) return null
        }
        const maxVaultH = maxCavityH + 2.5
        let vDone = 0
        for (; vCursor < count; vCursor++) {
          const v = vCursor
          const v3 = v * 3
          const gx = net.positions[v3], gy = net.positions[v3 + 1], gz = net.positions[v3 + 2]
          place(gx, gz)
          const s = local.s, t = local.t
          let y = y0 + gy * vox
          // --- A real opening: is this vertex the hill, and where does its voxel sit in the zone? ---
          let hill = false, zoneClass = 0, ramp = 0, latX = 0, latZ = 0, latKey = -1
          if (worldFrame) {
            const cxN = nx - 1, cyN = ny - 1
            const cellIdx = net.cells![v]
            const ci = cellIdx % cxN, rest = (cellIdx - ci) / cxN
            const cj = rest % cyN, ck = (rest - cj) / cyN
            // The hill crosses this voxel: one of its four upright edges goes from rock below to air
            // above at the height of the ground there (a roof goes the other way, and the cave's
            // floor is elsewhere). On a face steeper than one voxel per voxel no upright edge changes
            // sign inside the voxel at all: there the ground's heights at the four edges span it.
            let gLo = Infinity, gHi = -Infinity, upright = false
            for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
              const lo = ((ck + b) * ny + cj) * nx + ci + a
              const gAt = (groundCol[(ck + b) * nx + ci + a] - y0) / vox
              if (gAt < gLo) gLo = gAt
              if (gAt > gHi) gHi = gAt
              const below = field[lo] > 0, above = field[lo + nx] > 0
              if (below !== above) {
                upright = true
                if (below && gAt >= cj - 0.5 && gAt <= cj + 1.5) hill = true
              }
            }
            if (!upright) hill = gHi >= cj && gLo <= cj + 1
            if (hill) {
              const lx = gx0L + ci * vL, lz = gz0L + ck * vL
              latX = -half + lx * stepL; latZ = -half + lz * stepL
              zoneClass = pointClass(lx, lz)
              if (zoneClass < 2) ramp = 1
              else {
                // One voxel in from the edge the vertex goes half way to its lattice point, so the
                // mesh eases from the terrain's lattice into its own shape.
                for (let dz = -vL; dz <= vL && ramp === 0; dz += vL) for (let dx = -vL; dx <= vL; dx += vL) {
                  if ((dx !== 0 || dz !== 0) && pointClass(lx + dx, lz + dz) < 2) { ramp = 0.5; break }
                }
              }
              latKey = (lx + 4194304) * 8388608 + (lz + 4194304)
              hillV[v] = 1
              closureV[v] = zoneClass
            }
            if (hill && ramp === 1) {
              // On the zone's edge, or outside it: exactly the terrain's lattice vertex, as the ring
              // beside it has it (realHoles.ts `vertex`), so the two meshes share the point to the bit.
              // Every hill voxel stacked over one lattice point lands on it and is welded to the first.
              const first = seated.get(latKey)
              if (first !== undefined) canon[v] = first
              else seated.set(latKey, v)
              if (zoneClass === 1) edgeKey[v] = latKey
              const fx = Math.fround(latX), fz = Math.fround(latZ)
              terrainNormalAt(data, latX, latZ, nScratch, 0)
              vPos[v3] = fx - c.centreX
              vPos[v3 + 1] = Math.fround(terrainSurfaceAt(data, latX, latZ)) + HOLE_SKIN_LIFT
              vPos[v3 + 2] = fz - c.centreZ
              vNor[v3] = nScratch[0]; vNor[v3 + 1] = nScratch[1]; vNor[v3 + 2] = nScratch[2]
              vVol[v] = samplePatch(g, g.volcanic, cell, half, latX, latZ, false)
              vSkin[v] = 1
              vAo[v] = aoBefore(latX, latZ)
              vOcc[v] = 1; vFill[v] = 0; vMouth[v] = 0; vGlow[v] = 0
              vLift[v] = HOLE_SKIN_LIFT
              vDone++
              if (deadline !== Infinity && vDone >= 1024 && (vCursor & 511) === 511 && performance.now() >= deadline) {
                vCursor++
                return null
              }
              continue
            }
          }
          const original = worldFrame ? terrainSurfaceAt(data, world.x, world.z) : heightBefore(world.x, world.z)
          const ground = fieldGround(s, t, original)
          // Deep underground interior vertices (`ground - y > 4.5`) always have `cavity - hill < 0.4`
          // so `rockField(...).skin` is identically 0; skip full SDF evaluation on ~90% of vertices.
          let hillSkin: number, below = Infinity, deep = 0
          if (c.solved) {
            // How far under the hill a point is, square to its slope: straight down, a cliff's own face
            // reads as metres deep and takes the cave's stone in patches (#819).
            terrainNormalAt(data, world.x, world.z, nScratch, 0)
            below = Math.abs(ground - y) * nScratch[1]
            hillSkin = smoothstep(0.4, 2.2, solvedRockAt(c.solved, world.x, y, world.z) - below)
            deep = day ? daylightAt(day, nx, ny, nz, gx, gy, gz) : 0
          } else hillSkin = ground - y > 4.5 ? 0 : rockField(c, s, t, y, ground, sample).skin
          const distIn = c.through && c.exitPortal !== undefined
            ? Math.min(s - c.portal, c.exitPortal - s)
            : s - c.portal
          // The doorway of a solved cave is the hill's own rock, beds and all, and gives way to the
          // cave's stone only in the dark inside: no outline where one stops and the other starts.
          let skin = c.solved ? Math.max(hillSkin, hillLeft(deep)) : hillSkin
          let onFloor = false, underFloor = false
          const sc = s < -c.apron ? -c.apron : s > endS ? endS : s
          const floorY = floorAt(c, sc)
          if (hillSkin < 0.5) {
            // A solved cave has a floor wherever there is air to stand up in, at whatever level.
            const nearFloor = c.solved ? below > 1 && solvedRockAt(c.solved, world.x, y + 0.8, world.z) < -0.35 : y < floorY + 0.3 && y > floorY - 0.3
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
                  skin = c.solved ? 0.95 * hillLeft(deep) : real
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
          let nX = worldFrame ? -grad.x : -(grad.x * c.dirX - grad.z * c.dirZ), nY = -grad.y
          let nZ = worldFrame ? -grad.z : -(grad.x * c.dirZ + grad.z * c.dirX)
          let vx = world.x, vz = world.z
          if (hillSkin > 0 || (isOutlet && !onFloor && !underFloor && y > original - 1.8)) {
            if (worldFrame) {
              terrainNormalAt(data, world.x, world.z, nScratch, 0)
              nb.x = nScratch[0]; nb.y = nScratch[1]; nb.z = nScratch[2]
            } else normalBefore(world.x, world.z, nb)
            const nbInv = 1 / (Math.sqrt(nb.x * nb.x + nb.y * nb.y + nb.z * nb.z) || 1)
            const nbx = nb.x * nbInv, nby = nb.y * nbInv, nbz = nb.z * nbInv
            const aligned = nX * nbx + nY * nby + nZ * nbz
            const surfaceFade = isOutlet && !onFloor && !underFloor
              ? (1 - smoothstep(0.08, 1.8, Math.abs(y - original))) * (1 - smoothstep(c.portal, c.portal + 7, s))
              : 0
            // At the opening's exterior, rock keeps the cliff's band and snow colour even where
            // the lip bends sharply enough for its own normal to be visible.
            skin = Math.max(skin, surfaceFade)
            const normalBlend = Math.max(hillSkin, surfaceFade * smoothstep(-0.05, 0.7, aligned))
            nX += (nbx - nX) * normalBlend; nY += (nby - nY) * normalBlend; nZ += (nbz - nZ) * normalBlend
            const invL = 1 / (Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1)
            nX *= invL; nY *= invL; nZ *= invL
            // On #705 real-hole caverns, once past the HoleSkin cut contour (cavity >= 1.4 ->
            // hillSkin >= 0.58) the uncarved HoleSkin already covers the cliff face, so gently
            // duck outer collar vertices behind HoleSkin along -nb to prevent Z-fighting while
            // keeping zero gap at the cut lip itself.
            if (real && !worldFrame && hillSkin > 0.62 && !onFloor && !underFloor) {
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
            // The sampled cliff can change by several metres across one voxel. Keep
            // steep outlet skin vertices near their field intersections at the throat.
            const delta = skinY - y
            y += isOutlet ? Math.max(-voxel, Math.min(voxel, delta)) : delta
          }
          // At ground level the field's 1.4 m smooth minimum scoops out
          // 35 cm exactly where the cut grass stops. Restore the driven
          // grade, letting the apron follow the falling hill outside.
          // A solved cave's floor is its own rock, and the sill is no level for its pool (#819).
          if (real && !c.solved && distIn < 1 && y < floorY + FLOOR_LIFT && y > floorY - 1.5
            && original > floorY - 1.5 && nY > 0.3 && planDistance(c, s, t) < 0) {
            const grade = floorY + FLOOR_LIFT
            // Never raise the outside apron above the meadow. Keep a
            // small buried overlap where the terrain falls below grade.
            y = Math.max(y, Math.min(grade, original - 0.015))
            // Both sides of the overlap use the clipmap rather than
            // alternating dotted patches of grass and bare rock.
            skin = Math.max(skin, 0.95 * (1 - smoothstep(0.08, 0.65, Math.abs(y - original))))
          }
          if (onFloor && c.magmaPool) {
            y -= magmaBasinDrop(c, world.x, world.z)
          }
          if (worldFrame && hill) {
            // Inside the zone the hill part of the mesh lies on the terrain's own surface wherever the
            // cave has not rounded it away, and eases onto the lattice toward the zone's edge.
            const onHill = Math.max(ramp, smoothstep(0.9, 0.999, hillSkin))
            if (onHill > 0) {
              if (ramp > 0) { vx += (latX - vx) * ramp; vz += (latZ - vz) * ramp }
              const surface = terrainSurfaceAt(data, vx, vz) + HOLE_SKIN_LIFT
              terrainNormalAt(data, vx, vz, nScratch, 0)
              if (c.solved) {
                // Square to the slope: moved straight up a cliff, points a few centimetres apart land
                // metres apart and out of order, and the folded triangles leave slits in the hill.
                const by = (surface - y) * nScratch[1] * onHill
                vx += nScratch[0] * by; y += nScratch[1] * by; vz += nScratch[2] * by
              } else y += (surface - y) * onHill
              nX += (nScratch[0] - nX) * onHill; nY += (nScratch[1] - nY) * onHill; nZ += (nScratch[2] - nZ) * onHill
              const invL = 1 / (Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1)
              nX *= invL; nY *= invL; nZ *= invL
              if (onHill > skin) skin = onHill
              vLift[v] = HOLE_SKIN_LIFT * onHill
            }
          }
          vPos[v3] = vx - c.centreX; vPos[v3 + 1] = y; vPos[v3 + 2] = vz - c.centreZ
          vNor[v3] = nX; vNor[v3 + 1] = nY; vNor[v3 + 2] = nZ
          const rawVol = samplePatch(g, g.volcanic, cell, half, world.x, world.z, false)
          vVol[v] = isVolcano ? Math.max(rawVol, 0.85 * (1 - skin)) : rawVol
          vSkin[v] = skin
          vAo[v] = aoBefore(world.x, world.z)
          // The rock round a point keeps the sky off it, in either material alike, fading out with
          // the cave so the mesh ends in the terrain's own light.
          let shade = 1
          if (vOwn && vShade) {
            const near = 1 - smoothstep(4, 9, planDistance(c, s, t))
            if (near > 0) shade = 1 - 0.75 * near * (1 - openAt(field, nx, ny, nz, vox, gx, gy, gz, nX, nY, nZ))
            vAo[v] *= shade
            vShade[v] = shade
            vOwn[v] = smoothstep(0, 1.5, deep)
            // Rock near the pool takes most of what comes off it, and its bed what goes down through it.
            const over = (y - c.solved!.water) / 7
            vLit![v] = smoothstep(1.5, 6, deep) * near * (0.72 - 0.08 * nY) / (1 + over * over)
          }
          // A cavern darkens over its first 16 m past the portal; a shallow shelter over most of its roof,
          // and further, so a 10 m overhang reads as a shadowed recess from across a lake (#762).
          const depth = c.shelter ? smoothstep(-2, Math.max(4, (c.length - c.portal) * 0.6), distIn) : smoothstep(-3, 16, distIn)
          const darkest = c.shelter ? 0.8 : 0.62
          let occ = onFloor ? 1 - darkest * depth : 1 - darkest * depth * (1 - skin)
          if (c.solved) occ = shade * (1 - 0.35 * smoothstep(0, 18, deep) * (1 - skin))
          // The bounce off the sunlit ground in front of each open mouth is strongest at the threshold, so it
          // is full a couple of metres past either portal (#602, #662), not as slowly as the darkening.
          // From the skin as stored (float32): a skin that reads as 1, the hill's own surface, gets none at
          // all, not a float64 remainder such as 2.4e-8 (#705 phase 4 branches put such skins near a mouth).
          const skin32 = Math.fround(skin)
          // In a doorway of the hill's own rock the hill beside it gets none, so it starts past where they part.
          vFill[v] = c.solved ? 0.45 * smoothstep(DOOR_DARK, DOOR_TO + 3, deep) * (1 - skin32) : smoothstep(-3, 2, distIn) * (onFloor ? 1 : 1 - skin32)
          // Keep mouth-sky tinting focused on the recessed portal throat and inner lip rather
          // than staining the sunlit exterior hillside collar (#644, #662, #705).
          // A solved cave's walls are the hill's, under the hill's own light: the tint would mark where they start.
          let mouthVal = c.solved ? 0 : smoothstep(-4.5, 0.5, distIn) * (1 - smoothstep(0.15, 0.7, skin32))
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
          if (volcanicGlow > 0 && skin < 0.5) {
            const depthFactor = smoothstep(c.portal + 4, c.portal + 24, s) * (1 - skin)
            if (depthFactor > 0.001) {
              // Light only from what a driver can see (#724): the floor's fissures glow near the magma pool
              // and only faintly elsewhere, the pool glows and lights the rock round it, and that light falls off
              // within a few metres of the pool and up the walls. Nothing glows evenly across a chamber,
              // and a chamber with no pool has no light on its walls at all.
              const mp = c.magmaPool
              const poolLight = mp ? 1 - smoothstep(mp.radius * 0.7, mp.radius + 7, Math.hypot(world.x - mp.x, world.z - mp.z)) : 0
              if (onFloor) {
                const n1 = 1 - Math.abs(noise3(s * 0.21, 0.4, t * 0.21, c.seed + 7051))
                const n2 = 1 - Math.abs(noise3(s * 0.48 + 7, 1.3, t * 0.48 - 5, c.seed + 7059))
                const crack = Math.pow(Math.max(0, n1), 7) * 1.05 + Math.pow(Math.max(0, n2), 9) * 0.55
                const hearth = mp ? 0.72 * (1 - smoothstep(mp.radius * 0.7, mp.radius + 4.5, Math.hypot(world.x - mp.x, world.z - mp.z))) : 0
                // The glow is stored per vertex on a 1 m floor, which smears noise cracks into broad
                // patches: bright only near a pool, faint embers elsewhere (#724 frames: the whole
                // Volcanic 3 chamber floor read as one orange flood).
                vGlow[v] = Math.min(1.25, volcanicGlow * depthFactor * (crack * (mp ? 0.05 + 0.95 * poolLight : 0.05) + hearth))
              } else if (poolLight > 0) {
                const hAbove = Math.max(0, y - floorY)
                const heightFade = 1 - smoothstep(0.4, Math.min(5, maxVaultH), hAbove)
                vGlow[v] = Math.min(0.85, volcanicGlow * depthFactor * 0.55 * poolLight * heightFade)
              }
            }
          }
          // A real opening hides nothing: its mesh is one welded skin, and what lies under the floor
          // outside a mouth is the ground a wheel drives on (#817).
          if (worldFrame) { /* keep every triangle */ }
          else if (underFloor) under[v] = 1
          // Skin well inside the grid's cells is hidden under them: only a 1.5 m lap is kept.
          else if (hillSkin > 0.999 && coveredAt(world.x + 1.5, world.z + 1.5) && coveredAt(world.x - 1.5, world.z + 1.5)
            && coveredAt(world.x + 1.5, world.z - 1.5) && coveredAt(world.x - 1.5, world.z - 1.5)) under[v] = 1

          vDone++
          if (deadline !== Infinity && vDone >= 1024 && (vCursor & 511) === 511 && performance.now() >= deadline) {
            vCursor++
            return null
          }
        }
        day = null
        stage = 4
        if (deadline !== Infinity && performance.now() >= deadline) return null
      }

      if (stage === 4) {
        // --- Split the volume's triangles: hill skin (terrain material) or rock, and drop the hidden bottom
        const skinTris: number[] = [], rockTris: number[] = []
        /** Rock triangles that are only looked at: the floor inside. Listed last, left out of the collider. */
        const floorTris: number[] = []
        for (let i = 0; i < net.indices.length; i += 3) {
          let a = net.indices[i], b = net.indices[i + 1], d = net.indices[i + 2]
          if (worldFrame) {
            // One skin: the hill inside the zone, the lip, the tunnel. Hill triangles outside the zone
            // are the terrain's to draw. Vertices seated on one lattice point are one vertex, and a
            // triangle that collapses to a line with them is gone.
            if (hillV[a] && hillV[b] && hillV[d]) {
              if (!(closureV[a] && closureV[b] && closureV[d])) continue
              // Three points on the zone's edge can still be the corner of a cell the terrain kept
              // (between two cells it gave up): the triangle is the zone's only if its middle is.
              if (closureV[a] < 2 && closureV[b] < 2 && closureV[d] < 2) {
                const mx = (vPos[a * 3] + vPos[b * 3] + vPos[d * 3]) / 3 + c.centreX
                const mz = (vPos[a * 3 + 2] + vPos[b * 3 + 2] + vPos[d * 3 + 2]) / 3 + c.centreZ
                if (!zone!.changed(Math.floor((mx + half) / cell), Math.floor((mz + half) / cell))) continue
              }
            }
            a = canon[a]; b = canon[b]; d = canon[d]
            if (a === b || b === d || a === d) continue
            if (floorVertex[a] && floorVertex[b] && floorVertex[d]) floorTris.push(a, b, d)
            else rockTris.push(a, b, d)
            continue
          }
          if (under[a] && under[b] && under[d]) continue
          if (vSkin[a] > 0.999 && vSkin[b] > 0.999 && vSkin[d] > 0.999) skinTris.push(a, b, d)
          else if (floorVertex[a] && floorVertex[b] && floorVertex[d]) floorTris.push(a, b, d)
          else rockTris.push(a, b, d)
        }
        if (worldFrame && vL > 1) splitSeamEdges(rockTris, floorTris)
        if (vOwn) easeGround(vNor, vOwn, [rockTris, floorTris], v => hillV[v] === 1 && closureV[v] < 2, vox > 1 ? 1 : GROUND_EASE)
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
            if (isOutlet) {
              const i = iz * gNx + ix, whole = (iz + g.iz0) * data.resolution + ix + g.ix0
              const nextRow = whole + data.resolution
              const changed = Math.max(g.heights[i] - data.heights[whole], g.heights[i + 1] - data.heights[whole + 1],
                g.heights[i + gNx] - data.heights[nextRow], g.heights[i + gNx + 1] - data.heights[nextRow + 1])
              if (changed < UNDERLAP) continue
            }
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
          own: vOwn ? new Float32Array(rockCount) : undefined, shade: vShade ? new Float32Array(rockCount) : undefined,
          lit: vLit ? new Float32Array(rockCount) : undefined,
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
          if (rock.own && vOwn) rock.own[i] = vOwn[v]
          if (rock.shade && vShade) rock.shade[i] = vShade[v]
          if (rock.lit && vLit) rock.lit[i] = vLit[v]
        }

        if (real) {
          // Real terrain openings (#705): the visual ground mesh is the exact cut HoleSkin (1 m
          // bisected lip + 2-cell ring locked to the 4 m perimeter loop) translated into cavern-local
          // coords, drawn through the clipmap's own ground material. Physics uses the chunked terrain
          // trimesh for the skin + this cavern's rock collider (floor included).
          const skin = realHoleSkinFor(data, c)
          const vCount = skin ? skin.positions.length / 3 : 0
          const skinPos = new Float32Array(vCount * 3)
          const skinNor = new Float32Array(vCount * 3)
          const skinVol = new Float32Array(vCount)
          const skinAo = new Float32Array(vCount)
          const skinRoad = new Float32Array(vCount).fill(ROAD_DIST_CAP)
          if (skin && vCount > 0) {
            for (let i = 0; i < vCount; i++) {
              const i3 = i * 3
              const wx = skin.positions[i3], wy = skin.positions[i3 + 1], wz = skin.positions[i3 + 2]
              // Lock outer canonical loop vertices to exact 0.000 m terrain height; give interior skin
              // vertices a 2 cm visual lift to prevent coplanar depth fighting if a coarser clipmap ring
              // keeps outer-ring vertices unsunk at distance (collider keeps exact un-offset heights).
              const lift = skin.boundaryVertices[i] ? 0 : HOLE_SKIN_LIFT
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
          const realGround: CavernGroundMesh = {
            positions: skinPos,
            normals: skinNor,
            volcanic: skinVol,
            road: skinRoad,
            ao: skinAo,
            indices: skin ? skin.indices.slice() : new Uint32Array(0),
          }
          assertFiniteArrays(realGround.positions, realGround.normals, rock.positions, rock.normals, rock.glow)
          // Physics stands on the surface itself: without the drawn mesh's lift, as the ring's collider is.
          const colliderVertices = rock.positions.slice()
          if (worldFrame) for (let i = 0; i < rockCount; i++) colliderVertices[i * 3 + 1] -= vLift[rockPart.order[i]]
          stage = 5
          result = {
            ground: realGround,
            rock,
            collider: { vertices: colliderVertices, indices: rock.indices.slice() },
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

/** How often the open ground by a solved cave's door takes its neighbours' slope into its own, at 1 m. */
const GROUND_EASE = 3

/**
 * Ease the slope the open ground by a door is drawn with from triangle to triangle (#819). Where the ground
 * the water wore flat meets a fold of the old hill the two part along a crease, and turf changed to cliff
 * along it in one straight line. Only the light and the ground's kind change: no vertex moves, the hill's
 * edge keeps the terrain's own normals, and walls, brow and everything in under the roof keep theirs.
 */
function easeGround(normals: Float32Array, own: Float32Array, lists: readonly number[][], held: (v: number) => boolean, times: number): void {
  const open = (v: number) => own[v] < 0.01 && normals[v * 3 + 1] > 0.35
  const sum = new Float32Array(normals.length)
  for (let k = 0; k < times; k++) {
    sum.fill(0)
    for (const tris of lists) for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i], b = tris[i + 1], d = tris[i + 2]
      if (!open(a) || !open(b) || !open(d)) continue
      for (let e = 0; e < 3; e++) {
        const all = normals[a * 3 + e] + normals[b * 3 + e] + normals[d * 3 + e]
        sum[a * 3 + e] += all; sum[b * 3 + e] += all; sum[d * 3 + e] += all
      }
    }
    for (let v = 0; v < own.length; v++) {
      const x = sum[v * 3], y = sum[v * 3 + 1], z = sum[v * 3 + 2]
      if (y === 0 || held(v)) continue
      const inv = 1 / Math.sqrt(x * x + y * y + z * z)
      normals[v * 3] = x * inv; normals[v * 3 + 1] = y * inv; normals[v * 3 + 2] = z * inv
    }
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
