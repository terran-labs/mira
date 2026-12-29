/**
 * The cave a headlight shines in (#1227). A cavern cut as a real hole (realHoles.ts) keeps its hill
 * whole over it, so at one (x, z) there are two grounds: the hill's surface, which every height
 * lookup by place alone answers, and the cave's floor tens of metres below. A lamp in the cave asked
 * for the ground ahead of it, got the hill above it, and lit nothing: its pool was laid on the hill
 * and its beam, already under "the ground", had no length.
 *
 * One answer for whatever a lamp's light lands on (vehicles/effects/pools.ts and the beams): the
 * floor, how much of the light gets there, and where the mouth is cut out of the hill. Both change
 * smoothly as a lamp drives through the mouth, so nothing jumps there.
 *
 * Caverns whose floor is the height grid itself (sea caves, magma chambers) have one
 * ground and need none of this. Plain numbers, no renderer; a query allocates nothing.
 */
import type { BufferGeometry } from 'three/webgpu'
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../generate'
import { FLOOR_LIFT, centreline, floorAt, planDistance, rockField, toLocal, toWorld, type CavernPlacement, type RockSample } from './cavernShape'
import { realHoleState, surfaceField, terrainSurfaceAt } from './realHoles'
import { ICE_EDGE_FAR } from '../lampIce'
import { LOOK_ALPINE, alpineRevision } from '../settings'
import { SIERRA_ROCK } from '../rockCover'
import { smoothstep } from '../noise'

/** The cave a lamp is in or shines into, for one lamp until the next `find`. */
export interface LampCave {
  /** True when the lamp is too deep in for its light to reach a mouth: only the floor can be lit. */
  readonly sealed: boolean
  /** Vertical fade width (m) for the local outside hill sheet at this mouth, scaled by approach slope so steep banks and gentle roads both roll off smoothly over ~1.15 m horizontally (#1254). */
  readonly mouthSoft: number
  /** The cave's floor as drawn, carried on level past its walls, where the rock hides it. */
  readonly floorAt: (x: number, z: number) => number
  /** Share of the lamp's light that gets to the floor, 0 to 1: all of it from inside, what the mouth lets through from outside. */
  readonly floorShare: (x: number, z: number) => number
  /** Share of the lamp's light that passes through the mouth opening (0 to 1), without the binary floor-above-hill cutoff (#1254). */
  readonly mouthShare: (x: number, z: number) => number
  /** The same for a place whose `placeAt` is known already. */
  readonly mouthShareAt: (s: number, t: number, floor: number) => number
  /** A place in the cave's own axes, and the floor there: it stays the same for as long as the cave does. */
  readonly placeAt: (x: number, z: number, out: { s: number; t: number; floor: number }) => void
  /** Share of the hill's own surface that is there to be lit: 0 where the mouth is cut out of it. */
  readonly groundShare: (x: number, z: number) => number
  /**
   * Continuous signed distance (m) to the hill's mouth cut (#1254): positive on solid ground
   * outside the opening, zero on the exact HoleSkin cut contour, negative inside the opening.
   * Returns ICE_EDGE_FAR well away from the mouth cut.
   */
  readonly groundEdge: (x: number, z: number) => number
  /**
   * Continuous signed distance (m) inside the cave floor cover (#1254): hill minus floor near the
   * mouth (positive inside where the hill covers the floor, zero on the mouth threshold, negative
   * outside where the hill drops below floor level). Returns ICE_EDGE_FAR deep between the mouths.
   */
  readonly floorEdge: (x: number, z: number) => number
  /**
   * The rock of this cave's mouths as drawn in the outdoor ground's material, floor and walls, whose shader has no
   * light of the lamps (#1028): the patch of light covers it. Null when none is on screen.
   */
  readonly mouthRock: BufferGeometry | null
  /** Where `mouthRock`'s own zero lies, on the lamp's side of the wrapping world. */
  readonly mouthRockX: number
  readonly mouthRockZ: number
  /** Open ground before the mouth nearest the lamp: the floor of the mouth's rock is drawn with that ground, its walls with rock. */
  readonly frontX: number
  readonly frontZ: number
  /** Exposed stone on the sloping bank, which can still drive like grass. */
  readonly bankRock: number
  /** How far the lamp has crossed under the hill at the nearer mouth, from zero to one. */
  readonly underHill: number
  /** The one ground a beam along the lamp's axis meets at a place: the floor, or `hill` where the light is still outside. */
  readonly beamGround: (x: number, z: number, hill: number) => number
}

