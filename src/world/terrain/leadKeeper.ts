/**
 * The open leads of the world in play (#892): when they are planned, and what the terrain keeps from the plan.
 *
 * The leads are planned against the sea at rest. While the sea glides to a new level (seaLevel.ts, 1.5 s) the
 * plan stands and everything cut from it is carried up or down with the ice by `lift`; once the sea has settled
 * the leads are planned again, once. Planning, the ice top, the shelf, the walls and the ice's height field are
 * tens of milliseconds together, so planning on every step of a glide would stop the game for everyone in the room.
 *
 * In a world somebody shapes (#542) they are planned on the ground as the world was made, so no brush stroke moves a
 * lead or the animals beside it, and everybody who opens the world finds the same ones. Ground raised or dug in a lead
 * only changes the ice cut over it (`tops`).
 *
 * For the first world, built behind a lobby that keeps moving, they are planned in pieces (`syncSteps`, #866).
 */
import { worldLavaAltitude } from '../../../shared/params'
import {
  seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth, seaLeadLength, seaLeadPools, seaLeadRagged,
  seaLeadShelf, seaLeadWidth,
} from '../../../shared/seaLeadParams'
import { drain, type SliceStep } from '../../core/sliced'
import { seaLevel, seaSettled } from '../seaLevel'
import type { TerrainData } from './generate'
import { changedGround } from './groundTiles'
import { NO_SEA_LEVEL, emptyLeadPlan, iceTopGridSteps, planLeadsSteps, reshapeIceTop, type LeadPlan } from './seaLeads'

export class LeadKeeper {
  plan: LeadPlan = emptyLeadPlan(1, NO_SEA_LEVEL, 10)
  /** The ice top on the terrain's grid at the level the plan was made for, or null with no leads (the ice is a flat slab). */
  tops: Float32Array | null = null
  /** Names the plan, for the map's bake; empty with no frozen sea. */
  key = ''
  /** Metres the sea stands above the level the plan was made for: 0 except while the sea glides. */
  lift = 0
  private frozen = false
  /** The world as it was made, which the plan is of, and the ground as it stood when `tops` was cut. */
  private made: TerrainData | null = null
  // A rebuild can replace the arch on the same unshaped ground. Keep the coordinates the plan reserved.
  private archX: number | undefined
  private archZ: number | undefined
  private cut: TerrainData | null = null
  private version = NaN
  private readonly now = new Float64Array(11)
  private readonly planned = new Float64Array(11).fill(NaN)

  /** The level a new plan would be made for, set by `stands`. */
  private sea = NO_SEA_LEVEL

  /** Call each physics step. Returns true when the leads were planned anew or the ice over one was cut again; allocates nothing otherwise. */
  sync(data: TerrainData, version: number, frozen: boolean): boolean {
    const same = this.stands(data, version, frozen)
    if (!same) drain(this.anew(data, version, frozen))
    return this.settle(data, same, frozen)
  }

  /** `sync` in pieces. The old plan stands until the last of them. */
  *syncSteps(data: TerrainData, version: number, frozen: boolean): Generator<SliceStep, boolean> {
    const same = this.stands(data, version, frozen)
    if (!same) yield* this.anew(data, version, frozen)
    return this.settle(data, same, frozen)
  }

  /** The plan in hand still answers for this world, this sea and these settings. */
  private stands(data: TerrainData, version: number, frozen: boolean): boolean {
    const v = this.now, p = this.planned
    v[0] = seaLeadCount.value; v[1] = seaLeadPools.value; v[2] = seaLeadWidth.value; v[3] = seaLeadLength.value; v[4] = seaLeadShelf.value
    v[5] = seaLeadGreatCount.value; v[6] = seaLeadGreatLength.value; v[7] = seaLeadGreatWidth.value; v[8] = seaFloeBasins.value; v[9] = seaFloeBasinSize.value
    v[10] = seaLeadRagged.value
    const made = data.made ?? data
    let same = this.frozen === frozen && this.made !== null
    // A plan for this same world waits for the sea to come to rest; a new one is made for where the sea is going.
    let sea = NO_SEA_LEVEL
    if (frozen) {
      const arch = made.worldArch?.pose.p
      same &&= this.archX === arch?.[0] && this.archZ === arch?.[2]
      // The last stroke taken back leaves the same world, made afresh.
      same &&= this.made === made ? this.version === version || made !== data
        : changedGround(this.made, made)?.empty === true
      if (same) { this.made = made; this.version = version }
      sea = same && !seaSettled() ? this.plan.sea : Number(worldLavaAltitude.value)
      same &&= this.plan.sea === sea
      for (let i = 0; same && i < v.length; i++) same = p[i] === v[i]
    }
    this.sea = sea
    return same
  }

  private *anew(data: TerrainData, version: number, frozen: boolean): Generator<SliceStep, void> {
    // Kept by value: the settings can change between two pieces, and the next `sync` has to notice.
    const v = Array.from(this.now), sea = this.sea, made = data.made ?? data
    const arch = made.worldArch?.pose.p, x = arch?.[0], z = arch?.[2]
    const plan = frozen
      ? yield* planLeadsSteps(made, sea, { leads: v[0], pools: v[1], width: v[2], length: v[3], shelf: v[4], great: v[5], greatLength: v[6], greatWidth: v[7], basins: v[8], basinSize: v[9], ragged: v[10] })
      : emptyLeadPlan(data.size, NO_SEA_LEVEL, v[4])
    const tops = plan.count ? yield* iceTopGridSteps(data, plan) : null
    this.frozen = frozen; this.made = made; this.cut = data; this.version = version; this.planned.set(v)
    this.archX = x; this.archZ = z
    this.key = frozen ? `${data.seed}|${version}|${sea}|${v.join('|')}${arch ? `|${x},${z}` : ''}` : ''
    this.plan = plan
    this.tops = tops
  }

  /** The plan is made. Cut the ice again over whatever ground a stroke moved in a lead since, and take the sea's height. */
  private settle(data: TerrainData, same: boolean, frozen: boolean): boolean {
    const shaped = same && data !== this.cut && this.tops !== null && reshapeIceTop(this.cut!, data, this.plan, this.tops)
    if (shaped) this.tops = shaped
    this.cut = data
    this.lift = frozen ? seaLevel() - this.plan.sea : 0
    return !same || Boolean(shaped)
  }
}
