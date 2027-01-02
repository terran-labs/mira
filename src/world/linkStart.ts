/**
 * What `?meet=<animal>` asks of the first start of a visit (#1065), and `&time=HH` of its light.
 *
 * The link is read once, when the page starts. Without the switch nothing here does anything. With it:
 *
 * - The first start of a visit that opens the link is the link's. A page that was reloaded is the same visit: it resumes where
 *   the player had driven to, as every reload does, and the link's start is used only when there is no such place to resume
 *   (`orSaved`, asked on both arrival paths in main.ts).
 * - The start is asked for once (`take`). After it the game moves nobody: a rebuild, another world or a later arrival behaves
 *   as it always has. Entering another planet first does not use it up.
 * - A link that goes to the lobby opens the card of its animal's planet there, once (`card`), and that card says who lives on
 *   it for as long as the start still waits (`says`).
 *
 * The light. The sun on this round planet is local: at the planet's noon one side of the world is dark. So the visitor who
 * opens the room has the hour set by the sun WHERE THE ANIMAL IS: in daylight, or at the hour `&time=HH` names. Somebody
 * joining a room that already runs changes nothing: the hour is the room's.
 */
import { cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { cleanKind } from '../../shared/protocol'
import { SIGNATURE_TINTS } from '../vehicles/tints'
import type { ResolvedVanityAlias } from '../../shared/vanityAliases'
import { CYBER_MEET, directMeet, MEET, MEET_LINKS, meetAnimal, type MeetEntry } from './meetLinks'
import { runSliced, type SliceStep } from '../core/sliced'
import { currentHour, dayNow } from './sky/dayCycle'
import { hourWhere } from './sky/hourWhere'
import { wrapHour } from './sky/skyMath'
import type { MeetSoFar, MeetStart, Terrain } from './Terrain'
import type { Environment } from './Environment'
import { activeTropicWhales } from './creatures/seaFauna/activeWhales'

/** Offline, finishArrivalPlacement chooses the boat and camera after
 * this wait. The destination alone tells us what must be ready. */
export function prepareLinkVisit(start: LinkStart, terrain: Pick<Terrain, 'prepareGeckoVisit'>, placed?: Promise<void>) {
  if (start.afloat) return Promise.resolve(placed).then(() => activeTropicWhales()?.prepareVisit())
  if (start.geckoVisit) return Promise.resolve(placed).then(() => terrain.prepareGeckoVisit?.())
  return placed
}

/** The normal frame updates flora and sunlight before the chase camera.
 * On the first draw that would sample the pad's horizon and longitude.
 * Settle the held lens once under cover after the room places the car.
 * Read the room's actual hour, including when another player chose it. */
export function settleVisitLight(camera: { update(dt: number): void },
  sky: Pick<Environment,'resumeVisualClock'|'update'>) {
  camera.update(0)
  sky.resumeVisualClock(false)
  sky.update?.(0,0)
}

export function settleGeckoView(camera: { update(dt: number): void },
  sky: Pick<Environment,'resumeVisualClock'|'update'>, terrain: Pick<Terrain,'showGeckoVisit'>) {
  settleVisitLight(camera, sky)
  terrain.showGeckoVisit?.()
}

/** The hour by the sun, at the animal, that a link's visit opens at when neither it nor the animal names one. */
export const LINK_HOUR = 10

/** `&time=HH` as a link gives it: an hour by the sun at the place, 0 to 24. Undefined when absent or not an hour. */
export function linkHour(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined
  const hour = Number(raw)
  return Number.isFinite(hour) && hour >= 0 && hour <= 24 ? hour : undefined
}

/**
 * The planet's hour (`sun.timeOfDay`, set at room time `now`) that makes it `wanted` o'clock by the sun at x on a world `size`
 * metres round. The same arithmetic as `hourWhere`, turned about.
 */
export function planetHourFor(x: number, size: number, wanted: number, now: number = dayNow()): number {
  return wrapHour(currentHour(now) + wanted - hourWhere(x, size, now))
}

/** What the start asks of the game at the moment of the first arrival. */
export interface LinkWorld {
  terrain: Pick<Terrain, 'meetStart' | 'meetSteps' | 'meetPlain' | 'meetAsked' | 'wrapSize' | 'size'>
  /** This visitor opened the room, or plays alone, and may set its hour. */
  opens: boolean
  /** Set the planet's hour, as the sky card's slider does. */
  setHour(planetHour: number): void
  /** Server-assigned arrival slot index (0..N-1) so simultaneous arrivals pick distinct scenic spots before states arrive (#1274). */
  slot?: number
  /** The screen's width over its height. */
  aspect?: number
  /** The planet arrived at. Absent, it is taken to be the link's. */
  planet?: string
  /** The people who stand somewhere already, as far as they have been heard from: the start and its lens keep clear of them. */
  others?: readonly { x: number; y: number; z: number }[]
  /** Where the visitor's vehicle stands now, when the start is asked for again: it stays while that place is clear. */
  mine?: { x: number; z: number }
  /** The cover is about to lift: the last time a start is asked for, with every plant of the world in its place. */
  lifting?: boolean
}

export interface LinkStart {
  /** The link names a start of its own. */
  readonly asks: boolean
  readonly geckoVisit: boolean
  /** Yeti invitations use the family’s public world and a visit-only Behemoth. */
  readonly yetiVisit: boolean
  readonly yetiRide?: typeof YETI_RIDE
  /** A vehicle invitation enters without opening a lobby card. */
  readonly direct?: ReturnType<typeof directMeet> | { planet: 'moon'; vehicle: 'buggy'; config: 0 }
  /** The planet whose card the lobby opens by itself. Undefined for a link that names a room or a world of its own, or no animal of its planet. */
  readonly card?: RecipeId
  /** True when the link begins on the seabed, where buoyant saved craft would float away (#1259). */
  readonly underwater?: boolean
  /** True when this link's animal is met on the open sea, so the visit opens in a vehicle that floats. */
  readonly afloat?: boolean
  /** Vehicle requested by a vanity destination that opens via the lobby card (e.g. `/cyber`). */
  readonly vehicle?: 'cyber'
  /**
   * One line for a planet's card: who lives there. Only the link's planet, and only until its start is used. The card's button to them
   * leads to the planet's own public world, where they do live; a new world has a seed of its own, and may be without them.
   */
  says(planet: string): string | undefined
  /** Optional themed CTA label for the planet card's primary arrival button. */
  cta(planet: string): string | undefined
  /**
   * Whether the place this tab saved is restored at an arrival. `saved` does the restoring. On a page that opened a link that
   * names a start it is not even asked; on one that was reloaded it is, and once it has restored, the link's start is spent.
   */
  orSaved(saved: () => boolean): boolean
  /** The link's start, at the first arrival. Undefined then when the pad is to be used, and always afterwards. */
  take(world: LinkWorld): MeetStart | undefined
  /**
   * The same start once more, before the player has seen it: somebody was heard from only after it was taken, and stands there, or the
   * cover is about to lift, and plants that were set out only after it was taken stand there. A goat visit may finish setting its hour if the chosen band changed. Undefined unless the link's start was the one used, and when it is to stay as it is. Null when there is no room for
   * one more beside the animal: then theirs is the start everybody has. As the cover lifts it is asked for once, and with nowhere
   * better the first answer stays.
   */
  again(world: LinkWorld): MeetStart | null | undefined
  /**
   * Look for what `take` or `again` is about to be asked, a little in every frame. Whichever is asked next is given what was found, and
   * finishes the look at once if it is not over. Undefined where there is nothing to look for.
   */
  look(world: LinkWorld, again: boolean): Promise<void> | undefined
}

const YETI_RIDE = { kind: 'omega', config: 1, tint: SIGNATURE_TINTS.omega } as const

/** Those who stand somewhere, to the metre, since they settle on their wheels meanwhile. */
const whom = (others: LinkWorld['others'] = []): string => others.map(one => `${Math.round(one.x)} ${Math.round(one.z)}`).sort().join()

/**
 * Wall time for all looks together, before the bounded first look below. On a phone the black bears' took twelve seconds
 * (Pixel 11 Pro, 27 December 2026). After it the visit opens with the best that was found, or at a plain place beside the animal
 * (`meetPlain`): a loaded machine opened the bears' link at the pad, and a slow phone is a loaded machine every day (28 December
 * 2026). The pad is only for a world without the animal, or with no ground for a vehicle near it. Nothing is looked for again.
 */
export const LINK_WAIT = 2000
// A busy machine can miss the first frame altogether. Reserve this
// much actual work for finding one picture, never for refining it.
const FIRST_LOOK_MS = 48
/** How long the last look of all holds once it is over, milliseconds: by then the animal has walked on. */
const LOOK_HOLDS = 3000

/** Read the link once. `reloaded`: this page is a reload, and not a visit that has just opened the link. `log` is the console. */
export function readLinkStart(
  query: URLSearchParams,
  log: (line: string) => void = line => console.info(line),
  reloaded = false,
  clock: () => number = () => performance.now(),
  vanity: ResolvedVanityAlias | null = null,
): LinkStart {
  const raw = query.get('meet'), invite = directMeet(query), asked = linkHour(query.get('time'))
  // A room, a seed or a world in the link is the world it means, whichever that is. Else it is its planet's public one.
  const own = ['room', 'seed', 'world'].some(key => query.has(key))
  const activeVanity = !raw && !invite && !own && !query.has('forge') ? vanity : null
  const requested = query.get('planet')?.trim().toLowerCase()
  const raceway = activeVanity?.slug === 'lunar-raceway' && (!requested || requested === activeVanity.planet)
  const direct = raceway ? { planet: 'moon', vehicle: 'buggy', config: 0 } as const : invite
  const vanityCyber = activeVanity?.meet === CYBER_MEET.vehicle
  const animal = meetAnimal(raw) ?? (activeVanity?.meet && !vanityCyber ? meetAnimal(activeVanity.meet) : undefined)
  // The aerodrome uses first-entry placement only. Reloads still restore the saved pose.
  const runway = query.get('planet') === 'moon' && raw && /^perilune(?:-low|-medium|-steep|-bank)?$/.test(raw)
  const destination = raceway ? 'perilune-access' : animal ?? invite?.vehicle ?? (vanityCyber ? CYBER_MEET.vehicle : undefined) ?? (runway ? raw : undefined)
  if (raw && !destination) log(`[meet] "${raw}" is not a destination this link knows (${MEET_LINKS.join(', ')}); starting at the pad`)
  let taken = false, restored = false, used = false, left = LINK_WAIT
  // A different ledge may be half a world away. Keep the requested local hour with the
  // final band, only for the visitor who opened the room, before anyone sees the world.
  let goatHour: number | undefined
  const lightAtBand = (world: LinkWorld, start?: MeetStart | null) => {
    if (goatHour !== undefined && world.opens && start) {
      world.setHour(planetHourFor(start.home, world.terrain.wrapSize ?? world.terrain.size, goatHour))
    }
  }
  const its: MeetEntry | undefined = animal ? MEET[animal] : undefined
  const queriedPlanet = cleanRecipeId(query.get('planet')?.trim().toLowerCase())
  const planet = direct?.planet ?? (own ? undefined : queriedPlanet ?? its?.planet ?? activeVanity?.planet)
  const card = direct?.planet ?? (
    its && planet === its.planet ? planet
      : activeVanity && (!queriedPlanet || queriedPlanet === activeVanity.planet) ? activeVanity.planet
        : undefined
  )
  const underwater = its?.underwater && (!queriedPlanet || queriedPlanet === its.planet) ? true : undefined
  const afloat = its?.afloat && (!queriedPlanet || queriedPlanet === its.planet) ? true : undefined
  const yetiVisit = animal === 'yeti' && (!queriedPlanet || queriedPlanet === its?.planet)
  // The Worker normalizes the short vehicle spelling. Dev links can arrive directly.
  const shortVehicle = yetiVisit && query.getAll('v').length === 1 && cleanKind(query.get('v'))
  if (shortVehicle && !query.has('vehicle')) query.set('vehicle', shortVehicle)
  const vehicle = vanityCyber && card === CYBER_MEET.planet ? CYBER_MEET.vehicle : undefined
  const cardLine = activeVanity ? activeVanity.guestLine : its ? `${its.lives} here.` : undefined
  const cardCta = activeVanity?.ctaLabel
  /** Null: no room for one more. Undefined: the pad, or the start as it is. */
  type Found = { start: MeetStart | null | undefined }
  // An approach starts on dust. Keep the default Perilune invitation at the loop.
  const startAt = destination === 'perilune' && query.get('entry') === 'access' ? 'perilune-access' : destination
  /** One question to the world, a view at a time where it can. */
  const ask = function* ({ terrain, aspect, others, mine }: LinkWorld, slot: number | undefined, soFar?: (one: MeetSoFar) => void): Generator<SliceStep, ReturnType<NonNullable<Terrain['meetStart']>>> {
    const steps = terrain.meetSteps?.(startAt!, aspect, others, slot, mine, soFar)
    if (!steps) return terrain.meetStart?.(startAt!, aspect, others, slot, mine)
    for (;;) { const step = steps.next(); if (step.done) return step.value; yield step.value }
  }
  const elsewhere = ({ planet: at }: LinkWorld): boolean => planet !== undefined && at !== undefined && at !== planet
  const lightFor = ({ terrain, setHour }: LinkWorld, { home, hour }: { home: number; hour?: number }): void =>
    setHour(planetHourFor(home, terrain.wrapSize ?? terrain.size, asked ?? hour ?? LINK_HOUR))
  /** `soFar` is told of every start that would do, should there be no time for a better one. */
  const taking = function* (world: LinkWorld, look: Pick<Look, 'soFar' | 'lit' | 'found'>): Generator<SliceStep, Found | undefined> {
    const { terrain, opens, setHour, slot } = world, soFar = (one: MeetSoFar) => { look.soFar = one }
    if (elsewhere(world)) { log(`[meet] the link's ${destination} is on another planet; starting at the pad`); return undefined }
    // Where it is depends on nobody's number: the visitor's own place is looked for once, when the hour is set.
    // Whoever sets the hour needs only its home and its hour for that. Those are told at once, and the whole look is made in that light.
    // Not where another band may be met: only a whole look says whose home it is.
    let start: ReturnType<NonNullable<Terrain['meetStart']>>
    if (opens) {
      let told: MeetSoFar | undefined
      const first = ask(world, undefined, one => { told = one; soFar(one) })
      for (;;) {
        const step = first.next()
        if (step.done) { start = step.value; break }
        if (told && !told.wanders) {
          first.return(undefined)
          lightFor(world, told)
          look.lit = true
          start = (yield* ask(world, undefined, soFar)) ?? told.start()
          if (start?.position) look.found = { start: start as MeetStart }
          break
        }
        yield step.value
      }
    } else start = yield* ask(world, slot, soFar)
    if (!start) { log(`[meet] no start for ${destination} in this world; starting at the pad`); return { start: undefined } }
    let light = 'the hour is left alone, this room was already running'
    if (opens) {
      const hour = asked ?? start.hour ?? LINK_HOUR
      if (animal === 'goat') goatHour = hour
      // They keep the hours of the sun over their home, so the one asked for may be elsewhere at the new hour: it is asked
      // again, and a second round settles what the first left.
      for (let round = look.lit ? 1 : 0; round < 2; round++) {
        setHour(planetHourFor(start.home, terrain.wrapSize ?? terrain.size, hour))
        look.lit = true
        start = (yield* ask(world, round > 0 ? slot : undefined, soFar)) ?? start
        if (start.position) look.found = { start: start as MeetStart }
      }
      light = `it is ${hour.toFixed(1)} by the sun there`
    }
    const a = start.animal, where = `${destination} at ${a.x.toFixed(0)}, ${a.z.toFixed(0)}`
    if (!start.position) { log(`[meet] ${where}; nowhere within reach of it to start; starting at the pad; ${light}`); return { start: undefined } }
    log(`[meet] ${where}; starting at ${start.position.x.toFixed(0)}, ${start.position.z.toFixed(0)}: ${start.note}; ${light}`)
    return { start: start as MeetStart }
  }
  const asking = function* (world: LinkWorld): Generator<SliceStep, Found | undefined> {
    const start = yield* ask(world, world.slot)
    if (!start) return undefined
    if (!start.position && world.lifting) { log('[meet] the cover lifts, and nowhere beside it is clear of everything; staying at the start chosen before'); return undefined }
    if (!start.position) { log('[meet] somebody is there already, and there is no room for one more; starting at the pad'); return { start: null } }
    log(`[meet] ${world.lifting ? 'the cover lifts' : 'somebody is there already'}; starting at ${start.position.x.toFixed(0)}, ${start.position.z.toFixed(0)}: ${start.note}`)
    return { start: start as MeetStart }
  }
  type Kind = 'take' | 'again' | 'lifting'
  interface Look {
    kind: Kind; world: LinkWorld; others: LinkWorld['others']; job: Iterator<SliceStep, void>; found?: Found
    /** Up to when its time is counted, and when it was over. */
    at: number; over?: number
    /** The best there is before the whole look is over, and whether the hour is set that it is looked for in. */
    soFar?: MeetSoFar; lit?: boolean
    /** For the console: when it began, how long it was at work itself, when it had a first picture, milliseconds, and what the ground had been asked by then. */
    began: number; work: number; first?: number; asked?: number
  }
  /** The look that is under way or over, and not yet asked for. */
  let going: Look | undefined
  /** Nobody asks for it any more: it goes no further, and sets no hour in a room they may be in by then. */
  const drop = (look: Look | undefined): void => { if (look) { end(look); look.job.return?.() } }
  /** What it took since is taken from what the link has. Not on a hidden page: nobody waits there, and it has one timer a second. */
  const count = (look: Look): void => {
    const now = clock()
    if (typeof document === 'undefined' || !document.hidden) left = Math.max(0, left - (now - look.at))
    look.at = now
  }
  const end = (look: Look): void => {
    if (look.over !== undefined) return
    count(look)
    look.over = look.at
    // So that an odd visit explains itself: little work in much time is a busy machine, and much work is a poor search.
    const asked = look.world.terrain.meetAsked, s = (ms: number) => (ms / 1000).toFixed(2)
    if (asked !== undefined) log(`[meet] looked for ${s(look.over - look.began)} s, at work for ${s(look.work)} s of it, ${Math.round((asked - (look.asked ?? 0)) / 1000)} thousand questions; ${look.first === undefined ? 'no picture before the end' : `a first picture after ${s(look.first)} s`}`)
  }
  const begin = (kind: Kind, world: LinkWorld): Look | undefined => {
    if (destination === undefined || (kind === 'take' ? taken : !used || !left)) return undefined
    const at = clock(), look: Omit<Look, 'job'> = { kind, world, others: world.others, at, began: at, work: 0, asked: world.terrain.meetAsked }
    const steps = kind === 'take' ? taking(world, look) : asking(world)
    return Object.assign(look, { job: (function* () { look.found = yield* steps })() })
  }
  /** The start of a visitor whose time is up. The hour is theirs to set still, and who keeps the sun's hours may then be elsewhere. */
  const late = ({ world, soFar, lit, found }: Look): { found: Found; says: string } => {
    if (found?.start) return { found, says: 'starting at the best place so far' }
    if (elsewhere(world)) return { found: { start: undefined }, says: 'starting at the pad' }
    const plain = () => world.terrain.meetPlain?.(startAt!, world.aspect, world.others, world.slot)
    let start = (!world.opens || lit ? soFar?.start() : undefined) ?? plain()
    if (start && world.opens && !lit) {
      lightFor(world, start)
      if (animal === 'goat') goatHour = asked ?? start.hour ?? LINK_HOUR
      start = plain() ?? start
    }
    return { found: { start }, says: start ? `starting at ${start.position.x.toFixed(0)}, ${start.position.z.toFixed(0)}: ${start.note}` : 'starting at the pad' }
  }
  /** One piece of a look. Undefined when it is over, or the link's time is: then it stays with what it has found. */
  const step = (look: Look): { wait: SliceStep } | undefined => {
    if (look.over !== undefined) return undefined
    count(look)
    // After the timer, spend only the unused part of that reserve,
    // without waiting for another frame or a worker. Check between
    // pieces, just as in the ordinary sliced search.
    const until = look.at + FIRST_LOOK_MS - look.work
    while (left || (look.kind === 'take' && !look.found && look.first === undefined && clock() < until)) {
      const began = clock(), piece = look.job.next(), now = clock()
      look.work += now - began
      if (look.soFar?.found) look.first ??= now - look.began
      if (piece.done) { end(look); return undefined }
      if (left) return { wait: piece.value }
      if (piece.value && typeof piece.value !== 'string') break
    }
    drop(look)
    const { found, says } = look.kind === 'take' ? late(look) : { found: undefined, says: 'staying at the start chosen before' }
    look.found = found
    log(`[meet] the search for ${destination} has had its ${LINK_WAIT / 1000} s; ${says}`)
    return undefined
  }
  /** A look under the cover, where nothing moves: it has most of every frame. */
  const pieces = function* (look: Look): Generator<SliceStep, void> { for (let piece = step(look); piece; piece = step(look)) yield piece.wait ?? 'task' }
  const finish = (kind: Kind, world: LinkWorld): Found | undefined => {
    const had = going
    going = undefined
    // The last look of all holds only for whom it had heard of, and not for long once it is over: on a phone the look itself
    // may take longer than that, and was then thrown away and made again in one frame. After the others comes one more.
    const holds = had?.kind === kind && (kind !== 'lifting' || clock() - (had.over ?? clock()) < LOOK_HOLDS && whom(had.others) === whom(world.others)), look = holds ? had : begin(kind, world)
    if (!holds) drop(had)
    if (look) while (step(look));
    return look?.found
  }
  return {
    asks: destination !== undefined,
    geckoVisit: destination === 'mire-gecko',
    yetiVisit, yetiRide: yetiVisit && !query.has('vehicle') ? YETI_RIDE : undefined,
    direct, card, underwater, afloat, vehicle,
    says: on => cardLine && on === card && !taken ? cardLine : undefined,
    cta: on => cardCta && on === card && !taken ? cardCta : undefined,
    orSaved: saved => {
      // Restored already, the later of the two arrival paths asks again and is told the same.
      if (destination !== undefined && !restored && (taken || !reloaded)) return false
      const back = saved()
      // Spent: a later arrival of this visit never takes the player from where they are to the animal.
      if (back) restored = taken = true
      return back
    },
    take(world) {
      const found = finish('take', world)
      if (!found) {
        if (activeVanity && destination === undefined && !elsewhere(world)) taken = true
        return undefined
      }
      taken = true
      used = found.start !== undefined
      lightAtBand(world, found.start)
      return found.start ?? undefined
    },
    again(world) {
      const start = finish(world.lifting ? 'lifting' : 'again', world)?.start
      if (world.lifting) {
        lightAtBand(world, start)
        goatHour = undefined
      }
      return start
    },
    look(world, again) {
      drop(going)
      going = begin(again ? world.lifting ? 'lifting' : 'again' : 'take', world)
      if (!going) return undefined
      // A piece that waits for something else, a worker's answer, may wait no longer than the link either.
      let timer: ReturnType<typeof setTimeout> | undefined
      return Promise.race([runSliced(pieces(going)), new Promise<void>(resolve => { timer = setTimeout(resolve, left) })]).finally(() => { clearTimeout(timer) })
    },
  }
}