/** Metres over which light fades out at the edge of a mouth it shines through. */
const MOUTH_EDGE = 2
/** Further than this from a cavern's outline its mouth cuts nothing out of the hill. */
const CUT_REACH = 3
/** Extra margin around CUT_REACH so every 4 m pool cell straddling a mouth evaluates the continuous signed edge. */
const CUT_EDGE_MARGIN = 8
/**
 * Smooth-min rounding width (m) used by `rockField` (`smoothMin(hill, cavity, 1.4)`): on a real-hole
 * hill surface (`hill = 0`), the opening cut `surfaceField < 0` occurs iff `cavity < 1.4` and `h > floor`.
 */
const REAL_HOLE_BEVEL = 1.4
/** Metres before the start of a passage's own cut at which the ground is still the open country's. */
const FRONT = 2
/** Synthetic hill overburden (m) passed to `rockField` to read the unclipped `cavity` signed distance. */
const CAVITY_OVERBURDEN = 12

const at = { s: 0, t: 0 }
const lipPt = { x: 0, z: 0 }
const rockSample: RockSample = { value: 0, skin: 0 }
/** Target horizontal distance (m) over which the local outside pool rolls off into a cave mouth (#1254). */
const MOUTH_SOFT_HORIZ = 0.85
const MOUTH_SOFT_MIN = 0.20
const MOUTH_SOFT_MAX = 0.85

export class LampCaves implements LampCave {
  sealed = false
  mouthSoft = MOUTH_SOFT_MIN
  mouthRock: BufferGeometry | null = null
  mouthRockX = 0
  mouthRockZ = 0
  frontX = 0
  frontZ = 0
  bankRock = 0
  underHill = 0
  private cave: CavernPlacement | null = null
  /** Added to a world position near the lamp to put it in the cavern's own copy of the wrapping world. */
  private shiftX = 0
  private shiftZ = 0
  private inside = false
  private lampS = 0
  private lampT = 0
  private lampY = 0
  /** Along the axis, where the hill surely covers the floor. */
  private coverFrom = 0
  private coverTo = 0
  /** The mouth an outside lamp faces: where along the axis, which way in, its middle, half width and top. */
  private mouthS = 0
  private inward = 1
  private mouthT = 0
  private mouthHalf = 0
  private mouthTop = 0

  /** `world.data` is read on each query: a new world replaces it. */
  constructor(private readonly world: { readonly data: TerrainData; mouthRock?(c: CavernPlacement): BufferGeometry | null }) {}

  /**
   * The cave a lamp at (x, y, z) is in or in the cut before, or whose mouth it faces along (dirX, dirZ) within `reach`
   * metres; null for every other lamp, which has one ground under it. The answer is this same object.
   */
  find(x: number, y: number, z: number, dirX: number, dirZ: number, reach: number): LampCave | null {
    const data = this.world.data, caverns = data.caverns, state = realHoleState(data)
    if (!state || !caverns || !Number.isFinite(x + y + z + dirX + dirZ + reach)) return null
    let nearest = Infinity
    for (const i of state.caverns) {
      const c = caverns[i]
      const dx = wrapDelta(x, c.centreX, data.size), dz = wrapDelta(z, c.centreZ, data.size)
      const far = c.clearRadius + reach
      if (dx * dx + dz * dz > far * far) continue
      const wx = c.centreX - dx, wz = c.centreZ - dz
      toLocal(c, wx, wz, at)
      const s = at.s, t = at.t
      const exit = c.through ? c.exitPortal ?? c.length : Infinity
      if (s >= c.portal && s <= exit) {
        // Between the mouths: in the passage under the hill, or on the hill over it.
        if (planDistance(c, s, t) > 1 || y < floorAt(c, s) - 1 || y >= terrainSurfaceAt(data, wx, wz)) continue
        this.take(c, wx - x, wz - z, s, t, y)
        this.inside = true
        const dirAlong = dirX * c.dirX + dirZ * c.dirZ
        const reachesEntry = s - c.portal <= reach && !(dirAlong > 0.6 && s - c.portal > 8)
        const reachesExit = exit - s <= reach && !(dirAlong < -0.6 && exit - s > 8)
        this.sealed = !reachesEntry && !reachesExit
        return this
      }
      const mouthS = s < c.portal ? c.portal : exit
      const mouthT = centreline(c, mouthS)
      const toS = mouthS - s, toT = mouthT - t
      const away = Math.hypot(toS, toT)
      if (away > reach || away >= nearest) continue
      // Facing away from before the cut that leads to the mouth, nothing it lights is the cave's. (The lamp's
      // direction is taken in the cavern's own axes.)
      const inCut = s < c.portal ? s > -c.apron - c.tunnelHalf : s < c.length + (c.exitApron ?? c.apron) + c.tunnelHalf
      if (!inCut && (dirX * c.dirX + dirZ * c.dirZ) * toS + (dirZ * c.dirX - dirX * c.dirZ) * toT <= 0) continue
      nearest = away
      this.take(c, wx - x, wz - z, s, t, y)
      this.inside = false
      this.sealed = false
      this.mouthS = mouthS
      this.inward = s < c.portal ? 1 : -1
      this.mouthT = mouthT
      this.mouthHalf = c.tunnelHalf
      this.mouthTop = floorAt(c, mouthS) + c.tunnelHeight
    }
    return nearest < Infinity ? this : null
  }

