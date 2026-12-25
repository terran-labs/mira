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
 * Caverns whose floor is the height grid itself (sea caves, magma chambers) have one ground and need none
 * of this. A spring cave cut from its hill's own rock (#819) is no bore with a level floor and a mouth
 * across its axis: its floor, and whether light gets there, are read from the rock itself.
 * Plain numbers, no renderer; a query allocates nothing.
 */
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../generate'
import { FLOOR_LIFT, centreline, floorAt, planDistance, toLocal, type CavernPlacement } from './cavernShape'
import { realHoleState, surfaceField, terrainSurfaceAt } from './realHoles'
import { solvedFloorAt, solvedRockAt } from './springSolve'

/** The cave a lamp is in or shines into, for one lamp until the next `find`. */
export interface LampCave {
  /** True when the lamp is too deep in for its light to reach a mouth: only the floor can be lit. */
  readonly sealed: boolean
  /** The cave's floor as drawn, carried on level past its walls, where the rock hides it. */
  readonly floorAt: (x: number, z: number) => number
  /** Share of the lamp's light that gets to the floor, 0 to 1: all of it from inside, what the mouth lets through from outside. */
  readonly floorShare: (x: number, z: number) => number
  /** Share of the hill's own surface that is there to be lit: 0 where the mouth is cut out of it. */
  readonly groundShare: (x: number, z: number) => number
  /** The one ground a beam along the lamp's axis meets at a place: the floor, or `hill` where the light is still outside. */
  readonly beamGround: (x: number, z: number, hill: number) => number
}

/** Metres over which light fades out at the edge of a mouth it shines through. */
const MOUTH_EDGE = 2
/** Further than this from a cavern's outline its mouth cuts nothing out of the hill. */
const CUT_REACH = 3
/** In a cave of its own rock: how far over the floor light is aimed, so that the floor's own bumps do not stop it (m). */
const OVER_FLOOR = 0.5

const at = { s: 0, t: 0 }

export class LampCaves implements LampCave {
  sealed = false
  private cave: CavernPlacement | null = null
  /** Added to a world position near the lamp to put it in the cavern's own copy of the wrapping world. */
  private shiftX = 0
  private shiftZ = 0
  private inside = false
  private lampS = 0
  private lampT = 0
  private lampY = 0
  private lampX = 0
  private lampZ = 0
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
  constructor(private readonly world: { readonly data: TerrainData }) {}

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
      if (c.solved) {
        // In its air under the hill, or before its nearest mouth and facing it.
        let away = Infinity, facing = false
        for (const m of c.mouths ?? []) {
          const toX = m.x - wx, toZ = m.z - wz, d = Math.max(0, Math.hypot(toX, toZ) - m.half)
          if (d < away) { away = d; facing = d === 0 || dirX * toX + dirZ * toZ > 0 }
        }
        const inside = y < terrainSurfaceAt(data, wx, wz) && solvedRockAt(c.solved, wx, y, wz) < 0
        if (!inside && (!facing || away > reach || away >= nearest)) continue
        toLocal(c, wx, wz, at)
        this.take(c, wx - x, wz - z, at.s, at.t, y)
        this.lampX = wx; this.lampZ = wz
        this.inside = inside
        this.sealed = inside && away > reach
        if (inside) return this
        nearest = away
        continue
      }
      toLocal(c, wx, wz, at)
      const s = at.s, t = at.t
      const exit = c.through ? c.exitPortal ?? c.length : Infinity
      if (s >= c.portal && s <= exit) {
        // Between the mouths: in the passage under the hill, or on the hill over it.
        if (planDistance(c, s, t) > 1 || y < floorAt(c, s) - 1 || y >= terrainSurfaceAt(data, wx, wz)) continue
        this.take(c, wx - x, wz - z, s, t, y)
        this.inside = true
        this.sealed = Math.min(s - c.portal, exit - s) > reach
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
    // A cell in from each mouth the hill's cover no longer needs checking.
    this.coverFrom = c.portal + this.world.data.cell
    this.coverTo = c.through ? (c.exitPortal ?? c.length) - this.world.data.cell : Infinity
  }

