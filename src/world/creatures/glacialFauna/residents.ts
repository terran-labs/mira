/**
 * Glacial's residents (#1012): who lives here, where each one is at a moment on the room clock, and
 * the little each does about a person or a vehicle. No drawing: `index.ts` puts bodies on these
 * poses, and the tests drive a vehicle at them here without a renderer.
 *
 * Everybody follows a round planned once from the seed and the ground (`creatures/plan.ts`), so
 * every player and every late joiner sees the same Yeti on the same footfall with nothing sent.
 * The only things decided from what a client sees are the two short trips every ground animal has
 * (`creatures/visit.ts`): a young one walking over to look at somebody who has waited quietly, and
 * a standing animal taking a few paces aside for a vehicle passing close and fast, then coming
 * back. Both are walked at less than the animal's own walking pace, over the same walkable ground
 * its round was planned on. A walking animal carries on walking. There is no other reaction and no
 * faster gait to react with (owner, 18 December 2026: "Animals should never show fear").
 */
import { ASIDE_NEAR, ASIDE_SPEED, BEAR_GROUPS, CREATURE_ASIDE, CREATURE_PLANS, CREATURE_VISIT, VISIT_FAR, VISIT_NEAR, YETI_WALKERS } from '../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { creatureRoom, followCreatureTrip, proposeCreatureTrip, type CreatureTripState } from '../events'
import { buildGridSteps, type CreatureActivity, type CreatureGroup, type CreatureMember, type CreaturePlan, type GroupSpec } from '../plan'
import { creaturePose, creatureStanding, newCreaturePose, type CreatureGround, type CreaturePose } from '../pose'
import { planStepAside, planVisit, visitPlay, visitPose } from '../visit'
import type { WorldPerson } from '../../people'
import type { TerrainData } from '../../terrain/generate'
import { glacialFloraPlanSteps } from '../../terrain/glacialFlora/glacialPlacement'
import { clearCampViews } from '../../flora/campViews'
import { campPlantings, glacialFootprint } from '../../terrain/glacialFlora/plantFootprints'
import { pieceTiles, sameValue, type GroundTiles } from '../../terrain/groundTiles'
import type { WorldPlant } from '../plantClearance'
import type { HeightSampler } from '../../terrain/sampler'
import type { LeadPlan } from '../../terrain/seaLeads'
import { bearGroup, BEAR_FAMILIES } from './bearFamily'
import { BEAR_FROM_YETI, RESIDENT_PAD_CLEAR, bearHomeSteps, fishingHole, iceOrLand, reachable, surveyResidentSteps, yetiHomeSteps, type EarlierRounds, type FoundRounds, type ResidentHome, type ResidentSurvey } from './habitat'
import { yetiHallAccess } from '../../yetiCamp/cave/access'
import { waitAtBank, type Hall, type HallTrip } from './yetiHallWalk'
import { campRoundSteps, localRound } from './yetiRound'
import { CRADLE, type HarpSite } from './yetiHarpWalk'
import { HarpTurn } from './yetiHarpPlay'
import { harpTuning } from '../../yetiCamp/life/harpTune'
import { campContact, campPassage, reserveSeats, seatFamily } from './yetiPassage'
import { coatRadius, yetiCrowd, type Disc } from './yetiCrowd'
import { hearthWelcome, type Greeting } from './yetiGreeting'
import { atFire, type YetiGathering, type YetiPoint } from './yetiLife'
import { YETI_BASE_MIN_EDGE } from './yetiVista'
import { yetiGroup } from './yetiSpecies'
import { pathWays, roundThePieces, waysOf, type Way } from '../ways'
import type { WorldFaunaContext } from '../worldFauna'
import { campClearing, dry, gatheringSiteSteps, nearbySiteSteps } from '../../yetiCamp/life/site'