  private take(c: CavernPlacement, shiftX: number, shiftZ: number, s: number, t: number, y: number): void {
    this.cave = c
    this.shiftX = shiftX; this.shiftZ = shiftZ
    this.lampS = s; this.lampT = t; this.lampY = y
    this.placeX = NaN
    this.mouthRock = this.world.mouthRock?.(c) ?? null
    this.mouthRockX = c.centreX - shiftX; this.mouthRockZ = c.centreZ - shiftZ
    // A cell in from each mouth the hill's cover no longer needs checking.
    this.coverFrom = c.portal + this.world.data.cell
    this.coverTo = c.through ? (c.exitPortal ?? c.length) - this.world.data.cell : Infinity
    // Estimate the terrain slope at the nearest mouth's floor threshold so vertical `groundEdge`
    // translates into ~MOUTH_SOFT_HORIZ metres of horizontal roll-off on both steep banks and flat roads (#1254).
    const nearExit = c.through && c.exitPortal !== undefined && Math.abs(s - c.exitPortal) < Math.abs(s - c.portal)
    const refS = nearExit ? c.exitPortal! : c.portal
    const inward = nearExit ? -1 : 1
    this.underHill = smoothstep(0, this.world.data.cell, (s - refS) * inward)
    const front = nearExit ? c.length + FRONT : -FRONT
    toWorld(c, front, centreline(c, front), lipPt)
    this.frontX = lipPt.x - shiftX; this.frontZ = lipPt.z - shiftZ
    let slope = 0.5
    for (let d = 0; d <= 6; d += 0.5) {
      const ps = refS - inward * d
      toWorld(c, ps, centreline(c, ps), lipPt)
      const h = terrainSurfaceAt(this.world.data, lipPt.x, lipPt.z)
      if (h <= floorAt(c, ps) + FLOOR_LIFT + 0.15) {
        const hx = terrainSurfaceAt(this.world.data, lipPt.x + 0.5, lipPt.z) - terrainSurfaceAt(this.world.data, lipPt.x - 0.5, lipPt.z)
        const hz = terrainSurfaceAt(this.world.data, lipPt.x, lipPt.z + 0.5) - terrainSurfaceAt(this.world.data, lipPt.x, lipPt.z - 0.5)
        slope = Math.hypot(hx, hz)
        break
      }
    }
    const soft = slope * MOUTH_SOFT_HORIZ
    const settings = this.world.data.settings
    this.bankRock = settings.look === LOOK_ALPINE && alpineRevision(settings) >= 1
      ? smoothstep(SIERRA_ROCK.slopeLo, SIERRA_ROCK.slopeHi, 1 - 1 / Math.hypot(1, slope)) : 0
    this.mouthSoft = soft < MOUTH_SOFT_MIN ? MOUTH_SOFT_MIN : soft > MOUTH_SOFT_MAX ? MOUTH_SOFT_MAX : soft
  }

  /** The last place asked about, in the cavern's own axes, and its floor: a patch asks for each corner's height, then its share. */
  private placeX = NaN
  private placeZ = NaN
  private s = 0
  private t = 0
  private floor = 0
  private place(x: number, z: number): void {
    if (x === this.placeX && z === this.placeZ) return
    this.placeX = x; this.placeZ = z
    toLocal(this.cave!, x + this.shiftX, z + this.shiftZ, at)
    this.s = at.s; this.t = at.t
    this.floor = floorAt(this.cave!, at.s) + FLOOR_LIFT
  }

