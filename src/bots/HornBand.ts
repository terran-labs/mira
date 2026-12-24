/**
 * When the bots play a tune on their horns, and who plays (issue 1023). The owner, 24 December
 * 2026: "Sometimes when bots are following each other around and doing silly little dances and
 * things, you should teach them to play their horns in actual simple musical scores."
 *
 * Only the client that drives the bots decides. Every couple of minutes, when bots in a line or
 * fooling about are close enough to a person to be heard, up to four of them become a band, first
 * in line first. What they play and how it sounds is src/audio/hornTunes.ts; how everyone in a
 * room hears it together is shared/botTune.ts.
 */
import { pickHornTune } from '../audio/hornTunes'
import type { System } from '../core/Game'
import type { Vehicle } from '../vehicles/Vehicle'
import { flatDistXZ } from '../world/terrain/spawn'
import { TUNE_BAND_MAX, TUNE_ROOM_GAP } from '../../shared/botTune'
import type { BotBrain } from './BotBrain'
import { botsTuneEvery } from './params'

/** Metres between bots who are playing together, and from the band to the nearest person. */
const TOGETHER = 40, EARSHOT = 80

/** What the band reads of a bot. */
export type BandBrain = Pick<BotBrain, 'vehicle' | 'directive' | 'mood' | 'raceGoal' | 'match' | 'gameTarget' | 'holdRecovery' | 'trouble'> & {
  readonly mind: { readonly activity: { readonly kind: string; readonly leader: Vehicle | null } } | null
  readonly duck: { readonly active: boolean; readonly following: Vehicle | null }
}
type Point = { x: number; y: number; z: number }

/** Whom a bot is trailing for fun, `'dance'` for one dancing on its own account, or null for one with something else to do. */
export function playing(b: BandBrain, isBot: (v: Vehicle) => boolean): Vehicle | 'dance' | null {
  if (b.raceGoal || b.match || b.gameTarget || b.holdRecovery) return null
  const { stuck, flipped, bog } = b.trouble
  if (stuck > 3 || flipped > 0 || bog > 0) return null
  const d = b.directive
  // Asked to follow someone, or two bots off on a convoy. A chase after a person is not play.
  if (d) return d.kind === 'follow' || (d.kind === 'chase' && isBot(d.leader)) ? d.leader : null
  if (b.mood === 'chase') return b.duck.active ? b.duck.following : null
  const a = b.mind?.activity
  if (a?.kind === 'donut' || a?.kind === 'weave') return 'dance'
  return a?.kind === 'follow' && a.leader && isBot(a.leader) ? a.leader : null
}

/**
 * The band that could play now, first in line first, or null: bots at play within TOGETHER of
 * each other, two or more or one that is dancing, with a person in earshot. The nearest such
 * group to anyone wins.
 */
export function gatherBand(brains: readonly BandBrain[], people: readonly Point[], wrap: number): Vehicle[] | null {
  const bots = new Set(brains.map(b => b.vehicle)), isBot = (v: Vehicle) => bots.has(v)
  const free = brains.flatMap(b => { const leader = playing(b, isBot); return leader ? [{ vehicle: b.vehicle, at: b.vehicle.object.position, leader }] : [] })
  const apart = (a: Point, b: Point) => Math.max(flatDistXZ(a.x, a.z, b.x, b.z, wrap), Math.abs(a.y - b.y))
  let best: typeof free | null = null, bestAway = EARSHOT
  while (free.length) {
    const group = [free.pop()!]
    for (const one of group) for (let i = free.length - 1; i >= 0; i--) if (apart(one.at, free[i].at) <= TOGETHER) group.push(...free.splice(i, 1))
    if (group.length < 2 && group[0].leader !== 'dance') continue
    let away = Infinity
    for (const one of group) for (const p of people) away = Math.min(away, apart(one.at, p))
    if (away < bestAway) { bestAway = away; best = group }
  }
  if (!best) return null
  // The line starts at whoever they are following; one of their own at the head of it goes first.
  const inBand = new Set<unknown>(best.map(b => b.vehicle))
  const outside = best.find(b => b.leader !== 'dance' && !inBand.has(b.leader))?.leader as Vehicle | undefined
  const head = (outside ?? best.find(b => b.leader === 'dance')?.vehicle ?? best[0].vehicle).object.position
  return best.sort((a, b) => apart(a.at, head) - apart(b.at, head)).slice(0, TUNE_BAND_MAX).map(b => b.vehicle)
}

export interface HornBandHooks {
  /** The bots this client drives, or none when another does. */
  brains(): readonly BandBrain[]
  /** Where every person here is. */
  people(): Iterable<Point>
  /** In the world and playing, not in the lobby or a menu. */
  ready(): boolean
  wrap(): number
  /** Have them play: through the room, or here alone. */
  play(tune: number, band: readonly Vehicle[]): void
  random?: () => number
}

export class HornBand implements System {
  private last = -1
  private wait: number
  private readonly random: () => number
  constructor(private readonly hooks: HornBandHooks) {
    this.random = hooks.random ?? Math.random
    // The first comes sooner than the rest, so a short visit may hear one.
    this.wait = 30 + this.random() * 30
  }

  update(dt: number): void {
    const every = botsTuneEvery.value
    if (!(every > 0)) return
    this.wait = Math.min(this.wait, every * 1.25) - dt
    if (this.wait > 0) return
    this.wait = 1
    if (!this.hooks.ready()) return
    const brains = this.hooks.brains()
    const band = brains.length ? gatherBand(brains, [...this.hooks.people()], this.hooks.wrap()) : null
    if (!band) return
    this.last = pickHornTune(this.random(), this.last, new Date().getMonth() + 1)
    this.wait = Math.max(TUNE_ROOM_GAP + 1, every * (0.75 + this.random() * 0.5))
    this.hooks.play(this.last, band)
  }
}
