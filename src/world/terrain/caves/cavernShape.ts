/**
 * The shape of a hillside cavern, as plain functions of position: its plan outline (used to
 * carve the ground and to clear scenery) and its rock field (used to mesh it).
 *
 * A cavern is a tunnel that runs into a hill from a mouth on the slope, bends, and opens into
 * a domed chamber with one rock pillar. Local coordinates: `s` metres into the hill along the
 * tunnel's axis from the mouth, `t` metres across it.
 *
 * Pure TypeScript, deterministic (see ../noise.ts), shared by the terrain pass and the mesher.
 */
import { smoothstep } from '../noise'
import { fbm3, noise3, smoothMax, smoothMin } from './field'

/** A rectangle of the height grid as it was before the cavern was carved into it. */
export interface GroundPatch {
  /** Grid index of the patch's first sample, and its size in samples. */
  ix0: number
  iz0: number
  nx: number
  nz: number
  /** Pre-carve heights and volcanic mask, row major: `[(iz - iz0) * nx + (ix - ix0)]`. */
  heights: Float32Array
  volcanic: Float32Array
}

export interface CavernPlacement {
  /** The mouth: where the tunnel's axis meets the slope, in canonical tile metres. */
  x: number
  z: number
  /** Floor height at the mouth. The floor falls gently from here into the hill. */
  y: number
  /** Unit vector into the hill, along the tunnel. */
  dirX: number
  dirZ: number
  /** Metres from the mouth to the chamber's centre. */
  length: number
  /** Sideways shift of the tunnel by the time it reaches the chamber: the bend. */
  bend: number
  /** Tunnel half-width and crown height above its floor. */
  tunnelHalf: number
  tunnelHeight: number
  /** Chamber radii along and across the axis, and its crown height. */
  chamberLong: number
  chamberWide: number
  chamberHeight: number
  /** How far the cut runs out in front of the mouth. */
  apron: number
  /** Distance along the axis where the hill first covers the tunnel's crown: the portal. */
  portal: number
  /** Centre and radius of everything the cavern touches, for clearing scenery. */
  centreX: number
  centreZ: number
  clearRadius: number
  seed: number
  /** Inward grade for the one spring-outlet prototype, rising toward its headwater. */
  outletPilot?: true
  /** The ground as it was before the carve, under and around the cavern. */
  ground: GroundPatch
}

/** Outside this plan distance from the cavity the ground is untouched. */
export const CAVERN_REACH = 26
/** The floor is cut level this far past the cavity's outline, so no ground cell shows inside the walls. */
export const FLOOR_MARGIN = 7
/** The carved pit's sides rise back toward the surface between FLOOR_MARGIN and here. */
export const PIT_EDGE = 14
/** In front of the portal the cavity's bottom lies this far under the ground, out of sight. */
export const UNDER_FLOOR = 1.2
/** Inside, the rock's own floor lies this far over the driven one and is what is seen. */
export const FLOOR_LIFT = 0.06

/**
 * How far the hill's surface is sunk where the hill is no higher than the cavern's floor: there
 * is nothing to roof over there, so the surface is put under the untouched ground, out of sight.
 * `burial` is the uncarved ground's height above the floor.
 */
export function openGroundSink(burial: number): number {
  return 2.5 * (1 - smoothstep(0.15, 1, burial))
}

/** Depth of the cavity's bottom under the driven floor at `s`: hidden in front, a seen floor inside. */
function bottomAt(c: CavernPlacement, s: number): number {
  return -FLOOR_LIFT + (UNDER_FLOOR + FLOOR_LIFT) * smoothstep(c.portal + 2, c.portal - 4, s)
}
/** Rock kept between the highest crown and the top of the meshed volume. */
export const VOLUME_HEADROOM = 12

/** Local coordinates of a world position: `s` into the hill, `t` across. */
export function toLocal(c: CavernPlacement, x: number, z: number, out: { s: number; t: number }): { s: number; t: number } {
  const dx = x - c.x, dz = z - c.z
  out.s = dx * c.dirX + dz * c.dirZ
  out.t = -dx * c.dirZ + dz * c.dirX
  return out
}