export interface ResidentPlans {
  /** The family's home, and each bear group's, where the ground allowed one. */
  yeti?: ResidentHome
  /** The camp, chosen once for the whole cast and the family. */
  gathering?: YetiGathering
  hall?: { access: Hall; trip: HallTrip }
  /** Whole-family rest in the group clock, including a stopped evening. */
  campRest?: { arrive: number; leave: number }
  syncCamp?: () => void
  /** The ice harp and the one who plays it in the evening, where there is room for one (#1437). */
  harp?: HarpSite
  bears: (ResidentHome | undefined)[]
  /** The shores the bears were tried at (`leadsMoveBears`). */
  shores: ResidentSurvey['shores']
  /** The rounds as they were found, and how long they linger: the next plan takes over what still holds. */
  found: { rounds: FoundRounds; linger: number }
  /** They go round a piece (ways.ts `roundThePieces`). `unbuilt`: the rounds found before that, as if nothing were built. */
  displaced?: boolean
  unbuilt?: ResidentPlans['found']
  /** One plan per room record key. A group with no home is present and empty, so indices hold. */
  yetiPlan: CreaturePlan
  bearPlan: CreaturePlan
  /** Where each bear group fishes, by group. */
  holes: ({ stop: number; x: number; z: number } | undefined)[]
}

const nobody = (spec: GroupSpec): CreatureGroup => ({ id: spec.id, stops: [], members: [], cycle: 60, phase: 0 })

/** Metres round the hearth that the camp lies on: its back wall stands nearly nine away. */
export const CAMP = 13

/** All the ground they walk and rest on, the evening at the harp and the visit to the hall too, whether or not the day is long enough for them. */
export function* residentWays({ yetiPlan, bearPlan, gathering, holes, harp, hall }: ResidentPlans): Generator<Way> {
  yield* waysOf(yetiPlan, bearPlan)
  // The camp and the holes in the ice, whoever is at them.
  if (gathering) yield { x: gathering.hearth.x, z: gathering.hearth.z, radius: CAMP }
  for (const hole of holes) if (hole) yield { x: hole.x, z: hole.z, radius: 1 }
  if (harp) {
    const { player: { index, out, back } } = harp
    yield { x: harp.x, z: harp.z, radius: CRADLE }
    for (const { path } of [out, back]) yield* pathWays(path, coatRadius(index))
  }
  if (hall) for (const { i, path } of hall.trip.lanes) yield* pathWays(path, coatRadius(i))
}

/** Everybody's plan in a world a player may have built in. `earlier`: the one they live by, for the rounds in it that still hold. */
export function* settledPlanSteps(ctx: Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear' | 'unbuilt' | 'plants' | 'leads'>, linger = 1,
  earlier?: { plans: ResidentPlans; untouched: EarlierRounds['untouched'] }): Generator<SliceStep, ResidentPlans> {
  let unbuilt: ResidentPlans['found'] | undefined
  const { plan, displaced } = yield* roundThePieces(ctx, function* ({ data, sampler, clear, plants, leads }, built) {
    // Rounds found among the pieces are none for a plan without them, nor the other way about.
    const from = earlier?.plans, found = from && (built ? from.displaced && from.found : from.displaced ? from.unbuilt : from.found)
    let known = found ? { plans: { found }, untouched: earlier!.untouched } : undefined
    if (!known && built && unbuilt) {
      // A moment ago they were found as if nothing were built, and a round no piece comes near is the same with the pieces there.
      const pieces = pieceTiles(data.built ?? [], data.size)
      known = { plans: { found: unbuilt }, untouched: (asked: GroundTiles) => !pieces.meets(asked) }
    }
    const plans = yield* residentPlanSteps(data, sampler, linger, clear, undefined, plants, leads, known, built)
    if (!built) unbuilt = plans.found
    return plans
  }, residentWays)
  return Object.assign(plan, { displaced, unbuilt: displaced ? unbuilt : undefined })
}

/** Plan everyone. Pure: the same world and settings give the same residents on every client. */
export function planResidents(...args: Parameters<typeof residentPlanSteps>): ResidentPlans {
  return drain(residentPlanSteps(...args))
}