  readonly floorAt = (x: number, z: number): number => {
    this.place(x, z)
    return this.floor
  }

  readonly placeAt = (x: number, z: number, out: { s: number; t: number; floor: number }): void => {
    this.place(x, z)
    out.s = this.s; out.t = this.t; out.floor = this.floor
  }

  readonly mouthShare = (x: number, z: number): number => {
    if (this.inside) return 1
    this.place(x, z)
    return this.mouthShareAt(this.s, this.t, this.floor)
  }

  readonly mouthShareAt = (s: number, t: number, floor: number): number => {
    const past = (s - this.mouthS) * this.inward
    if (this.inside || past <= 0) return 1
    // From outside, light reaches the floor only where its line passes through the mouth.
    const k = (this.mouthS - this.lampS) / (s - this.lampS)
    const side = Math.abs(this.lampT + (t - this.lampT) * k - this.mouthT) - this.mouthHalf
    const over = this.lampY + (floor - this.lampY) * k - this.mouthTop
    const e = Math.max(side, over) / MOUTH_EDGE
    if (e <= 0) return 1
    if (e >= 1) return 0
    return 1 - e * e * (3 - 2 * e)
  }

  readonly floorShare = (x: number, z: number): number => {
    this.place(x, z)
    const s = this.s, floor = this.floor
    // In front of a mouth the hill falls away under the floor's level: that ground is the hill's own.
    // Between the mouths the hill stands over the whole floor.
    if ((s < this.coverFrom || s > this.coverTo) && floor > terrainSurfaceAt(this.world.data, x + this.shiftX, z + this.shiftZ)) return 0
    return this.mouthShare(x, z)
  }

  readonly floorEdge = (x: number, z: number): number => {
    this.place(x, z)
    const s = this.s
    if (s >= this.coverFrom && s <= this.coverTo) return ICE_EDGE_FAR
    const dOver = terrainSurfaceAt(this.world.data, x + this.shiftX, z + this.shiftZ) - this.floor
    const dPlan = -planDistance(this.cave!, s, this.t)
    return dOver < dPlan ? dOver : dPlan
  }

  readonly groundShare = (x: number, z: number): number => {
    this.place(x, z)
    const c = this.cave!, data = this.world.data, wx = x + this.shiftX, wz = z + this.shiftZ
    // Only a mouth opens the hill: before the cut begins it is whole, and past it stands well over the cave's roof.
    if (this.s < -c.apron - c.tunnelHalf - CUT_REACH) return 1
    const roof = this.floor + Math.max(c.tunnelHeight, c.chamberHeight) + CUT_REACH
    if (terrainSurfaceAt(data, wx, wz) > roof || planDistance(c, this.s, this.t) > CUT_REACH) return 1
    return surfaceField(data, c, wx, wz) < 0 ? 0 : 1
  }

  readonly groundEdge = (x: number, z: number): number => {
    this.place(x, z)
    const c = this.cave!, data = this.world.data, wx = x + this.shiftX, wz = z + this.shiftZ
    if (this.s < -c.apron - c.tunnelHalf - CUT_REACH - CUT_EDGE_MARGIN) return ICE_EDGE_FAR
    if (planDistance(c, this.s, this.t) > CUT_REACH + CUT_EDGE_MARGIN) return ICE_EDGE_FAR
    const h = terrainSurfaceAt(data, wx, wz)
    const dFloor = this.floor - h
    const roof = this.floor + Math.max(c.tunnelHeight, c.chamberHeight) + CUT_REACH + CUT_EDGE_MARGIN
    if (h > roof) return ICE_EDGE_FAR
    // Evaluate cavity signed distance without hill clipping: HoleSkin opens iff h > floor AND cavity < REAL_HOLE_BEVEL.
    const dWall = rockField(c, this.s, this.t, h, h + CAVITY_OVERBURDEN, rockSample).value - REAL_HOLE_BEVEL
    // Exact signed distance to the HoleSkin mouth cut contour: positive on solid ground (h <= floor
    // or cavity >= REAL_HOLE_BEVEL), zero on both the floor threshold and the arch brow, negative inside.
    return dFloor > dWall ? dFloor : dWall
  }

  readonly beamGround = (x: number, z: number, hill: number): number => {
    if (this.floorShare(x, z) < 0.5) return hill
    // In front of the mouth the hill still stands beside the cut.
    const outside = !this.inside && (this.s - this.mouthS) * this.inward <= 0
    return outside && this.groundShare(x, z) > 0 ? hill : this.floor
  }
}
