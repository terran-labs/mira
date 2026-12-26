/**
 * The player's one guide marker (#1155): what they picked in Search, where it is now, how far,
 * and when they have reached it. It only points. Nothing here moves a vehicle.
 *
 * An animal is followed live. Sources know kinds, not individuals, so the marker holds on to the
 * one nearest where it last was; that is the same animal, or one walking beside it. While none can
 * be found (it dived, or the world has not placed it yet) the marker waits at its last place and
 * takes hold again when one of its kind appears. A bot that has left is let go. An ice slab adrift
 * is followed the same way. Only a changed setting can take one away: the marker goes on to the nearest
 * large slab left, and is let go when there is none.
 *
 * Pure: no renderer and no DOM.
 */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { HERD, isBelow, toGo, type WorldFind } from './worldIndex'

/** Seconds between looks for a followed animal; the marker eases between them. */
export const TRACK_EVERY = 0.1
/** An animal further than this from where it last was is another animal, not this one moved on. */
export const HOLD_REACH = 60
/** After this long without it, any of its kind will do, wherever it is. */
export const LOST_AFTER = 4
/** Being there means staying this long, so a jet passing overhead has not arrived. */
export const ARRIVE_DWELL = 0.8
/** How long the marker takes to fade once reached. */
export const ARRIVE_FADE = 2.4

/** Calls `visit` with each live animal of `kind`. */
export type CreatureTracker = (kind: string, visit: (x: number, y: number, z: number) => void) => void

export interface GuidePoint { x: number; y: number; z: number }

/** Move a listed animal to where it is now: the nearest of its kind to where it was listed. */
export function followFind(find: WorldFind, track: CreatureTracker, size: number, from?: { x: number; z: number }): void {
  if (!find.live) return
  if (find.familyMark && from) {
    const p = find.familyMark(from.x, from.z)
    if (p) { find.x = wrapCoord(p.x, size); find.y = p.y; find.z = wrapCoord(p.z, size) }
    return
  }
  const { x, z } = find
  let best = HOLD_REACH
  track(find.live, (ax, ay, az) => {
    const d = wrapDistance(x, z, ax, az, size)
    if (d < best && Number.isFinite(ay)) { best = d; find.x = ax; find.y = ay; find.z = az }
  })
}

export class Waypoint {
  target: WorldFind | null = null
  /** Where it is now, canonical world metres. */
  readonly at: GuidePoint = { x: 0, y: 0, z: 0 }
  /** From the player to it by the short way round the planet. */
  readonly offset: GuidePoint = { x: 0, y: 0, z: 0 }
  /** Metres to go (toGo). */
  distance = Infinity
  /** Below the player rather than off to a side (isBelow). */
  below = false
  /** 1 while guiding, falling to 0 once reached. */
  shown = 0
  arrived = false
  /** Called when the target changes or goes. */
  onChange: (target: WorldFind | null, why: 'picked' | 'cleared' | 'arrived') => void = () => {}
  private readonly goal: GuidePoint = { x: 0, y: 0, z: 0 }
  private sinceLook = 0
  private lost = 0
  private dwell = 0
  private best = Infinity
  private size = 0
  /** Current world wrap size in metres (0 until first update/toggle with a world). */
  get worldSize(): number { return this.size }
  private readonly found: GuidePoint = { x: 0, y: 0, z: 0 }
  private readonly look = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x + y + z)) return
    const dx = wrapDelta(this.goal.x, x, this.size), dz = wrapDelta(this.goal.z, z, this.size), d = dx * dx + dz * dz
    if (d < this.best) { this.best = d; this.found.x = x; this.found.y = y; this.found.z = z }
  }

  constructor(private readonly track: CreatureTracker = () => {}) {}

  /** Is this the find being guided to? An animal is known by its kind and where it is now. */
  isPinned(find: WorldFind): boolean {
    const t = this.target
    if (!t || this.arrived) return false
    if (!t.live || !find.live) return t.id === find.id
    if (t.familyMark) return t.familyMark === find.familyMark
    return t.live === find.live && wrapDistance(this.at.x, this.at.z, find.x, find.z, this.size) < HERD
  }

  /** Guide to `find`; picking what is already pinned lets it go. Returns true when now pinned. */
  toggle(find: WorldFind, size = this.size): boolean {
    this.size = size
    if (this.isPinned(find)) { this.clear(); return false }
    this.target = find
    this.goal.x = this.at.x = find.x; this.goal.y = this.at.y = find.y; this.goal.z = this.at.z = find.z
    this.arrived = false; this.shown = 1; this.dwell = 0; this.lost = 0; this.sinceLook = TRACK_EVERY
    this.distance = Infinity; this.below = false
    this.onChange(find, 'picked')
    return true
  }

  clear(): void {
    if (!this.target) return
    this.end('cleared')
  }

  private end(why: 'cleared' | 'arrived'): void {
    this.target = null; this.arrived = false; this.shown = 0; this.distance = Infinity
    this.onChange(null, why)
  }

  update(dt: number, player: GuidePoint, size: number): void {
    const t = this.target
    if (!t || !Number.isFinite(player.x + player.y + player.z)) return
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    this.size = size
    if (this.arrived) {
      this.shown = Math.max(0, this.shown - step / ARRIVE_FADE)
      if (this.shown === 0) { this.end('arrived'); return }
    }
    if (t.familyMark) {
      // A family can switch to a different adult beyond HOLD_REACH.
      // Point at the mark itself, never at the empty water in between.
      followFind(t, this.track, size, player)
      this.at.x = t.x; this.at.y = t.y; this.at.z = t.z
    } else if (t.live) {
      this.sinceLook += step
      if (this.sinceLook >= TRACK_EVERY) {
        this.lost += this.sinceLook; this.sinceLook = 0
        this.best = Infinity
        this.track(t.live, this.look)
        if (this.best <= HOLD_REACH * HOLD_REACH || (this.best < Infinity && this.lost > LOST_AFTER)) {
          this.goal.x = this.found.x; this.goal.y = this.found.y; this.goal.z = this.found.z; this.lost = 0
        } else if (t.leaves && !this.arrived && this.lost > LOST_AFTER) { this.end('cleared'); return }
      }
      // Ease onto the last look, so ten looks a second still glide.
      const k = 1 - Math.exp(-step * 9)
      this.at.x = wrapCoord(this.at.x + wrapDelta(this.at.x, this.goal.x, size) * k, size)
      this.at.z = wrapCoord(this.at.z + wrapDelta(this.at.z, this.goal.z, size) * k, size)
      this.at.y += (this.goal.y - this.at.y) * k
    }
    this.offset.x = wrapDelta(player.x, this.at.x, size)
    this.offset.y = this.at.y - player.y
    this.offset.z = wrapDelta(player.z, this.at.z, size)
    const flat = Math.hypot(this.offset.x, this.offset.z)
    this.distance = toGo(t, flat, this.offset.y)
    this.below = isBelow(t, flat, this.offset.y, this.below)
    if (this.arrived) return
    this.dwell = this.distance <= t.radius && (t.there?.(player) ?? true) ? this.dwell + step : 0
    if (this.dwell >= ARRIVE_DWELL) this.arrived = true
  }
}