/** `planResidents`, a piece at a time (#866). */
export function* residentPlanSteps(data: TerrainData, sampler: HeightSampler, linger = 1,
  clear?: (x: number, z: number, radius: number) => boolean, bare?: typeof clear,
  plants?: readonly WorldPlant[], leads?: LeadPlan | null,
  earlier?: { plans: Pick<ResidentPlans, 'found'>; untouched: EarlierRounds['untouched'] },
  built?: (x: number, z: number, radius: number) => boolean): Generator<SliceStep, ResidentPlans> {
  const known = earlier?.plans.found.linger === linger ? { rounds: earlier.plans.found.rounds, untouched: earlier.untouched } : undefined
  plants ??= (yield* glacialFloraPlanSteps(sampler)).map(glacialFootprint)
  const planting = campPlantings.get(plants[0])?.survey ?? plants
  const survey = yield* surveyResidentSteps(data, sampler, clear, planting, leads, known)
  yield
  const yeti = yield* yetiHomeSteps(data, sampler, survey, (x, z) => yetiGroup({ x, z }, linger))
  yield
  const bears = yield* bearHomeSteps(data, sampler, survey, yeti, BEAR_FAMILIES.map((_, g) => (x: number, z: number) => bearGroup(g, { x, z }, linger)))
  yield
  const world = survey.worldAt(false)
  if (bare) world.clear = (x, z, r) => survey.free(x, z, r) && bare(x, z, r)
  let hall: ResidentPlans['hall'], harp: HarpSite | undefined
  let gathering: YetiGathering | undefined, round: ReturnType<typeof localRound> | undefined
  if (yeti) {
    // The old walk decides whether a site fits. Clearing its view earlier
    // could make a previously rejected site win and move the camp.
    const before = { ...yeti.group, members: yeti.group.members.map(m => ({ ...m })), stops: yeti.group.stops.slice() }
    const meadow = { plants: planting, seed: data.seed, ground: world.ground, clear }
    const clearPlants = campClearing(data.size, planting, survey.trunks)
    // An open walking approach may require a different meadow. Preserve
    // the space base setback on alternate sites, including the local round.
    const clearSite = (site: YetiGathering) => clearPlants(site) && !(data.spaceBases ?? []).some(base =>
      survey.apart(site.hearth.x, site.hearth.z, base.x, base.z) <
        YETI_BASE_MIN_EDGE + Math.max(base.footprintRadius, base.gradeRadius ?? 0))
    const accessible = (s: YetiGathering) => reachable(survey.reach, data.size, s.parking.x, s.parking.z)
    let local: YetiGathering | undefined, partial: YetiGathering | undefined, original = true
    // If a plant displaces the old camp, every alternative must pass
    // the extra car access and footpath checks, even at the same stop.
    const accept = (site: YetiGathering) => {
      if (clearSite(site)) return true
      original = false
      return false
    }
    for (const site of gatheringSiteSteps(data.seed, yeti, world, data, accept)) {
      yield
      if (!site) continue
      const reachableByCar = accessible(site)
      if (!original && !reachableByCar) continue
      seatFamily(site, world.ground)
      round = yield* campRoundSteps(yeti, site, data.size, undefined, meadow)
      if (round) { gathering = site; break }
      if (reachableByCar) { local = site; partial ??= site }
      original = false
    }
    if (!round) {
      let attempts = 0
      // A route search plans ten walkers. Bound the extra work at entry.
      for (const candidate of nearbySiteSteps(data.seed, yeti, world, data)) {
        yield
        if (!candidate) continue
        const { site, clearRound } = candidate
        if (!clearSite(site) || !accessible(site)) continue
        local ??= site
        if (!clearRound) continue
        seatFamily(site, world.ground)
        round = yield* campRoundSteps(yeti, site, data.size, undefined, meadow)
        if (round) { gathering = site; break }
        partial ??= site
        if (++attempts === 2) break
      }
      // Prefer a site that fits every walker. If none does, leave only
      // the blocked walkers at the fire, with their seats still reserved.
      if (!round && partial) {
        round = yield* campRoundSteps(yeti, partial, data.size, undefined, meadow, true)
        if (round) gathering = partial
      }
      if (!round && !local) {
        const pad = data.layout.spawns[0] ?? { x: 0, z: 0 }
        for (const candidate of nearbySiteSteps(data.seed, yeti, world, data, 'outer')) {
          yield
          if (!candidate) continue
          const { site } = candidate
          const { x, z } = site.hearth
          if (!clearSite(site) || !accessible(site) || !reachable(survey.reach, data.size, x, z)) continue
          if (survey.apart(x, z, pad.x, pad.z) <= RESIDENT_PAD_CLEAR ||
            bears.some(b => b && survey.apart(x, z, b.x, b.z) <= BEAR_FROM_YETI)) continue
          // This family lives at the fire. Centre its clock, drawing range
          // and steps aside here, within the clearing we checked for plants.
          yeti.x = x
          yeti.z = z
          yeti.kind = 'open'
          yeti.spec = yetiGroup(site.hearth, linger)
          yeti.group.grid = yield* buildGridSteps(world, { ...yeti.spec, home: { x, z, radius: 10 } })
          local = site
          break
        }
      }
      if (!round && local) {
        gathering = { ...local, local: true }
        seatFamily(gathering, world.ground)
        round = localRound(yeti, gathering, data.size)
      }
    }
    if (gathering) {
      yield
      const moved = yield* clearCampViews(gathering, sampler, plants)
      yield
      if (moved && !gathering.local) {
        yeti.group = before
        round = yield* campRoundSteps(yeti, gathering, data.size, undefined, { ...meadow, plants }, true)
        if (!round) {
          gathering.local = true
          round = localRound(yeti, gathering, data.size)
        }
      }
    }
    if (gathering && round) {
      yield
      const access = yetiHallAccess(data, sampler, built)
      if (access) {
        const trip = yield* round.connect(gathering, { ...meadow, plants }, access)
        if (trip) hall = { access, trip }
      }
      yield
      const free = (x: number, z: number, r: number) => survey.free(x, z, r) && (survey.trunks?.circle(x, z, r) ?? true) &&
        dry(data, x, z, r) && (!clear || clear(x, z, r)) && (!bare || bare(x, z, r))
      harp = yield* round.addHarp({ site: gathering, meadow: { ...meadow, plants }, ground: world.ground, free,
        seed: data.seed, size: data.size }, harpTuning(gathering.seed).verse)
    }
  }
  if (gathering && yeti) reserveSeats(gathering, yeti.group)
  return {
    yeti, bears, shores: survey.shores, found: { rounds: survey.rounds, linger }, gathering, hall, harp, campRest: round?.rest, syncCamp: round?.sync,
    yetiPlan: { groups: [yeti?.group ?? nobody(yetiGroup({ x: 0, z: 0 }, linger))] },
    bearPlan: { groups: bears.map((home, g) => home?.group ?? nobody(bearGroup(g, { x: 0, z: 0 }, linger))) },
    holes: bears.map(home => home && fishingHole(sampler, home.group)),
  }
}

