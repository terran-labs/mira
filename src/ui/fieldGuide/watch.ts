/**
 * Meeting an animal (issue #885): the first time the player comes within the meeting distance
 * of a species, its page opens in the guide.
 *
 * Sightings come from the wildlife registry (`world/wildlifeRegistry.ts`, #795), so any family
 * that registers its animals there is in the guide with no change here. The registry already
 * gives each animal's place and a species id, which is all this needs.
 *
 * With the setting off `update` returns on its first line: no registry query, no storage read.
 * With it on, the registry is asked twice a second, not every frame, and a species already met
 * costs one map lookup.
 */
import { nearestImage } from '../../../shared/wrap'
import { forEachWildlifeNear, type WildlifeVisitor } from '../../world/wildlifeRegistry'
import { guideKeyFor, pageFor, type GuidePage } from './pages'
import { fieldGuideOn, fieldGuideRange } from './setting'
import type { FieldGuideStore } from './store'

/** Milliseconds between looks at the registry. */
export const WATCH_INTERVAL_MS = 500

export class FieldGuideWatch {
  private nextAt = 0
  private x = 0
  private y: number | undefined
  private z = 0
  private wrap: number | undefined
  private range = 0
  private now = 0
  /** Registry id to saved key, so a known animal never builds a string twice. */
  private readonly keys = new Map<string, string>()

  constructor(
    private readonly store: FieldGuideStore,
    private readonly onMeet: (page: GuidePage) => void,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  private readonly visit: WildlifeVisitor = (ax, ay, az, radius, _buffer, id, label) => {
    if (!id) return
    const dx = (this.wrap ? nearestImage(ax, this.x, this.wrap) : ax) - this.x
    const dz = (this.wrap ? nearestImage(az, this.z, this.wrap) : az) - this.z
    const dy = this.y === undefined ? 0 : ay - this.y
    const reach = this.range + (radius > 0 ? radius : 0)
    if (!(dx * dx + dy * dy + dz * dz <= reach * reach)) return
    let key = this.keys.get(id)
    if (key === undefined) { key = guideKeyFor(id); this.keys.set(id, key) }
    if (this.store.has(key)) return
    if (this.store.add(key, this.now, label)) this.onMeet(pageFor(key, label))
  }

  /**
   * Called each frame while the player is in a world. `now` is any millisecond clock that only
   * moves forward; `y` may be left out, and then only the distance over the ground counts.
   */
  update(now: number, x: number, y: number | undefined, z: number, wrapSize?: number): void {
    if (!fieldGuideOn.value) return
    if (now < this.nextAt) return
    this.nextAt = now + WATCH_INTERVAL_MS
    if (!Number.isFinite(x) || !Number.isFinite(z)) return
    this.x = x; this.z = z
    this.y = y !== undefined && Number.isFinite(y) ? y : undefined
    this.wrap = wrapSize !== undefined && wrapSize > 0 ? wrapSize : undefined
    this.range = fieldGuideRange.value
    this.now = this.clock()
    forEachWildlifeNear(x, z, this.range, this.visit, this.wrap)
  }
}