  /** The last place asked about, in the cavern's own axes, and its floor: a patch asks for each corner's height, then its share. */
  private placeX = NaN
  private placeZ = NaN
  private s = 0
  private t = 0
  private floor = 0
  /** In a cave of its own rock: whether there is a floor at the place at all, and not only rock. */
  private open = true
  private place(x: number, z: number): void {
    if (x === this.placeX && z === this.placeZ) return
    this.placeX = x; this.placeZ = z
    toLocal(this.cave!, x + this.shiftX, z + this.shiftZ, at)
    this.s = at.s; this.t = at.t
    if (this.cave!.solved) this.rockFloor(x + this.shiftX, z + this.shiftZ)
    else this.floor = floorAt(this.cave!, at.s) + FLOOR_LIFT
  }

  /** The floor under the cave's air at a place, at the lamp's height or a little over it where the floor climbs. */
  private rockFloor(wx: number, wz: number): void {
    const c = this.cave!, top = terrainSurfaceAt(this.world.data, wx, wz) - 0.05
    this.open = false
    // Where all is rock, the cave's own level: the rock hides it.
    this.floor = c.y
    for (let lift = 0; lift <= 2; lift += 0.5) {
      const from = Math.min(this.lampY + lift, top), floor = solvedFloorAt(c.solved!, wx, wz, from)
      if (floor !== undefined) { this.floor = floor; this.open = true; return }
      if (from === top) return
    }
  }

  /** Share of the lamp's light that gets through the cave's air to a place on its floor: rock and hill together stop it. */
  private through(wx: number, wz: number): number {
    const rock = this.cave!.solved!, data = this.world.data
    let worst = -MOUTH_EDGE
    for (let i = 1; i <= 4; i++) {
      const k = i / 5, x = this.lampX + (wx - this.lampX) * k, z = this.lampZ + (wz - this.lampZ) * k
      const y = this.lampY + (this.floor + OVER_FLOOR - this.lampY) * k
      worst = Math.max(worst, Math.min(solvedRockAt(rock, x, y, z), terrainSurfaceAt(data, x, z) - y))
    }
    const e = (worst + 0.3) / MOUTH_EDGE
    return e <= 0 ? 1 : e >= 1 ? 0 : 1 - e * e * (3 - 2 * e)
  }

  readonly floorAt = (x: number, z: number): number => {
    this.place(x, z)
    return this.floor
  }

  readonly floorShare = (x: number, z: number): number => {
    this.place(x, z)
    const s = this.s, t = this.t, floor = this.floor
    if (this.cave!.solved) {
      const wx = x + this.shiftX, wz = z + this.shiftZ
      return floor > terrainSurfaceAt(this.world.data, wx, wz) ? 0 : this.through(wx, wz)
    }
    // In front of a mouth the hill falls away under the floor's level: that ground is the hill's own.
    // Between the mouths the hill stands over the whole floor.
    if ((s < this.coverFrom || s > this.coverTo) && floor > terrainSurfaceAt(this.world.data, x + this.shiftX, z + this.shiftZ)) return 0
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

  readonly groundShare = (x: number, z: number): number => {
    this.place(x, z)
    const c = this.cave!, data = this.world.data, wx = x + this.shiftX, wz = z + this.shiftZ
    // Only a mouth opens the hill: before the cut begins it is whole, and past it stands well over the cave's roof.
    if (!c.solved && this.s < -c.apron - c.tunnelHalf - CUT_REACH) return 1
    const roof = this.floor + Math.max(c.tunnelHeight, c.chamberHeight) + CUT_REACH
    if (terrainSurfaceAt(data, wx, wz) > roof || planDistance(c, this.s, this.t) > CUT_REACH) return 1
    return surfaceField(data, c, wx, wz) < 0 ? 0 : 1
  }

  readonly beamGround = (x: number, z: number, hill: number): number => {
    if (this.floorShare(x, z) < 0.5) return hill
    if (this.cave!.solved) return this.open ? Math.min(this.floor, hill) : hill
    // In front of the mouth the hill still stands beside the cut.
    const outside = !this.inside && (this.s - this.mouthS) * this.inward <= 0
    return outside && this.groundShare(x, z) > 0 ? hill : this.floor
  }
}