/**
 * Whether everybody in two plans lives by the same: homes, rounds, camp and fishing holes, each on the day's clock as it is.
 * How a way is checked for trunks, slopes and other people's seats is not compared, for every plan makes those checks of its own:
 * whoever goes on by the old plan takes them from the new one (`walkBy`). The walk to the hall is compared by its times, for on a
 * short day nobody takes it and it is in no round.
 */
export const samePlans = (a: ResidentPlans, b: ResidentPlans): boolean => sameValue(livesBy(a), livesBy(b))
/** What `samePlans` compares. */
export function livesBy(p: ResidentPlans) {
  p.syncCamp?.()
  const group = ({ grid, ...g }: CreatureGroup) => ({ ...g, grid: grid && { ...grid, clearPath: !!grid.clearPath, even: !!grid.even } })
  return {
    homes: [p.yeti, ...p.bears].map(h => h && [h.x, h.z, h.kind, h.spec.home]),
    groups: [...p.yetiPlan.groups, ...p.bearPlan.groups].map(group), gathering: p.gathering, rest: p.campRest, holes: p.holes,
    harp: p.harp,
    hall: p.hall && [p.hall.access.seats, p.hall.trip.outward, p.hall.trip.inward, p.hall.trip.shared],
  }
}

/** Go on by `plans` on the world `next`, its equal, was planned on. */
export function walkBy(plans: ResidentPlans, next: ResidentPlans): void {
  plans.shores = next.shores
  plans.found = next.found
  plans.unbuilt = next.unbuilt
  plans.displaced = next.displaced
  for (const plan of ['yetiPlan', 'bearPlan'] as const) for (const [g, { grid }] of plans[plan].groups.entries()) {
    if (!grid) continue
    const fresh = next[plan].groups[g].grid
    grid.clearPath = fresh?.clearPath
    grid.even = fresh?.even
  }
}