/** World position of local coordinates. */
export function toWorld(c: CavernPlacement, s: number, t: number, out: { x: number; z: number }): { x: number; z: number } {
  out.x = c.x + s * c.dirX - t * c.dirZ
  out.z = c.z + s * c.dirZ + t * c.dirX
  return out
}

/** Sideways position of the tunnel's centreline at `s`. */
export function centreline(c: CavernPlacement, s: number): number {
  return c.bend * smoothstep(c.length * 0.2, c.length * 0.9, s)
}

/** The driven floor's height at `s`: a 2 per cent fall into the hill, level inside the chamber. */
export function floorAt(c: CavernPlacement, s: number): number {
  // Round both grade changes over 16 m. On a 4 m grid even a diagonal
  // triangle then interpolates the floor to within a centimetre.
  const halfBlend = 8
  const roundedRise = (distance: number) => {
    if (distance <= -halfBlend) return 0
    if (distance >= halfBlend) return distance
    return (distance + halfBlend) ** 2 / (4 * halfBlend)
  }
  const along = roundedRise(s) - roundedRise(s - c.length)
  return c.y + (c.outletPilot ? 0.025 : -0.02) * along
}

/** Tunnel half-width at `s`: flared a quarter wider at the mouth. */
function tunnelHalfAt(c: CavernPlacement, s: number): number {
  const bankClearance = c.outletPilot ? 1.25 * smoothstep(-5, -1, s) * (1 - smoothstep(2, 8, s)) : 0
  return c.tunnelHalf * (1 + 0.25 * smoothstep(10, -4, s)) + bankClearance
}

/**
 * Plan distance to the cavity's outline in metres: negative inside the tunnel or chamber,
 * positive outside. Without the rock's relief, so it is cheap and smooth.
 */
export function planDistance(c: CavernPlacement, s: number, t: number): number {
  const sc = s < -c.apron ? -c.apron : s > c.length ? c.length : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  const tube = Math.sqrt(ds * ds + dt * dt) - tunnelHalfAt(c, sc)
  const es = (s - c.length) / c.chamberLong, et = (t - c.bend) / c.chamberWide
  const chamber = (Math.sqrt(es * es + et * et) - 1) * Math.min(c.chamberLong, c.chamberWide)
  return tube < chamber ? tube : chamber
}

/** Height of the pre-carve ground at a world position, on the collider's own triangles. */
export function groundBefore(c: CavernPlacement, cell: number, half: number, x: number, z: number): number {
  return samplePatch(c.ground, c.ground.heights, cell, half, x, z, true)
}

/** Read a patch layer at a world position: on the collider's triangles, or bilinear. Clamped to the patch. */
export function samplePatch(g: GroundPatch, layer: Float32Array, cell: number, half: number, x: number, z: number, triangles: boolean): number {
  let gx = (x + half) / cell - g.ix0
  let gz = (z + half) / cell - g.iz0
  gx = gx < 0 ? 0 : gx > g.nx - 1.0001 ? g.nx - 1.0001 : gx
  gz = gz < 0 ? 0 : gz > g.nz - 1.0001 ? g.nz - 1.0001 : gz
  const ix = Math.floor(gx), iz = Math.floor(gz)
  const fx = gx - ix, fz = gz - iz
  const i = iz * g.nx + ix
  const h00 = layer[i], h10 = layer[i + 1], h01 = layer[i + g.nx], h11 = layer[i + g.nx + 1]
  if (!triangles) {
    const a = h00 + (h10 - h00) * fx, b = h01 + (h11 - h01) * fx
    return a + (b - a) * fz
  }
  // The same anti-diagonal split as HeightSampler.heightAt and the Rapier heightfield.
  return fx + fz <= 1
    ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
    : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
}

/** What the rock field found at a point, for shading: see `rockField`. */
export interface RockSample {
  /** The field: positive in rock, negative in air, metres near the surface. */
  value: number
  /** 1 where the surface here is the hill's own skin, 0 where it is cave wall, lip or pillar. */
  skin: number
}

/**
 * The rock field at a world position. `ground` is the hill's surface height there (already
 * lowered wherever the caller wants the skin to dive under the terrain). The hill, thickened
 * by a collar of rock round the portal, with the tunnel, chamber and their relief cut out and
 * a pillar left standing: every join is rounded, so the surface has no crease anywhere.
 */
