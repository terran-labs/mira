/**
 * Search in the world and the marker it sets (#1155), for the shell: the index of the world in
 * play, the card under Search, the chip, and the waypoint the map and the 3D arrow read.
 */
import { CREATURE_SOURCES, surveyDeepSea, trackCreature } from '../../world/guide/creatures'
import { guideColor, guideHue } from '../../world/guide/params'
import { Waypoint, followFind, type CreatureTracker } from '../../world/guide/waypoint'
import { SLAB_KEY, botFinds, botKey, creatureFinds, eachLargeSlab, nearestFirst, nearestSea, placeFinds, searchFinds, slabFinds, wayOut, type BotSource, type FindGroup, type WorldFind } from '../../world/guide/worldIndex'
import type { Terrain } from '../../world/Terrain'
import { GuideChip } from './GuideChip'
import { WorldFinder, type FinderSource } from './WorldFinder'

/** Cells of the deep sea laid out per frame while the player is searching. */
const SURVEY_CELLS = 24
/** The most rows a category lists. */
const CATEGORY_MOST = 24

type Place = { x: number; y?: number; z: number }

export class WorldGuide {
  /** The bots driving in this world (main.ts, once there is a room or an offline game). */
  bots: BotSource = () => {}
  private readonly track: CreatureTracker = (key, visit) => {
    if (key.startsWith('bot:')) this.bots((id, _name, x, y, z) => { if (botKey(id) === key) visit(x, y, z) })
    else if (key === SLAB_KEY) { if (this.terrain) eachLargeSlab(this.terrain, visit) }
    else trackCreature(key, visit)
  }
  readonly waypoint = new Waypoint(this.track)
  readonly source: FinderSource
  readonly finder: WorldFinder
  readonly chip: GuideChip
  private terrain: Terrain | null = null
  private unregenerate?: () => void
  private places: WorldFind[] | null = null
  private surveyed = false
  private readonly at = { x: 0, y: 0, z: 0 }
  private here = false
  private heading = 0
  private hue = NaN

  constructor(input: HTMLInputElement, private readonly shell: HTMLElement, private readonly actions: { picked(pinned: boolean): void }, signal: AbortSignal) {
    this.source = {
      find: (query, groups) => this.find(query, groups),
      from: () => this.here ? this.at : null,
      size: () => this.size,
      heading: () => this.heading,
      // An animal has moved since it was picked: list it where it is now.
      pinned: () => { const w = this.waypoint; return w.target && !w.arrived ? { ...w.target, x: w.at.x, y: w.at.y, z: w.at.z } : null },
      isPinned: find => this.waypoint.isPinned(find),
      pick: find => this.pick(find),
      follow: find => followFind(find, this.track, this.size, this.at),
    }
    this.finder = new WorldFinder(input, this.source, signal)
    this.chip = new GuideChip(() => { this.waypoint.clear(); this.finder.refresh() }, signal)
    signal.addEventListener('abort', () => this.unregenerate?.(), { once: true })
  }

  private get size(): number { return this.terrain?.wrapSize ?? this.terrain?.size ?? 1 }

  setTerrain(terrain: Terrain): void {
    this.unregenerate?.()
    this.terrain = terrain; this.waypoint.clear()
    this.unregenerate = terrain.onRegenerate?.(() => { this.places = null; this.surveyed = false; this.stale = true })
    this.places = null; this.surveyed = false
  }
  private stale = false
  /** Landmarks or the frozen sea's open water came, went or moved, and nothing else did. */
  private moved = false
  /** The landmarks `places` was made from: another list when any of them has moved. */
  private marks: ReturnType<NonNullable<Terrain['landmarks']>> | undefined
  /** The open water `places` was made from (Terrain.seaLeadRevision). */
  private leads: number | undefined
  private raves?: Terrain['geckoRaves']

  pick(find: WorldFind): void {
    this.actions.picked(this.waypoint.toggle(find, this.size))
  }

  find(query: string, groups?: readonly FindGroup[]): WorldFind[] {
    const { terrain, at } = this
    if (!terrain || !this.here) return []
    const places = this.places ??= placeFinds(terrain), size = this.size
    const all = [...places]
    if (!groups || groups.includes('creature')) all.push(...creatureFinds(CREATURE_SOURCES, at, size))
    if (!groups || groups.includes('exit')) { const exit = wayOut(terrain, places, at); if (exit) all.push(exit) }
    if (!groups || groups.includes('water')) { all.push(...slabFinds(terrain, at)); const sea = nearestSea(terrain, at); if (sea) all.push(sea) }
    if (!groups) return searchFinds([...all, ...botFinds(this.bots)], query, at, size)
    const gatherings = groups.includes('gathering')
    return nearestFirst(all.filter(find => groups.includes(find.group) || (gatherings && find.gathering)), at, size).slice(0, CATEGORY_MOST)
  }

  /** `playing`: in a world, not in the lobby. `quiet`: the chip must not show (phone panels are open, or the interface is hidden). `open`: the sidebar shows. */
  update(dt: number, self: Place | undefined, heading: number, playing: boolean, quiet: boolean, open: boolean): void {
    this.here = playing && !!self && Number.isFinite(self.x + self.z) && !!this.terrain
    this.heading = heading
    // A settled sea at another height, or a setting, moves landmarks in a world that is otherwise the same.
    const marks = this.terrain?.landmarks?.(), leads = this.terrain?.seaLeadRevision?.()
    const raves = this.terrain?.geckoRaves
    if (marks !== this.marks || leads !== this.leads || raves !== this.raves) {
      this.marks = marks; this.leads = leads; this.raves = raves; this.places = null; this.moved = true
    }
    if (this.stale || this.moved) {
      this.keepIfStillThere(!this.stale)
      this.stale = this.moved = false
      this.finder.refresh()
    }
    if (this.here) {
      this.at.x = self!.x; this.at.y = self!.y ?? 0; this.at.z = self!.z
      this.waypoint.update(dt, this.at, this.size)
      if (this.finder.active && !this.surveyed) {
        this.surveyed = surveyDeepSea(SURVEY_CELLS)
        if (this.surveyed) this.finder.refresh()
      }
      this.finder.update(dt, open)
    }
    if (guideHue.value !== this.hue) { this.hue = guideHue.value; this.shell.style.setProperty('--guide', guideColor()) }
    this.chip.update(this.waypoint, heading, this.here && !quiet)
  }

  /**
   * The world was made again. A place that is still there stays marked; anything else is let go.
   * With `marksOnly` just its landmarks or its open water changed: only one of those can be gone, and an animal, a slab, a driver or the way out is followed on.
   */
  private keepIfStillThere(marksOnly: boolean): void {
    const { target } = this.waypoint
    if (!target || !this.terrain || (marksOnly && !/^(mark|sea-ice|geckos|gathering):/.test(target.id))) return
    this.places ??= placeFinds(this.terrain)
    if (target.live || !this.places.some(place => place.id === target.id && place.name === target.name)) this.waypoint.clear()
  }
}