/** One resident who walks a round. */
export interface Resident extends CreatureTripState {
  kind: 'yeti' | 'bear'
  plan: CreaturePlan
  planKey: number
  group: number
  index: number
  member: CreatureMember
  pose: CreaturePose
  /** The ground it walks: the land, and for a bear the top of the sea ice too. */
  ground: CreatureGround
  /** The one of its group who walks over to a patient visitor. */
  curious: boolean
  /** What it is doing at the place it is at or heading for. */
  activity: CreatureActivity
  /** How alert a visit has it, 0 to 1, or -1 on its round; and how playful its greeting is. */
  visiting: number
  greeting?: Greeting
  play: number
  /** The times before which it will not consider another visit, or another step aside. */
  settled?: number
  aside?: number
  /** Set by whoever draws it: false while it may not leave its seat (a carrier whose child is down). */
  free: boolean
  /** A late driver must wait for this walk through the shelter entrance. */
  crossingMouth?: boolean
  /** Where this walker is seated while a vehicle occupies the usual place. */
  spareSeat?: YetiPoint
  yielding?: boolean
  /** Time left at the fire on the original round while rising to let a car past. */
  seatUntil?: number
  /** Put down beside its place after the hour was set, since a vehicle stood there. It stops for vehicles until it is back on its round. */
  beside?: boolean
}

/** How fast each vehicle is going and how long it has been unhurried, by id. */
interface Calm { x: number; z: number; ax: number; az: number; since: number; speed: number; seen: number }

export class Residents {
  readonly all: Resident[] = []
  readonly yeti: Resident[] = []
  readonly bears: Resident[] = []
  private readonly calm = new Map<number, Calm>()
  private readonly passage?: ReturnType<typeof campPassage>
  private readonly separate: ReturnType<typeof yetiCrowd>
  private readonly welcome?: ReturnType<typeof hearthWelcome>
  /** Whose turn it is at the ice harp (#1437). */
  readonly harp?: HarpTurn
  private readonly parked: Disc[] = []
  private vehicles: readonly WorldPerson[] = []
  private readonly standing = { x: 0, z: 0, hx: 1, hz: 0 }

  /** Only a witness to the cut carries a wait across the change of plans. */
  crossing(next: ResidentPlans) {
    const was = this.plans.hall, now = next.hall
    if (!was || !now || !(was.trip.blocked || now.trip.blocked || this.waiting?.size)) return
    const waits = new Map<number, ReturnType<typeof waitAtBank>>()
    for (const one of this.yeti) if (was.trip.includes(one.index)) {
      waits.set(one.index, waitAtBank(one, now.access, now.trip.blocked))
    }
    return waits
  }