export function rockField(c: CavernPlacement, s: number, t: number, y: number, ground: number, out: RockSample): RockSample {
  const hill = ground - y
  // High in the air nothing below can reach the surface.
  if (hill < -6) { out.value = hill; out.skin = 0; return out }

  // Tunnel: an arch on the floor, with upright walls below floor level and round ends.
  const sc = s < -c.apron ? -c.apron : s > c.length ? c.length : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  const across = Math.sqrt(ds * ds + dt * dt)
  const half = tunnelHalfAt(c, sc)
  const floor = floorAt(c, sc)
  let tube: number
  const tubeBase = floor - bottomAt(c, sc)
  if (y >= tubeBase) {
    const ea = across / half, ey = (y - tubeBase) / (c.tunnelHeight + floor - tubeBase)
    tube = (Math.sqrt(ea * ea + ey * ey) - 1) * Math.min(half, c.tunnelHeight)
  } else tube = across - half

  // Chamber: half an ellipsoid on the floor.
  // On the tunnel's own floor line, so the two floors are one plane where they meet.
  const chamberFloor = floor
  const es = (s - c.length) / c.chamberLong, et = (t - c.bend) / c.chamberWide
  const plan2 = es * es + et * et
  const planScale = Math.min(c.chamberLong, c.chamberWide)
  let chamber: number
  if (y >= chamberFloor + FLOOR_LIFT) {
    const ey = (y - chamberFloor - FLOOR_LIFT) / c.chamberHeight
    chamber = (Math.sqrt(plan2 + ey * ey) - 1) * Math.min(planScale, c.chamberHeight)
  } else chamber = (Math.sqrt(plan2) - 1) * planScale

  // One floor under both, cut after they are joined: rounding two floors together would dig a
  // trench across the chamber's doorway.
  let cavity = smoothMin(tube, chamber, 3)
  const under = tubeBase - y
  if (under > cavity) cavity = under
  // Deep in the rock the surface is out of reach: skip the relief.
  if (cavity > 6 && hill > 6) { out.value = cavity < hill ? cavity : hill; out.skin = 0; return out }
  // Relief: broad scallops and hand-sized pitting, the same field for walls and roof. Only
  // where it can move the surface: it is most of the cost of a sample.
  // It fades out at the floor, which stays the level plane the wheels are on.
  const lift = smoothstep(0.2, 2.6, y - floor)
  if (lift > 0 && cavity < 4.5 && cavity > -4.5) cavity += lift * ( 1.15 * fbm3(s * 0.085, y * 0.11, t * 0.085, c.seed, 3) + 0.3 * noise3(s * 0.31, y * 0.31, t * 0.31, c.seed + 977))

  // A pillar left standing in the chamber, flared into floor and roof.
  const ps = s - (c.length + c.chamberLong * 0.22), pt = t - (c.bend - Math.sign(c.bend || 1) * c.chamberWide * 0.3)
  const pr2 = ps * ps + pt * pt
  if (pr2 < 81) {
    const pr = Math.sqrt(pr2)
    let pu = (y - chamberFloor) / c.chamberHeight
    pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
    const flare = (2 * pu - 1) * (2 * pu - 1)
    const pillar = 1.9 + 2.6 * flare * flare + 0.5 * noise3(s * 0.2, y * 0.16, t * 0.2, c.seed + 311) - pr
    cavity = smoothMax(cavity, pillar, 2)
  }

  // The collar: a band of rock round the tunnel where it leaves the hill, the portal's brow.
  const band = c.outletPilot ? -4 : 2.2 - Math.abs(s - (c.portal - 1.5)) * 0.75
  const shell = 2.1 - Math.abs(tube)
  let collar = shell < band ? shell : band
  if (y < floor - 0.5) collar = -4
  const body = smoothMax(hill, collar, 3)

  out.value = smoothMin(body, cavity, 1.4)
  // Skin where neither the cavity nor the collar is near the surface.
  // (measured, for the collar, by how far the join still holds the rock off the hill).
  out.skin = smoothstep(0.4, 2.2, cavity - hill) * (1 - smoothstep(0.03, 0.5, body - hill))
  return out
}

/**
 * Sample an entire vertical voxel column of `rockField` at fixed `(s, t)`, hoisting all
 * column-invariant geometry (centreline, floor, tunnel/chamber plan terms, pillar distance,
 * portal collar band) out of the `y` loop and skipping unused `skin` smoothsteps.
 */
