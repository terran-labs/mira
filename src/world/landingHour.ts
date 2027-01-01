/**
 * A new world's opening hour, counted where its visitor lands (#1550).
 *
 * A recipe names an hour chosen for its look, and the sky follows the longitude one stands at. Counted at longitude 0, as it
 * was, one visit in four arrived at night. The hour belongs to the room: it goes there with the world a first visitor brings,
 * and nobody who joins a room that is already running sets it.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params } from '../../shared/params'
import { linkHour, planetHourFor } from './linkStart'
import { planetById } from './planetRecipes'
import { currentPlanet } from './planets'
import { anchorHour, currentHour, dayNow, realTimeOn, wallHour } from './sky/dayCycle'
import { sunDayEpoch } from './sky/dayParams'
import { hourWhere } from './sky/hourWhere'
import { sunTimeOfDay } from './sky/skyParams'
import type { Terrain } from './Terrain'

/** Game hours a landing may be off before it is set again: under two seconds of the shortest day. */
const CLOSE = 0.05

/** The hour a world was designed to open at: the current one, or one of the kind `id`, about to be made when `fresh`. */
export function openingHour(id?: string, fresh = false): number {
  const here = currentPlanet(), planet = planetById(id) ?? here, relief = 'terrain.alpineRelief'
  // An Alpine made today has a morning of its own. An older one keeps its recipe's hour.
  const today = planet.id === 'alpine' && (fresh || planet.id !== here.id || params.get(relief)?.value === ALPINE_SIERRA_SETTINGS[relief])
  return Number((today ? ALPINE_SIERRA_SETTINGS : planet.values)['sun.timeOfDay'] ?? sunTimeOfDay.def.default)
}

/** Whether a `?world=` code names the planet's hour itself: whoever shared it meant that one. */
export const linkNamesHour = (world: string | null | undefined): boolean => /[~,]\s*sun\.timeOfDay\s*=/.test(world ?? '')

/** What the page a visit began with says about its hour. */
export interface FirstVisit { saved: boolean; animal: boolean; query: URLSearchParams }
const keepsHour = ({ saved, animal, query }: FirstVisit): boolean =>
  saved || animal || query.has('time') || linkNamesHour(query.get('world'))

/** The hour a dive from space ends over (#1004): by the sun at the landing, or the whole planet's. */
export type DiveHour = { readonly local: number } | { readonly planet: number }

/**
 * The hour the first visit lands in, for its dive to show on the way down. `changed`: another world than the page's was
 * picked. Undefined where only the world itself can say, as for most animals: the globe then stays on its own clock.
 */
export function firstDiveHour(id: string, changed: boolean, first: FirstVisit): DiveHour | undefined {
  // Real time (#1002) is the first player's own clock, from a link too.
  if (!changed && realTimeOn()) return { local: wallHour() }
  if (!keepsHour(first)) return { local: openingHour(id, changed) }
  if (changed) return undefined
  // The first dive starts before the world is made. Its clock has no anchor yet and will start at the hour that is set.
  if (!first.animal || first.saved) return { planet: sunDayEpoch.value === 0 ? sunTimeOfDay.value : currentHour() }
  const local = linkHour(first.query.get('time'))
  return local === undefined ? undefined : { local }
}

export class LandingHour {
  /** The hour by the sun at the landing, while this visit may still set it. */
  private wanted?: number
  /** The world runs on Real time (#1002): the hour is this visitor's own clock, and nobody's choice to keep. */
  private real = false
  /** The clock anchor this visit offers its room. A room that answers with another one was running already. */
  private anchor = NaN
  private answered = false

  /** `opens`: the visitor hosts the room or plays alone, with nobody else there. */
  constructor(
    private readonly terrain: Pick<Terrain, 'canyonStart' | 'materializationPoint' | 'spawnPoint' | 'wrapSize' | 'size' | 'ready'>,
    private readonly opens: () => boolean,
    private readonly useCanyonStart: () => boolean = () => false,
  ) {}

  /** Before the room is asked, so that it takes the hour with the world. An hour somebody chose is left alone. */
  begin(first?: FirstVisit): void {
    // Page choices apply only to the first visit, never to a different planet chosen on return.
    const real = realTimeOn()
    if (!real && first && keepsHour(first)) return
    this.answered = false
    this.real = real
    const hour = real ? wallHour() : openingHour()
    this.wanted = real || Math.abs(sunTimeOfDay.value - hour) < 1e-6 ? hour : undefined
    // Ground that is still being made has no landing yet: `grounded` sets the hour then.
    if (this.terrain.ready !== false) this.set('preset')
    this.anchor = sunDayEpoch.value
  }

  /** The room has answered, and its world is in the settings. */
  welcomed(): void {
    if (this.answered) return
    this.answered = true
    if (!(Math.abs(sunDayEpoch.value - this.anchor) < 1e-3)) this.wanted = undefined
    // Once the welcome is through: a setting changed in the middle of one never reaches the room.
    queueMicrotask(() => { if (this.terrain.ready !== false) this.grounded() })
  }

  /** The ground of this world stands: another one than was offered may have another landing. */
  grounded(): void {
    if (this.answered && this.opens()) this.set('local')
  }

  /** The cover is about to lift. The time under it is taken back, once. True when the hour was set, and the sky has to follow. */
  lift(): boolean {
    const moved = this.wanted !== undefined && this.opens() && this.set('local')
    this.wanted = undefined
    return moved
  }

  private set(source: 'preset' | 'local'): boolean {
    if (this.wanted === undefined) return false
    const { x, size } = this.landing(), wanted = this.real ? wallHour() : this.wanted
    const off = (hourWhere(x, size) - wanted + 36) % 24 - 12
    if (Math.abs(off) < CLOSE) return false
    // Two decimals: a link to this world names the hour, and is short enough for its QR code.
    // Where the landing is the same the number is too, and only the moment it is counted from moves on.
    const hour = Number(planetHourFor(x, size, wanted).toFixed(2))
    if (this.real) anchorHour(hour, source)
    else if (!params.set(sunTimeOfDay.def.id, hour, source)) params.set(sunDayEpoch.def.id, dayNow(), source)
    return true
  }

  private landing(): { x: number; size: number } {
    const canyon = this.useCanyonStart() ? this.terrain.canyonStart?.() : undefined
    const { x } = (canyon ?? this.terrain.materializationPoint?.() ?? this.terrain.spawnPoint(0)).position
    return { x, size: this.terrain.wrapSize ?? this.terrain.size }
  }

  /** Hours the sun at the landing runs ahead of the planet's own. */
  ahead(): number {
    if (this.terrain.ready === false) return 0
    const { x, size } = this.landing()
    return hourWhere(x, size) - currentHour()
  }
}