  constructor(readonly plans: ResidentPlans, sampler: HeightSampler, private readonly wrapSize = 0,
    readonly waiting?: Map<number, ReturnType<typeof waitAtBank>>) {
    const land: CreatureGround = (x, z) => sampler.heightAt(x, z)
    const ice: CreatureGround = (x, z) => iceOrLand(sampler.heightAt(x, z))
    const add = (kind: Resident['kind'], plan: CreaturePlan, planKey: number, group: number, ground: CreatureGround, curious: number) => {
      for (const [index, member] of plan.groups[group].members.entries()) {
        const one: Resident = {
          kind, plan, planKey, group, index, member, ground, curious: index === curious, activity: 'look',
          pose: newCreaturePose(member.spec.species.legs.length), visiting: -1, play: 0, free: true,
        }
        this.all.push(one)
        ;(kind === 'yeti' ? this.yeti : this.bears).push(one)
      }
    }
    // The first adolescent visits while the small children stay with the elder.
    add('yeti', plans.yetiPlan, CREATURE_PLANS.glacialYeti, 0, land, 2)
    const hall = plans.hall
    if (hall) for (const one of this.yeti) {
      if (hall.trip.includes(one.index)) one.ground = (x, z) => hall.trip.active ? hall.access.floorAt(x, z) : land(x, z)
    }
    this.separate = yetiCrowd(this.yeti, plans.gathering, (one, x, z, near) => this.takenByCar(one, x, z, near))
    if (plans.gathering) this.passage = campPassage(plans.gathering, this.yeti, wrapSize)
    if (plans.gathering) this.welcome = hearthWelcome(plans.gathering, this.yeti, wrapSize, plans.harp?.player.index)
    if (plans.gathering && plans.harp) {
      this.harp = new HarpTurn(plans.harp, plans.yetiPlan.groups[0], plans.gathering.seed)
    }
    for (let g = 0; g < plans.bearPlan.groups.length; g++) add('bear', plans.bearPlan, CREATURE_PLANS.glacialBears, g, ice, g === 0 ? 1 : -1)
    if (plans.yetiPlan.groups[0].members.length > YETI_WALKERS || plans.bearPlan.groups.some((group, g) => group.members.length > (BEAR_GROUPS[g] ?? 0))) {
      throw new Error('Glacial residents outnumber their room record shape')
    }
  }

  private dx(from: number, to: number): number { return this.wrapSize > 0 ? wrapDelta(from, to, this.wrapSize) : to - from }
  private dist(ax: number, az: number, bx: number, bz: number): number { return Math.hypot(this.dx(ax, bx), this.dx(az, bz)) }

  /** How fast vehicle `id` has been going, averaged over a quarter second, m/s. */
  speedOf(id: number): number { return this.calm.get(id)?.speed ?? 0 }
  /** Seconds vehicle `id` has stayed within a metre of where it stopped. */
  parkedFor(id: number, now: number): number { const c = this.calm.get(id); return c ? now - c.since : 0 }

  /** Note where every vehicle is this frame. `now` is any clock in seconds that only moves forward. */
  watch(vehicles: readonly WorldPerson[], now: number, dt: number): void {
    this.passage?.watch(vehicles, dt)
    for (const person of vehicles) {
      if (!Number.isFinite(person.x + person.z)) continue
      const was = this.calm.get(person.id)
      if (!was) { this.calm.set(person.id, { x: person.x, z: person.z, ax: person.x, az: person.z, since: now, speed: 0, seen: now }); continue }
      was.seen = now
      if (dt > 0 && dt < .6) was.speed += (this.dist(was.x, was.z, person.x, person.z) / dt - was.speed) * Math.min(1, dt * 4)
      was.x = person.x; was.z = person.z
      if (this.dist(was.ax, was.az, person.x, person.z) > 1) { was.ax = person.x; was.az = person.z; was.since = now }
    }
    if (this.calm.size > vehicles.length + 16) for (const [id, entry] of this.calm) if (now - entry.seen > 30) this.calm.delete(id)
  }

  /**
   * Put one resident where it is at room time `shown`, and let it begin a visit or a step aside if
   * one is due. `now` is the clock `watch` was given. With `frozen` nothing new is decided.
   */
  advance(one: Resident, shown: number, now: number, people: readonly WorldPerson[], vehicles: readonly WorldPerson[], frozen = false): void {
    if (one.kind === 'yeti') {
      this.harp?.at(shown)
      this.vehicles = vehicles
      this.welcome?.(shown, people, vehicles, frozen)
    }
    this.sample(one, shown, now, people, vehicles, frozen)
    if (one.kind !== 'yeti') return
    this.separate(one, shown, this.carsFor(one, vehicles))
    if (this.harp?.player === one.index) this.harp.settle(shown, one.pose)
  }