export function rockFieldColumn(
  c: CavernPlacement, s: number, t: number, y0: number, voxel: number, ny: number,
  ground: number, out: Float32Array, start: number, stride: number,
): void {
  const sc = s < -c.apron ? -c.apron : s > c.length ? c.length : s
  const ds = s - sc
  const dt = t - centreline(c, sc)
  const across = Math.sqrt(ds * ds + dt * dt)
  const half = tunnelHalfAt(c, sc)
  const floor = floorAt(c, sc)
  const tubeBase = floor - bottomAt(c, sc)
  const ea = across / half
  const ea2 = ea * ea
  const invTubeH = 1 / (c.tunnelHeight + floor - tubeBase)
  const tubeScale = Math.min(half, c.tunnelHeight)
  const tubeBelow = across - half
  const es = (s - c.length) / c.chamberLong, et = (t - c.bend) / c.chamberWide
  const plan2 = es * es + et * et
  const planScale = Math.min(c.chamberLong, c.chamberWide)
  const chamberScale = Math.min(planScale, c.chamberHeight)
  const chamberBelow = (Math.sqrt(plan2) - 1) * planScale
  const chamberFloorTop = floor + FLOOR_LIFT
  const invChamberH = 1 / c.chamberHeight
  const ps = s - (c.length + c.chamberLong * 0.22), pt = t - (c.bend - Math.sign(c.bend || 1) * c.chamberWide * 0.3)
  const pr2 = ps * ps + pt * pt
  const nearPillar = pr2 < 81
  const pr = nearPillar ? Math.sqrt(pr2) : 0
  const band = c.outletPilot ? -4 : 2.2 - Math.abs(s - (c.portal - 1.5)) * 0.75
  const floorLow = floor - 0.5
  const s085 = s * 0.085, t085 = t * 0.085
  const s31 = s * 0.31, t31 = t * 0.31
  const s20 = s * 0.2, t20 = t * 0.2

  const floorRelief = floor + 0.2
  let fi = start
  for (let j = 0; j < ny; j++, fi += stride) {
    const y = y0 + j * voxel
    const hill = ground - y
    if (hill < -6) {
      // y increases monotonically with j, so every remaining voxel above this height also has hill < -6.
      for (; j < ny; j++, fi += stride) out[fi] = ground - (y0 + j * voxel)
      break
    }
    let tube: number
    if (y >= tubeBase) {
      const ey = (y - tubeBase) * invTubeH
      tube = (Math.sqrt(ea2 + ey * ey) - 1) * tubeScale
    } else tube = tubeBelow
    let chamber: number
    if (y >= chamberFloorTop) {
      const ey = (y - chamberFloorTop) * invChamberH
      chamber = (Math.sqrt(plan2 + ey * ey) - 1) * chamberScale
    } else chamber = chamberBelow
    let cavity = smoothMin(tube, chamber, 3)
    const under = tubeBase - y
    if (under > cavity) cavity = under
    if (cavity > 6 && hill > 6) { out[fi] = cavity < hill ? cavity : hill; continue }
    if (y > floorRelief && cavity < 4.5 && cavity > -4.5) {
      const lift = smoothstep(0.2, 2.6, y - floor)
      cavity += lift * (1.15 * fbm3(s085, y * 0.11, t085, c.seed, 3) + 0.3 * noise3(s31, y * 0.31, t31, c.seed + 977))
    }
    if (nearPillar) {
      let pu = (y - floor) * invChamberH
      pu = pu < -0.1 ? -0.1 : pu > 1.1 ? 1.1 : pu
      const flare = (2 * pu - 1) * (2 * pu - 1)
      const pillar = 1.9 + 2.6 * flare * flare + 0.5 * noise3(s20, y * 0.16, t20, c.seed + 311) - pr
      cavity = smoothMax(cavity, pillar, 2)
    }
    let collar = -4
    if (y >= floorLow) {
      const shell = 2.1 - Math.abs(tube)
      collar = shell < band ? shell : band
    }
    const body = smoothMax(hill, collar, 3)
    out[fi] = smoothMin(body, cavity, 1.4)
  }
}