  /** Whether a vehicle stands at x, z, or with `near` so close to it that this one would stop for it there. */
  private takenByCar({ index, member, ground }: Resident, x: number, z: number, near: boolean): boolean {
    const reach = coatRadius(index), { gathering } = this.plans, at = { x, y: ground(x, z), z }
    return this.vehicles.some(car => {
      if (!Number.isFinite(car.x + car.z)) return false
      const d = this.dist(x, z, car.x, car.z)
      if (near && d < reach + this.discOf(car)) return true
      return car.chassis && gathering ? campContact(car, at, reach, 2 * member.spec.scale, gathering, this.wrapSize, true) : d < reach + (car.radius ?? 0)
    })
  }

  /** Outside the soft shield too, which would push the car away as he came near. */
  private discOf(car: WorldPerson): number { return Math.max(2.2, car.radius ?? 0) + .45 }

  /** The harp's player stops for a car on its way or on its mark. Once it plays, it stays where it is. So does one put down beside its place. */
  private carsFor(one: Resident, vehicles: readonly WorldPerson[]): readonly Disc[] | undefined {
    const player = this.plans.harp?.player, { pose } = one
    const plays = player?.index === one.index && !(this.harp?.playing && this.harp.player === one.index) && this.dist(pose.x, pose.z, player.x, player.z) <= 16
    if (!plays && !one.beside) return
    this.parked.length = 0
    for (const car of vehicles) {
      if (!Number.isFinite(car.x + car.z) || this.speedOf(car.id) > 1.2 || !(car.radius! > .4 || car.chassis)) continue
      if (!(plays && this.dist(player.x, player.z, car.x, car.z) <= 18) && !(one.beside && this.dist(pose.x, pose.z, car.x, car.z) <= 18)) continue
      const x = pose.x + this.dx(pose.x, car.x), z = pose.z + this.dx(pose.z, car.z)
      this.parked.push({ x, z, oldX: x, oldZ: z, radius: this.discOf(car) })
    }
    return this.parked
  }

  private sample(one: Resident, shown: number, now: number, people: readonly WorldPerson[], vehicles: readonly WorldPerson[], frozen: boolean) {
    const { plan, planKey, group, index, pose, ground } = one
    one.activity = creaturePose(plan, group, index, shown, ground, pose)
    one.spareSeat = undefined
    one.yielding = false
    one.seatUntil = undefined
    const wait = one.kind === 'yeti' && this.waiting?.get(index)
    if (wait) {
      if (wait(one, shown)) return
      this.waiting!.delete(index)
    }
    const byFire = one.kind === 'yeti' && atFire(this.plans.gathering, index, pose.x, pose.z)
    if (one.kind === 'yeti') this.passage?.approach(one, byFire, frozen)
    if (byFire && !one.member.legs.length) {
      one.activity = 'rest'
      pose.since = pose.until = 60
      pose.rest = 1
      pose.graze = pose.look = 0
    }
    one.visiting = -1; one.play = 0
    if (one.greeting) {
      one.greeting.pose(shown, this.yeti, vehicles, this.wrapSize)
      return
    }
    // The hall seats and the walk through the entrance are reserved.
    // The outdoor visit grid describes the mountain above the hall.
    if (one.kind === 'yeti' && this.plans.hall?.trip.active && this.plans.hall.trip.includes(index) &&
      this.plans.hall.access.inside(pose.x, pose.z)) return
    // Nobody is called away from the harp, and nobody sits down at it.
    if (one.kind === 'yeti' && this.harp?.player === index) {
      pose.graze = pose.rest = pose.drink = 0
      return
    }
    if (!frozen) followCreatureTrip(plan, planKey, group, index, shown, one)
    const agreeing = creatureRoom(), herd = plan.groups[group], standing = this.standing
    // A resident starts sitting down on return, even if its scheduled rest
    // began minutes ago. Booking another trip must not erase that return
    // while the resident is still settling into its seat.
    const returned = one.trip && shown >= one.trip.end ? one.trip.end : one.tripEnd
    if (returned !== undefined && shown >= returned && shown - returned < pose.since) {
      pose.since = shown - returned
      pose[one.activity] *= Math.min(1, pose.since / 1.6)
    }
    if (byFire && !one.trip && !pose.moving && this.passage?.yieldSeat(one, frozen)) {
      one.yielding = true
      return
    }
    if (one.trip) {
      const { start, out } = one.trip
      const seated = pose[one.activity]
      one.visiting = visitPose(herd, one.trip, shown, ground, pose)
      // A resting cub or elder rises while drawing in its feet. visitPose clears
      // the stop action at once, before the first step has even started.
      const rise = out.pre + .25 * out.ramp
      if (shown >= start && shown - start < rise) {
        pose[one.activity] = seated * (1 - (shown - start) / rise)
      }
      if (one.visiting >= 0) one.play = visitPlay(one.trip, shown)
      if (!frozen && shown >= one.trip.end) { one.tripEnd = one.trip.end; one.trip = undefined }
    // A visit can start on a daytime walk. From the seats the direct
    // route would cross the fire or another sitter, even by day.
    } else if (!byFire && !frozen && one.curious && one.free && !pose.moving && pose.since > 2 && shown > (one.settled ?? 0)) {
      const spare = creatureStanding(plan, group, index, shown, standing) - 3
      let guest: WorldPerson | undefined, best = VISIT_FAR
      if (spare > 9) for (const person of people) {
        if (!Number.isFinite(person.x + person.z)) continue
        if (agreeing && !agreeing.speaksFor(person.id)) continue
        const d = this.dist(standing.x, standing.z, person.x, person.z)
        if (d > VISIT_NEAR && d < best && this.parkedFor(person.id, now) > 3) { best = d; guest = person }
      }
      if (guest) {
        const gx = standing.x + this.dx(standing.x, guest.x), gz = standing.z + this.dx(standing.z, guest.z)
        // In a room the visit is proposed, and plays only once the room's record comes back.
        let planned: boolean
        // It stops wide of a parked vehicle's nose, where the driver can see it (visit.ts).
        const parked = guest.heading === undefined ? undefined : { heading: guest.heading, hull: guest.hull }
        if (agreeing) planned = Boolean(proposeCreatureTrip(plan, planKey, group, index, CREATURE_VISIT, shown, gx, gz, guest.id, parked))
        else {
          one.trip = planVisit(herd, index, standing, Math.ceil(shown * 2) / 2, gx, gz, spare, undefined, parked)
          one.visitor = guest.id
          planned = Boolean(one.trip)
        }
        one.settled = planned ? shown + spare : shown + 4
      }
    }
    // Anyone standing makes room for a vehicle passing close and fast, at a walk, and takes no
    // further notice of it. This is the whole of what a vehicle can make a resident do.
    if (!frozen && !one.trip && one.free && !pose.moving && shown > (one.aside ?? 0)) for (const person of vehicles) {
      if (!Number.isFinite(person.x + person.z)) continue
      if (this.speedOf(person.id) < ASIDE_SPEED || this.dist(pose.x, pose.z, person.x, person.z) > ASIDE_NEAR) continue
      if (agreeing && !agreeing.speaksFor(person.id)) continue
      one.aside = shown + 6
      const spare = creatureStanding(plan, group, index, shown, standing) - 3
      if (spare > 5) {
        const vx = standing.x + this.dx(standing.x, person.x), vz = standing.z + this.dx(standing.z, person.z)
        // Played here even if the room refuses it, so the animal still makes room for this vehicle.
        if (agreeing) one.pending = proposeCreatureTrip(plan, planKey, group, index, CREATURE_ASIDE, shown, vx, vz, person.id)
        else one.trip = planStepAside(herd, index, standing, Math.ceil(shown * 2) / 2, vx, vz, spare)
        // A circling driver can put the escape point inside a windbreak.
        // If no walk was booked, try again at the next half-second instead
        // of ignoring the car for an entire lap.
        if (byFire && !one.trip && !one.pending) one.aside = shown + .5
      }
      one.visitor = undefined
      break
    }
  }

  dispose(): void { this.calm.clear(); this.all.length = this.yeti.length = this.bears.length = 0 }
}
