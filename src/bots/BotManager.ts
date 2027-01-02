import { MAX_WORLD_VEHICLES, params, worldSeed } from '../../shared/params'
import { fleetBuild, fleetKind, fleetPaint, onRift } from './fleet'
import { uniqueBotName } from '../ui/data/names'
import { attachVehicleEffects } from '../vehicles/effects'
import { Vector3, type Mesh, type Object3D } from 'three/webgpu'
import { vehiclePartsWait } from '../core/lateVehicleParts'
import { longFrames } from '../core/longFrames'
import { settleAfterReshape } from '../core/worldEntry'
import type { CoveredWarm, Game, System } from '../core/Game'
import { qualityBudget } from '../core/quality'
import { canonicalVehicleKind, type VehicleKind } from '../vehicles'
import { swapPlacement } from '../vehicles/swap'
import { VehicleHidden, type Vehicle } from '../vehicles/Vehicle'
import { RoundCull } from '../vehicles/roundCull'
import { settled } from '../vehicles/unseenBody'
import { BotBrain, isSafeGround, type BotMatch, type BotTerrain } from './BotBrain'
import { BotRenderWarm } from './BotRenderWarm'
import { botCount, botsKeepCount, botsSpawnNearPlayer, fleet, spawnRadius } from './params'
import { flatDistXZ, HUMAN_CLEAR_RADIUS, resolveMaterializationSpot, SPAWN_CLEARANCE, type MaterializationOccupant, type MaterializationSurface } from '../world/terrain/spawn'
import { Daydream } from './Daydream'
import { Mind } from './mind/Mind'
import { createPilot } from './pilot'
import { createNavigator, pointsOfInterest, type PointOfInterest, type GridNavigator } from './nav'
import type { BotGearHooks } from './gear'
import { BotRaces, type BotRaceHooks } from './races'
import type { RaceState } from '../../shared/protocol'
import { BotPacer, BudgetHysteresis } from './pacing'
import { assignTargets, type Candidate } from './tactics'
import { difficultyScale, PER_PERSON, skill } from './skills'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { BOT_TRAITS, cleanBotKind, shiftBotOverrides, type BotTraits, type BotVehicleKind } from '../../shared/protocol'
import type { Personality } from './mind/personality'
import { ChoreoHandle } from './choreoHandle'
// Choreography's parameters on the registry from the start, to tune before any timeline plays.
import './choreoParams'
import { pathBotSource, setPathBotSource } from '../core/cameraPathShared'
import { activeWhaleSharks } from '../world/water/whaleSharks/active'
import { sharkKey } from '../world/water/whaleSharks/WhaleSharks'
import { anchorOf, newPose } from '../world/water/whaleSharks/pose'
import { botsCreatureTrips, whaleSharksOn } from '../../shared/whaleSharkParams'
import { hashString, seededRandom } from './random'
import { inArchClearing } from '../world/arch/archClearing'
import type { ArchSite } from '../world/arch/contract'
import { CreatureEncounter, ENCOUNTER_REACH, type CreatureEncounterSpeaker, type CreatureTarget, type CreatureTowHooks } from './play/CreatureEncounter'

/** The arrival effect (src/vehicles/effects/Materialize.ts), as far as bots use it. */
export interface BotArrivalEffect {
  begin(vehicle: Vehicle, options?: { at?: Vector3; heading?: number; hold?: boolean; holdSeconds?: number; stack?: boolean; spill?: { x: number; y: number; z: number }; carry?: { linvel: { x: number; y: number; z: number }; angvel: { x: number; y: number; z: number } } }): Promise<void>
  /** The arrival in reverse, look only; resolves when the vehicle can be removed inside the cloud. */
  depart?(vehicle: Vehicle, options?: { holdSeconds?: number }): Promise<void>
  cancel(vehicle: Vehicle): void
}
export type ArrivalGate = 'playing' | 'idle' | 'closed'

export class BotManager implements System {
  readonly warmInLobby = true
  private readonly bots: Vehicle[] = []
  private readonly covered: BotRenderWarm
  private readonly brains: BotBrain[] = []
  private readonly effects = new Map<Vehicle, () => void>()
  private gearHooks: BotGearHooks | null = null
  setGear(hooks: BotGearHooks | null) {
    this.gearHooks = hooks
    for (const brain of this.brains) brain.setGear(this.remote ? null : hooks)
  }
  private creatureSpeaker: CreatureEncounterSpeaker | null = null
  private creatureTow: CreatureTowHooks | null = null
  private creatureTrip: {
    brain: BotBrain
    sharks: NonNullable<typeof activeWhaleSharks>
    plan: ReturnType<NonNullable<typeof activeWhaleSharks>['currentPlan']>
    family: number
    member: number
    activity: CreatureEncounter
  } | null = null
  private creatureCheck = 0
  private readonly creatureRandom = seededRandom(hashString(`creature:${worldSeed.value}`))
  private readonly creaturePose = newPose()
  private readonly creatureTail = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }

  setCreatureEncounterSpeaker(speaker: CreatureEncounterSpeaker | null): void { this.creatureSpeaker = speaker }

  setCreatureTow(hooks: CreatureTowHooks | null): void {
    this.endCreatureTrip()
    this.creatureTow = hooks
  }

  private endCreatureTrip(): void {
    const trip = this.creatureTrip
    if (!trip) return
    trip.brain.creatureGoal = null
    trip.sharks.encounterInterest = null
    trip.activity.release()
    this.creatureTrip = null
  }

  private nextBotId = 0
  /** Lowest slot-id offset for the current hosting term; advances on remote takeover so new terms spawn fresh ids. */
  private botIdBase = 0
  /** Paces arrivals and measures what this device carries (see pacing.ts). */
  readonly pacer = new BotPacer()
  /** Bots may arrive only while this is true: driving, not entering a world or in the menus. */
  /**
   * Whether bots may arrive now: 'playing' (the host is in the world: arrivals are judged by
   * their frames), 'idle' (the host is in the lobby or a menu: they still arrive, unjudged, so
   * a room's bots never depend on its host looking at the game) or 'closed' (a descent or an
   * ascent is running, where an arrival would cost a frame of the transition).
   */
  private gate: () => ArrivalGate = () => 'playing'
  setArrivalGate(gate: () => ArrivalGate) { this.gate = gate }
  private effect: BotArrivalEffect | null = null
  /** Bots arrive in the arrival cloud and leave in it. Without one they appear and go plainly. */
  setArrivalEffect(effect: BotArrivalEffect | null) { this.effect = effect }
  /** A bot being built and compiled before it appears; at most one at a time. */
  private arriving = false
  /** Bots on their way out, still in the scene inside their cloud. */
  /** Bots on their way out, with the brain still driving each until its cloud has gathered. */
  private readonly leaving = new Map<Vehicle, BotBrain>()
  /** Changes when the world is rebuilt, so an arrival started on the old one is dropped. */
  private world = 0
  private targets: readonly Vehicle[]
  private readonly allVehicles: Vehicle[] = []
  private readonly getAllVehicles = (): readonly Vehicle[] => this.allVehicles
  private syncAllVehicles(): void {
    this.allVehicles.length = 0
    for (let i = 0; i < this.targets.length; i++) this.allVehicles.push(this.targets[i])
    for (let i = 0; i < this.bots.length; i++) this.allVehicles.push(this.bots[i])
  }
  private disposed = false
  private isRemote = false
  /** What networking last asked for; capture mode overrides it (setCapture). */
  private netRemote = false
  /** Networking owns inputs and rescue decisions on non-host clients. */
  get remote() { return this.isRemote }
  set remote(value: boolean) { this.netRemote = value; this.applyRemote() }
  /** As networking's setter always did, re-asserting remote clears again; capture mode keeps the bots local. */
  private applyRemote() {
    const value = this.netRemote && !this.capture
    const was = this.isRemote
    this.isRemote = value
    if (value) {
      this.raceUnderway = false
      this.races.setHooks(null)
      this.clearBots()
      this.clearBotOverrides()
      this.botIdBase = this.nextBotId
      this.pacer.restart()
    } else if (was) {
      this.pacer.restart()
      this.budgetHold.reset()
      this.races.setHooks(this.raceHooks)
    }
  }
  suspendDiagnosticPacing = false
  private playerCount = 1
  setPlayerCount(count: number): void {
    this.playerCount = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1))
    // Someone joined a room this client is filming in: its local bots would double the host's.
    if (this.capture && this.playerCount > 1) {
      console.warn('Capture mode ended: another player joined the room')
      this.choreo.stop()
      this.endCapture(true)
    }
    // The game's own capture (Game.beginCapture) ends now too, not at the tool's next frame: a
    // stalled tool would otherwise leave this player frozen in front of whoever just arrived.
    if (this.playerCount > 1 && this.game.capturing) this.game.endCapture('another player joined the room')
  }
  get roomBotCap(): number {
    return Math.max(0, MAX_WORLD_VEHICLES - this.playerCount)
  }
  get vehicles(): readonly Vehicle[] { return this.bots }
  /** The player's own vehicle, as the bots see it (choreography places it only when a scene asks). */
  get localPlayer(): Vehicle { return this.player }
  /**
   * Capture mode for filmed shots (issue 535): exactly `count` bots whatever the quality level
   * or measured frame cost, simulated here even when there is no room host (networking's
   * `remote` is overridden), and all present at once with no arrival cloud, so every bot is in
   * frame 0. `kinds` is the line-up to build. Nothing shared or saved is written: the flag is
   * this manager's own, and the vehicle kinds it changed are put back by `setCapture(null)`.
   * Refused unless this client is offline or alone in its room, and ended if anyone joins.
   * Ordinary play never sets it.
   */
  private capture: { count: number; savedKinds: Map<number, BotVehicleKind> } | null = null
  get capturing(): boolean { return this.capture !== null }
  setCapture(options: { count: number; kinds?: readonly (string | null | undefined)[] } | null): void {
    if (!options) { this.endCapture(true); return }
    if (this.playerCount > 1) throw new Error(`Capture mode needs this client offline or alone in its room; ${this.playerCount} players are here`)
    const count = Math.max(0, Math.floor(Number.isFinite(options.count) ? options.count : 0))
    this.capture = { count, savedKinds: this.capture?.savedKinds ?? new Map(this.kindOverrides) }
    // The governor may not shed these bots or count them as costly while filming.
    this.pacer.captureHold = true
    this.applyRemote()
    options.kinds?.forEach((raw, index) => {
      const kind = raw ? cleanBotKind(raw) : null
      if (!kind) return
      this.kindOverrides.set(index, kind)
      if (index < this.bots.length) this.setBotKind(index, kind)
    })
    // Every bot solid and free now: no arrival still holding one in its cloud, none leaving in its own.
    for (const bot of this.bots) this.effect?.cancel(bot)
    for (const [bot, brain] of [...this.leaving]) { this.effect?.cancel(bot); this.leaving.delete(bot); this.removeDeparting(bot, brain) }
    this.fillNow()
  }
  /** Leave capture mode: the room's host, count and pacing again, and the line-up as it was before. */
  private endCapture(swapBack: boolean): void {
    const capture = this.capture
    if (!capture) return
    this.capture = null
    this.pacer.captureHold = false
    this.applyRemote()
    this.kindOverrides.clear()
    for (const [index, kind] of capture.savedKinds) this.kindOverrides.set(index, kind)
    if (swapBack && !this.remote) {
      for (let i = 0; i < this.bots.length; i++) this.setBotKind(i, this.kindFor(i), !capture.savedKinds.has(i))
      // setBotKind records each swap as an override; the saved line-up is the one to keep.
      this.kindOverrides.clear()
      for (const [index, kind] of capture.savedKinds) this.kindOverrides.set(index, kind)
    }
  }
  /** The vehicle bot `index` is built as: a moderator's override, else the fleet's. */
  private kindFor(index: number): BotVehicleKind {
    const override = this.kindOverrides.get(index)
    if (override) return override
    return fleetKind(index, Math.round(fleet.value) === 1)
  }
  /** Bring the fleet to `requested` at once, without pacing or arrival clouds. */
  private fillNow(): void {
    if (this.remote || this.disposed) return
    const wanted = this.requested
    while (this.bots.length > wanted) this.removeLast()
    while (this.bots.length < wanted) { const built = this.build(this.bots.length); if (!built) break; this.enter(built.bot, built.place, this.bots.length) }
  }
  /** Let go of a vehicle an arrival cloud is holding, so a scripted placement is not undone by the hold. */
  cancelArrival(vehicle: Vehicle): void { this.effect?.cancel(vehicle) }
  /** Scripted cues for filmed shots: `await bots.choreo.play(timeline)` (src/bots/choreo.ts, loaded on first play). */
  readonly choreo: ChoreoHandle
  /** What the host asked for, within the world vehicle cap and quality budget: never exceeded. */
  get requested(): number {
    if (this.capture) return Math.min(this.roomBotCap, this.capture.count)
    // In a running game a larger level budget waits for the level to settle (BudgetHysteresis).
    const budget = botsKeepCount.value ? Infinity : this.paced ? this.budgetHold.value(qualityBudget().bots, performance.now()) : qualityBudget().bots
    return Math.max(0, Math.min(this.roomBotCap, budget, Math.floor(botCount.value)))
  }
  private readonly budgetHold = new BudgetHysteresis()
  /** The brains, index for index with `vehicles` (chatter and rescues read and steer them). */
  get brainList(): readonly BotBrain[] { return this.brains }
  /** The player's own vehicle driving itself after a spell of no input. See Daydream.ts. */
  readonly daydream: Daydream
  readonly races: BotRaces
  private readonly offWorld?: () => void
  private readonly offParams: () => void
  /** The race hooks last given, kept while the bots are remote so they apply on becoming host. */
  private raceHooks: BotRaceHooks | null = null
  setRaces(hooks: BotRaceHooks | null) { this.raceHooks = hooks; this.races.setHooks(this.remote ? null : hooks) }
  private raceUnderway = false
  applyRace(state: RaceState | null) {
    this.raceUnderway = state?.phase === 'countdown' || state?.phase === 'running'
    this.races.apply(state)
  }
  readonly navigator: GridNavigator
  /** Places worth driving to, found once per world and shared by every mind. */
  private sights: PointOfInterest[] | null = null
  private readonly places = () => this.sights ??= pointsOfInterest(this.terrain)
  constructor(readonly game: Game, readonly terrain: BotTerrain, private player: Vehicle) {
    this.targets = [player]
    this.choreo = new ChoreoHandle(this)
    // Camera paths (src/core/CameraPath.ts) follow bots by index without main.ts wiring.
    setPathBotSource(this.botSubjects)
    this.syncAllVehicles()
    this.covered = new BotRenderWarm(game, terrain)
    // Owned here so the composition root needs no extra wiring: this manager already holds
    // the player, the terrain and every vehicle a daydreaming driver might tail.
    // One route planner per terrain, shared by every mind: its caches are megabytes.
    this.navigator = createNavigator(terrain, { sliced: this.paced })
    this.races = new BotRaces(terrain, this.navigator, this.places)
    this.offWorld = terrain.onRegenerate?.(() => {
      // A reshape (#542) edits the ground of the same world: the bots stay, each where it is.
      // Ground that rose through one lifts it clear, as for the player (settleAfterReshape).
      if (terrain.regeneratedByReshape?.()) {
        this.sights = null
        for (const bot of this.bots) settleAfterReshape(bot, terrain)
        return
      }
      this.sights = null; this.races.cancel('world-changed')
      // A new world: the bots of the old one go (the world is rebuilt under cover), and the
      // new world's arrive one at a time near the player once they can drive.
      this.covered.worldChanged()
      this.world++; this.clearBots(); this.pacer.restart()
    })
    this.offParams = params.onChange((id, value, source) => {
      if (id === botCount.def.id && source === 'local') {
        // Explicit user choice clears prior frame-rate lockouts and budget hysteresis immediately.
        this.pacer.resetUserChoice()
        this.budgetHold.reset()
      } else if (id === botsKeepCount.def.id && value === true) {
        this.budgetHold.reset()
      }
    })
    this.daydream = new Daydream(game, terrain, player, { navigator: this.navigator, places: this.places, others: this.getAllVehicles })
  }

  /** Explain why fewer bots are targeted than requested on the Bots slider, or null if uncapped. */
  capReason(): { reason: 'quality' | 'room' | 'performance'; limit: number } | null {
    if (this.capture) return null
    const asked = Math.max(0, Math.floor(botCount.value))
    const wanted = this.requested
    const pacerGoal = this.pacer.goal({ wanted, keep: botsKeepCount.value })
    if (pacerGoal >= asked) return null
    if (pacerGoal < wanted) return { reason: 'performance', limit: pacerGoal }
    const qualityLimit = botsKeepCount.value ? Infinity : this.paced ? this.budgetHold.value(qualityBudget().bots, performance.now()) : qualityBudget().bots
    if (this.roomBotCap < asked && this.roomBotCap <= qualityLimit) return { reason: 'room', limit: this.roomBotCap }
    return { reason: 'quality', limit: wanted }
  }
  drawReliefFleet(allLooks: boolean, draw: (roots: readonly Object3D[]) => void): void { this.covered.drawReliefFleet(allLooks, draw) }

  warmCovered(warm: CoveredWarm): Promise<void> { return this.covered.warm(warm) }
  warmEntryFleet(warm: CoveredWarm): Promise<void> { return this.covered.warmEntryFleet(warm) }
  warmClimbLooks(warm: CoveredWarm): Promise<void> { return this.covered.warmAfter(warm) }
  acquireBotVehicle(kind: VehicleKind, position: Vector3, heading: number, config = 0): Vehicle {
    return this.covered.acquire(kind, position, heading, config)
  }

  releaseBotVehicle(vehicle: Vehicle): boolean { return this.covered.release(vehicle) }

  private removeBotVehicle(vehicle: Vehicle): void {
    this.effect?.cancel(vehicle)
    if (this.releaseBotVehicle(vehicle)) this.game.remove(vehicle, false)
    else this.game.remove(vehicle)
  }

  private readonly botSubjects = () => this.bots
  fixedUpdate(dt: number) {
    // Cues fire before the brains drive in this step: this manager is added before any brain.
    if (!this.remote) this.choreo.fixedUpdate(dt)
    this.daydream.fixedUpdate(dt)
    if (!this.remote) {
      this.races.update()
      for (const brain of this.brains) brain.raceGoal = this.races.goal(brain.vehicle)
      this.updateCreatureTrip(dt)
      this.assignClock -= dt
      if (this.assignClock <= 0) { this.assignClock = 1; this.assignGames() }
    }
  }
  private updateCreatureTrip(dt: number): void {
    const sharks = activeWhaleSharks
    if (this.match || this.raceUnderway || this.gate() !== 'playing' || !sharks || !whaleSharksOn.value || !botsCreatureTrips.value) {
      this.endCreatureTrip()
      return
    }
    const plan = sharks.currentPlan()
    const wrap = this.terrain.wrapSize
    const trip = this.creatureTrip
    if (trip) {
      const { brain, family, member, activity } = trip
      if (trip.sharks !== sharks || trip.plan !== plan || !this.brains.includes(brain) ||
          !brain.vehicle.body.isValid() || !brain.freeForCreature) { this.endCreatureTrip(); return }
      const animal = this.creatureTarget(sharks, family, member)
      const here = brain.vehicle.state.translation()
      // Leave room to anyone already swimming close to the visiting craft.
      for (const human of this.targets) {
        if (human.botDriven || !human.body.isValid()) continue
        const p = human.state.translation()
        if (Math.abs(here.y - p.y) < 5 && flatDistXZ(here.x, here.z, p.x, p.z, wrap) < 7) {
          this.endCreatureTrip()
          return
        }
      }
      if (!animal || !activity.step(dt, animal, here, wrap,
        event => this.creatureSpeaker?.(brain.vehicle, event) ?? false,
        tail => this.creatureTow?.tryTow(brain.vehicle, tail) ?? null)) {
        this.endCreatureTrip()
        return
      }
      brain.creatureGoal = activity.goal
      sharks.encounterInterest = { key: sharkKey(family, member), position: here }
      return
    }

    this.creatureCheck -= dt
    if (this.creatureCheck > 0) return
    this.creatureCheck = 5
    if (!plan.families.length || this.creatureRandom() >= botsCreatureTrips.value / 720) return
    let best = ENCOUNTER_REACH
    let candidate: { brain: BotBrain; family: number; member: number; id: string } | null = null
    for (const brain of this.brains) {
      if (!brain.freeForCreature || !brain.vehicle.body.isValid()) continue
      const here = brain.vehicle.state.translation()
      // Trips start on or at the sea. Regular exploration handles the drive out from inland.
      const sea = this.terrain.liquidHeightAt?.(here.x, here.z)
      if (this.terrain.liquidKindAt?.(here.x, here.z) !== 'water' || sea == null || Math.abs(here.y - sea) > 8) continue
      for (let family = 0; family < plan.families.length; family++) {
        const members = plan.families[family].members
        for (let member = 0; member < members.length; member++) {
          if (!members[member].adult) continue
          const animal = this.creatureTarget(sharks, family, member)
          if (!animal) continue
          const { x, y, z } = animal.position
          const distance = Math.hypot(flatDistXZ(here.x, here.z, x, z, wrap), y - here.y)
          if (distance >= best) continue
          best = distance
          candidate = { brain, family, member, id: animal.id }
        }
      }
    }
    if (candidate) {
      const { brain, family, member, id } = candidate
      this.creatureTrip = { brain, sharks, plan, family, member,
        activity: new CreatureEncounter(id, CreatureEncounter.wantsTow(this.creatureRandom)) }
    }
  }

  private creatureTarget(sharks: NonNullable<typeof activeWhaleSharks>, family: number, member: number): CreatureTarget | null {
    const plan = sharks.currentPlan()
    const shark = plan.families[family]?.members[member]
    const pose = sharks.encounterPose(family, member, this.creaturePose)
    if (!shark || !pose || pose.mood === 'breach') return null
    const key = sharkKey(family, member)
    // The rear spine capsule occupies roughly the last third of the animal.
    const tail = shark.adult ? this.creatureTail : null
    if (tail) anchorOf(pose, -0.28 * shark.length, 0, 0, 1, tail)
    return {
      id: `whale-shark:${key}`, species: 'whale-shark', name: 'whale shark',
      position: pose, heading: pose.yaw, speed: pose.speed, length: shark.length, waterline: plan.sea,
      tail: tail ? { key, position: tail } : undefined,
    }
  }

  private assignClock = 0
  private lastIt: Vehicle | null = null
  private readonly isBotScratch = new Set<Vehicle>()
  private readonly posOfScratch = new Map<Vehicle, { x: number; y: number; z: number }>()
  private readonly everyoneScratch: Vehicle[] = []
  private readonly idOfScratch = new Map<Vehicle, string>()
  private readonly byIdScratch = new Map<string, Vehicle>()
  private readonly distOfScratch = new Map<BotBrain, number>()
  private readonly slotsScratch = new Map<string, number>()
  private readonly hunterSetScratch = new Set<BotBrain>()
  private readonly huntersScratch: BotBrain[] = []
  private readonly candidatesScratch: Candidate[] = []
  private readonly orderScratch: BotBrain[] = []
  private readonly compareDistOf = (p: BotBrain, q: BotBrain) => this.distOfScratch.get(p)! - this.distOfScratch.get(q)!
  /**
   * Whether a vehicle may be gone after in a game right now. Networking sets it: not while it
   * is materializing, paused, or was just tagged or knocked. Everyone, until then.
   */
  gameAvailable: (vehicle: Vehicle) => boolean = () => true
  /**
   * Who each bot goes after in the games, at most PER_PERSON bots on any one person (the
   * Foreman, 18 November 2026), the rest on each other. On the hill: anyone in the zone, the
   * holder first. In tag: whoever is "it" (persistently, so the two on a person keep at it),
   * and for a bot that is "it", someone near to score on. Free play gives no game targets.
   */
  private assignGames(): void {
    const match = this.match
    const brains = this.brains
    if (!match) { for (let i = 0; i < brains.length; i++) { const b = brains[i]; b.gameTarget = null; b.gameSlot = 0; b.gameOf = 1 } return }
    const wrap = this.terrain.wrapSize
    const flat = (a: { x: number; z: number }, b: { x: number; z: number }) => {
      if (wrap) return wrapDistance(a.x, a.z, b.x, b.z, wrap)
      const dx = a.x - b.x, dz = a.z - b.z
      return Math.sqrt(dx * dx + dz * dz)
    }
    const isBot = this.isBotScratch; isBot.clear()
    for (let i = 0; i < this.bots.length; i++) isBot.add(this.bots[i])
    // Snapshot each valid vehicle's Rapier translation once instead of repeating FFI reads inside sort/filter/candidate.
    const posOf = this.posOfScratch; posOf.clear()
    const everyone = this.everyoneScratch; everyone.length = 0
    for (let i = 0; i < this.targets.length; i++) {
      const v = this.targets[i]
      if (!isBot.has(v) && !v.detached && v.body.isValid()) { everyone.push(v); posOf.set(v, v.body.translation()) }
    }
    for (let i = 0; i < this.bots.length; i++) {
      const v = this.bots[i]
      if (!v.detached && v.body.isValid()) { everyone.push(v); posOf.set(v, v.body.translation()) }
    }
    const idOf = this.idOfScratch; idOf.clear()
    const byId = this.byIdScratch; byId.clear()
    for (let i = 0; i < everyone.length; i++) {
      const id = `v${i}`, v = everyone[i]
      idOf.set(v, id); byId.set(id, v)
    }
    const posFor = (v: Vehicle) => posOf.get(v) ?? v.body.translation()
    const candidate = (v: Vehicle, weight = 0, person = !isBot.has(v)): Candidate => ({ id: idOf.get(v)!, position: posFor(v), person, available: this.gameAvailable(v), weight })
    const hunters = this.huntersScratch; hunters.length = 0
    for (let i = 0; i < brains.length; i++) if (posOf.has(brains[i].vehicle)) hunters.push(brains[i])
    const candidates = this.candidatesScratch; candidates.length = 0
    if (match.mode === 'hill') {
      const ring = match.ring
      if (ring) {
        const minR = ring.inner - 6, maxR = ring.outer + 6, chaseR = ring.outer + 300
        for (let i = 0; i < everyone.length; i++) {
          const v = everyone[i], d = flat(posFor(v), ring)
          if (d >= minR && d <= maxR) candidates.push(candidate(v, v === match.holder ? 40 : 0))
        }
        // The bots near the hill do the fighting (the ones far off are still on their way up);
        // and a person in the zone is who they go for first, before each other.
        let keep = 0
        for (let i = 0; i < hunters.length; i++) {
          if (flat(posFor(hunters[i].vehicle), ring) <= chaseR) hunters[keep++] = hunters[i]
        }
        hunters.length = keep
      }
    } else if (match.it && posOf.has(match.it)) {
      const it = match.it
      // Everyone else goes for "it"; a bot that is "it" picks someone to score on.
      let itBrain: BotBrain | undefined
      let keep = 0
      for (let i = 0; i < hunters.length; i++) {
        const b = hunters[i]
        if (b.vehicle === it) itBrain = b
        else hunters[keep++] = b
      }
      hunters.length = keep
      // At most PER_PERSON bots go after "it", a bot as much as a person: with bot-on-bot rams
      // passing the role, three or four bots on a bot "it" would keep it among themselves and
      // leave the person watching. The rest keep the person company, as in free play.
      candidates.push(candidate(it, 30, true))
      if (itBrain) {
        const otherCands: Candidate[] = []
        for (let i = 0; i < everyone.length; i++) {
          const v = everyone[i]
          if (v !== it) otherCands.push(candidate(v))
        }
        const scoreOn = assignTargets([{ id: idOf.get(it)!, position: posFor(it), current: itBrain.gameTarget ? idOf.get(itBrain.gameTarget) : null }], otherCands, PER_PERSON - 1, flat)
        const pick = scoreOn.get(idOf.get(it)!)
        itBrain.gameTarget = pick ? byId.get(pick) ?? null : null
        itBrain.gameSlot = 0; itBrain.gameOf = 1
      }
    }
    if (match.mode === 'hill' && match.ring) {
      // A few bots at once take a turn holding the zone, the ones nearest it: one at the default
      // difficulty, more as it rises. Four parked in it at once left a person no hill to hold.
      const cap = Math.max(1, Math.round(skill(1.5)))
      const ring = match.ring
      const distOf = this.distOfScratch; distOf.clear()
      for (let i = 0; i < brains.length; i++) {
        const b = brains[i]
        distOf.set(b, flat(posFor(b.vehicle), ring))
      }
      const order = this.orderScratch
      order.length = brains.length
      for (let i = 0; i < brains.length; i++) order[i] = brains[i]
      order.sort(this.compareDistOf)
      for (let i = 0; i < order.length; i++) order[i].mayContest = i < cap
      order.length = 0
    } else for (let i = 0; i < brains.length; i++) brains[i].mayContest = true
    if (match.mode === 'tag') {
      // When the role changes hands, the hunters take a beat to regroup: about three seconds at
      // the default difficulty, less as it rises, so a new "it" has a moment to use it.
      const it = match.it ?? null
      if (it !== this.lastIt) {
        this.lastIt = it
        const regroup = 2.5 / difficultyScale()
        for (let i = 0; i < brains.length; i++) brains[i].regroupUntil = brains[i].clock + regroup
      }
    }
    const assigned = assignTargets(hunters.map(b => ({ id: idOf.get(b.vehicle) ?? '', position: posFor(b.vehicle), current: b.gameTarget ? idOf.get(b.gameTarget) ?? null : null })), candidates, PER_PERSON, flat, match.mode === 'hill' ? 250 : 25, 60)
    const slots = this.slotsScratch; slots.clear()
    const hunterSet = this.hunterSetScratch; hunterSet.clear()
    for (let i = 0; i < hunters.length; i++) {
      const b = hunters[i]
      hunterSet.add(b)
      const id = assigned.get(idOf.get(b.vehicle) ?? '') ?? null
      b.gameTarget = id ? byId.get(id) ?? null : null
      b.gameSlot = id ? slots.get(id) ?? 0 : 0
      if (id) slots.set(id, b.gameSlot + 1)
    }
    for (let i = 0; i < hunters.length; i++) {
      const b = hunters[i]
      const id = b.gameTarget ? idOf.get(b.gameTarget) : undefined
      b.gameOf = id ? slots.get(id) ?? 1 : 1
    }
    for (let i = 0; i < brains.length; i++) {
      const b = brains[i]
      if (!hunterSet.has(b) && !(match.mode === 'tag' && b.vehicle === match.it)) b.gameTarget = null
    }
  }
  /**
   * The player changed vehicle in place (main.ts swapVehicle). Everything that held the old
   * one follows: the spawn centre, every bot's chase target, and the daydream's pilot.
   */
  setPlayer(next: Vehicle) {
    const previous = this.player
    if (next === previous) return
    this.player = next
    for (const brain of this.brains) brain.setLocalPlayer(next)
    this.setTargets(this.targets.map(t => t === previous ? next : t))
    this.daydream.setPlayer(next)
  }
  setTargets(vehicles: readonly Vehicle[]) {
    this.targets = [...vehicles]
    this.syncAllVehicles()
    for (const brain of this.brains) brain.setTargets(this.targets)
  }
  private readonly cull = new RoundCull()
  private readonly spotNormal = new Vector3()
  private match: BotMatch | null = null
  /**
   * Tell the bots what game is on: who is "it" in tag, or where the hill is. Call whenever
   * it changes, with null for free play. Networking owns the rules; this only shapes how
   * the host's bots behave. Remote managers ignore it, as they hold no bots.
   */
  /** Personality overrides by place in the line-up (network bot id minus BOT_ID_BASE), from the room. */
  private readonly traitOverrides = new Map<number, BotTraits>()
  /** Vehicle overrides by place in the line-up, from the room host. */
  private readonly kindOverrides = new Map<number, BotVehicleKind>()
  /** Invoked right before a bot's vehicle instance is swapped so network gear resets cleanly. */
  onBotBeforeSwap?: (index: number, vehicle: Vehicle) => void
  /** A bot's own nature (before overrides), which the host reports so every screen can show it. */
  traitsOf(index: number): BotTraits | undefined {
    const mind = this.brains[index]?.mind
    return mind ? natureOf(mind.personality, this.natures) : undefined
  }
  /** Clear all host-applied bot overrides (on room switch, welcome replay, or host handoff, #976). */
  clearBotOverrides(): void {
    this.traitOverrides.clear()
    this.kindOverrides.clear()
  }
  /** The room's whole override set for the bot at this place: its nature with these on top. */
  setBotTraits(index: number, traits: BotTraits): void {
    this.traitOverrides.set(index, traits)
    const mind = this.brains[index]?.mind
    if (mind) applyTraits(mind.personality, { ...natureOf(mind.personality, this.natures), ...traits })
  }
  /** Apply a room-stored vehicle override during welcome/host handover. */
  applyBotKindOverride(index: number, kind: BotVehicleKind): void {
    this.kindOverrides.set(index, kind)
    if (index >= 0 && index < this.bots.length && !this.remote) this.setBotKind(index, kind)
  }
  /** Replace bot `index` in place with a different vehicle while keeping slot, identity, and personality. */
  setBotKind(index: number, rawKind: string, restoreFleet = false): boolean {
    const targetKind = cleanBotKind(rawKind)
    if (!targetKind || index < 0 || index >= this.bots.length) return false
    this.kindOverrides.set(index, targetKind)
    const oldBot = this.bots[index], oldBrain = this.brains[index]
    if (!oldBot || !oldBrain || !oldBot.body.isValid()) return false
    const config = restoreFleet ? fleetBuild(index, targetKind) : 0
    if (canonicalVehicleKind(oldBot.kind) === targetKind && oldBot.config === config) return true
    if (this.creatureTrip?.brain === oldBrain) this.endCreatureTrip()
    this.onBotBeforeSwap?.(index, oldBot)
    this.effect?.cancel(oldBot)
    const place = swapPlacement({
      position: oldBot.body.translation(),
      rotation: oldBot.body.rotation(),
      linvel: oldBot.body.linvel(),
      angvel: oldBot.body.angvel(),
    }, targetKind, this.terrain)
    const prevPersonality = oldBrain.mind?.personality
    const prevNature = prevPersonality ? { ...natureOf(prevPersonality, this.natures) } : undefined
    const oldId = oldBot.id, oldName = oldBot.name
    const { body, accent } = oldBot.colors
    this.effects.get(oldBot)?.(); this.effects.delete(oldBot)
    this.game.remove(oldBrain); this.removeBotVehicle(oldBot)
    const nextBot = this.acquireBotVehicle(targetKind, place.position, place.heading, config)
    nextBot.isLocal = false; nextBot.botDriven = true; nextBot.id = oldId; nextBot.name = oldName
    if (onRift()) nextBot.setColors(...fleetPaint(index, targetKind))
    else nextBot.setColors(body, accent)
    const nextBrain = new BotBrain(this.game, this.terrain, nextBot, this.player, index)
    nextBrain.requestRecovery = this.makeRecovery(nextBot, index)
    const pilot = createPilot(nextBot, this.terrain, this.game.world)
    if (pilot) {
      nextBrain.encounterPilot = pilot
      nextBrain.mind = new Mind(nextBot, this.terrain, pilot, {
        seed: `${worldSeed.value}:${nextBot.id}`,
        navigator: this.navigator,
        places: this.places,
        others: this.getAllVehicles,
      })
    }
    if (nextBrain.mind && prevPersonality) {
      applyTraits(nextBrain.mind.personality, prevPersonality)
      if (prevNature) this.natures.set(nextBrain.mind.personality, prevNature)
    }
    nextBrain.navigator = this.navigator
    nextBrain.setGear(this.remote ? null : this.gearHooks)
    nextBrain.match = this.match
    nextBrain.remote = this.remote
    nextBrain.setTargets(this.targets)
    if (this.lastIt === oldBot) this.lastIt = nextBot
    this.bots[index] = nextBot; this.brains[index] = nextBrain
    this.syncAllVehicles()
    this.game.add(nextBrain, 'Bot brain'); this.game.add(nextBot)
    this.effects.set(nextBot, attachVehicleEffects(this.game, this.terrain, nextBot, { local: false }))
    for (const controller of this.brains) controller.setPeers(this.bots)
    if (!this.capture && (nextBot.hiddenBy & VehicleHidden.unmounted) === 0) void this.effect?.begin(nextBot, {
      at: place.position,
      heading: place.heading,
      carry: { linvel: place.linvel, angvel: place.angvel },
    })
    return true
  }
  /** Each bot's nature, kept before any override touches its personality. */
  private readonly natures = new WeakMap<object, BotTraits>()
  /**
   * A moderator ejected this bot: it goes now, in its departure cloud where there is one. Network
   * bot ids are places in the line-up, so the bots after it take the next lower ids, and other
   * screens see those replicas re-associate once. The room has already lowered the bot count, so
   * the pacing does not refill it.
   */
  ejectBot(index: number): void {
    const bot = this.bots[index], brain = this.brains[index]
    if (!bot || !brain) return
    if (this.creatureTrip?.brain === brain) this.endCreatureTrip()
    if (this.lastIt === bot) this.lastIt = null
    shiftBotOverrides(this.traitOverrides, index)
    shiftBotOverrides(this.kindOverrides, index)
    this.bots.splice(index, 1); this.brains.splice(index, 1)
    if (onRift()) {
      for (let i = index; i < this.bots.length; i++) this.bots[i].setColors(...fleetPaint(i, this.bots[i].kind))
    }
    this.syncAllVehicles()
    for (const controller of this.brains) controller.setPeers(this.bots)
    if (!this.effect) { this.effects.get(bot)?.(); this.effects.delete(bot); this.game.remove(brain); this.removeBotVehicle(bot); return }
    this.leaving.set(bot, brain)
    const gone = () => { if (this.leaving.delete(bot)) this.removeDeparting(bot, brain) }
    ;(this.effect.depart?.(bot) ?? this.effect.begin(bot, { hold: false, holdSeconds: 0.7 })).then(gone, gone)
  }
  setMatch(match: BotMatch | null) {
    this.match = match
    for (const brain of this.brains) brain.match = match
  }
  private removeLast() {
    const spanStart = longFrames.start()
    try {
      longFrames.event('bot.remove')
      const bot = this.bots.pop()!
      const brain = this.brains.pop()!
      if (this.creatureTrip?.brain === brain) this.endCreatureTrip()
      if (this.lastIt === bot) this.lastIt = null
      this.syncAllVehicles()
      this.effects.get(bot)?.(); this.effects.delete(bot)
      this.game.remove(brain); this.removeBotVehicle(bot)
      for (const controller of this.brains) controller.setPeers(this.bots)
    } finally {
      longFrames.end('bot.remove', spanStart)
    }
  }
  /** Send the newest bot away: it leaves in the departure cloud where it is, then goes. */
  private depart() {
    const bot = this.bots[this.bots.length - 1]
    if (!bot) return
    if (!this.effect) { this.removeLast(); return }
    const spanStart = longFrames.start()
    try {
      longFrames.event('bot.depart')
      // Out of the count now, so the next decision sees one fewer; gone once its cloud has gathered.
      const index = this.bots.length - 1
      this.bots.splice(index, 1); const brain = this.brains.splice(index, 1)[0]
      if (this.creatureTrip?.brain === brain) this.endCreatureTrip()
      if (this.lastIt === bot) this.lastIt = null
      this.syncAllVehicles()
      for (const controller of this.brains) controller.setPeers(this.bots)
      this.leaving.set(bot, brain)
      const gone = () => {
        if (!this.leaving.delete(bot)) return
        this.removeDeparting(bot, brain)
      }
      ;(this.effect.depart?.(bot) ?? this.effect.begin(bot, { hold: false, holdSeconds: 0.7 })).then(gone, gone)
    } finally {
      longFrames.end('bot.depart', spanStart)
    }
  }
  private removeDeparting(bot: Vehicle, brain: BotBrain): void {
    const spanStart = longFrames.start()
    try {
      longFrames.event('bot.remove')
      this.effects.get(bot)?.(); this.effects.delete(bot)
      this.game.remove(brain); this.removeBotVehicle(bot)
    } finally {
      longFrames.end('bot.remove', spanStart)
    }
  }
  private clearScratch(): void {
    this.lastIt = null
    this.isBotScratch.clear()
    this.posOfScratch.clear()
    this.everyoneScratch.length = 0
    this.idOfScratch.clear()
    this.byIdScratch.clear()
    this.distOfScratch.clear()
    this.slotsScratch.clear()
    this.hunterSetScratch.clear()
    this.huntersScratch.length = 0
    this.candidatesScratch.length = 0
    this.orderScratch.length = 0
  }
  private clearBots() {
    this.endCreatureTrip()
    while (this.bots.length) this.removeLast()
    // A bot still leaving goes with its brain: a brain left running would read a removed body,
    // which panics the physics engine for the rest of the session.
    for (const [bot, brain] of [...this.leaving]) {
      this.leaving.delete(bot)
      this.removeDeparting(bot, brain)
    }
    this.clearScratch()
  }
  private isSpotSafe(x: number, z: number, floats: boolean): MaterializationSurface | null {
    const ground = this.terrain.heightAt(x, z)
    if (!Number.isFinite(ground)) return null
    if (floats) {
      if (this.terrain.liquidKindAt?.(x, z) === 'lava') return null
    } else if (!isSafeGround(this.terrain, x, z) || this.terrain.normalAt(x, z, this.spotNormal).y < 0.65) {
      return null
    }
    // The world arch (#993) stands on this ground, and its deck is no part of the terrain's height:
    // a bot set down here would be inside the stone, or in the way of whoever is driving at it.
    const arch = (this.terrain as BotTerrain & { worldArchSite?(): ArchSite | null }).worldArchSite?.()
    if (arch) {
      const { p } = arch.pose, wrap = this.terrain.wrapSize ?? 0
      if (inArchClearing(arch, wrapDelta(p[0], x, wrap), wrapDelta(p[2], z, wrap))) return null
    }
    const liquid = this.terrain.liquidHeightAt?.(x, z) ?? -Infinity
    const surfaceY = floats ? Math.max(ground, Number.isFinite(liquid) ? liquid : -Infinity) : ground
    return { surfaceY, baseY: surfaceY + SPAWN_CLEARANCE }
  }

  private materializationOccupants(): MaterializationOccupant[] {
    const botSet = new Set<Vehicle>([...this.bots, ...this.leaving.keys()])
    const humanSet = new Set<Vehicle>()
    const isAlive = (v: Vehicle) => typeof v.body.isValid !== 'function' || v.body.isValid()
    for (const target of this.targets) {
      if (!botSet.has(target) && isAlive(target)) humanSet.add(target)
    }
    if (this.player && !botSet.has(this.player) && isAlive(this.player)) {
      humanSet.add(this.player)
    }
    const occupants: MaterializationOccupant[] = []
    for (const h of humanSet) {
      const q = h.body.translation()
      occupants.push({ x: q.x, y: q.y, z: q.z, human: true })
    }
    for (const b of botSet) {
      if (!isAlive(b)) continue
      const q = b.body.translation()
      occupants.push({ x: q.x, y: q.y, z: q.z, human: false })
    }
    return occupants
  }

  /**
   * Choose where a new bot materializes: by default at the planet's designated materialization
   * point, vertically stacking above other bots when clear of human players or picking a clear
   * nearby spot around the pad when a human occupies that column; or near the player when
   * `bots.spawnNearPlayer` is enabled. Failing all of those, a fallback spawn pad.
   */
  private spot(index: number, kind: string): { position: Vector3; heading: number; stacked?: boolean; spill?: { x: number; y: number; z: number } } | null {
    const floats = kind === 'hovercraft' || kind === 'jet'
    const occupants = this.materializationOccupants()
    const humans = occupants.filter(o => o.human)
    const bots = occupants.filter(o => !o.human)
    const wrap = this.terrain.wrapSize ?? 0
    const clearOfAll = (x: number, z: number, minBotDist: number) =>
      !humans.some(h => flatDistXZ(h.x, h.z, x, z, wrap) < HUMAN_CLEAR_RADIUS) &&
      !bots.some(b => flatDistXZ(b.x, b.z, x, z, wrap) < minBotDist)

    if (!botsSpawnNearPlayer.value) {
      const pad = this.terrain.materializationPoint?.() ?? this.terrain.spawnPoint(0)
      const resolved = resolveMaterializationSpot({
        pad: { x: pad.position.x, y: pad.position.y, z: pad.position.z, heading: pad.heading },
        occupants,
        probe: (x, z) => this.isSpotSafe(x, z, floats),
        allowStackAboveBots: true,
        humanClearRadius: floats ? 11 : 10,
        vehicleClearRadius: floats ? 9.5 : 8.5,
        wrapSize: wrap,
        slot: index,
        places: this.terrain.arrivalPlaces?.(),
      })
      if (resolved) {
        return {
          position: new Vector3(resolved.x, resolved.y, resolved.z),
          heading: resolved.heading,
          stacked: resolved.stacked,
          spill: resolved.spill,
        }
      }
    } else {
      const p = this.player.body.translation(), v = this.player.body.linvel()
      // Where the player is heading: the way they are moving, or the way the vehicle faces.
      const moving = v.x * v.x + v.z * v.z > 4
      const r = this.player.body.rotation()
      const facing = moving ? Math.atan2(v.x, v.z) : Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x))
      // Bands of bearing off the heading, best first, each tried on both sides and at a few distances.
      const bands: [number, number][] = [[0.75, 1.1], [1.1, 1.75], [1.75, 2.6], [2.6, Math.PI]]
      const side = index % 2 ? 1 : -1
      for (const [from, to] of bands) {
        for (let attempt = 0; attempt < 12; attempt++) {
          const off = from + (to - from) * ((attempt * 0.618 + index * 0.31) % 1)
          const angle = facing + (attempt % 2 ? -side : side) * off
          const radius = spawnRadius.value * (0.75 + 0.15 * (attempt % 4))
          const x = p.x + Math.sin(angle) * radius, z = p.z + Math.cos(angle) * radius
          const safe = this.isSpotSafe(x, z, floats)
          if (!safe || !clearOfAll(x, z, HUMAN_CLEAR_RADIUS)) continue
          // Facing roughly the player's way, so it falls in alongside rather than head on.
          return { position: new Vector3(x, safe.baseY, z), heading: facing }
        }
      }
    }
    // Fallback when the chosen spot is unavailable: a secondary coastal spawn pad.
    for (let attempt = 0; attempt < 16; attempt++) {
      const spawn = this.terrain.spawnPoint(index + attempt + 1), { x, z } = spawn.position
      const safe = this.isSpotSafe(x, z, floats)
      if (!safe || !clearOfAll(x, z, HUMAN_CLEAR_RADIUS)) continue
      return { position: new Vector3(x, Math.max(spawn.position.y, safe.baseY), z), heading: spawn.heading }
    }
    // If spawn pads are crowded, offset radially around a safe spawn point with tighter bot clearance.
    for (let attempt = 0; attempt < 16; attempt++) {
      const spawn = this.terrain.spawnPoint(index + attempt + 1)
      for (let side = 0; side < 4; side++) {
        const a = spawn.heading + side * (Math.PI / 2)
        const x = spawn.position.x + Math.sin(a) * 8, z = spawn.position.z + Math.cos(a) * 8
        const safe = this.isSpotSafe(x, z, floats)
        if (!safe || !clearOfAll(x, z, 4)) continue
        return { position: new Vector3(x, safe.baseY, z), heading: spawn.heading }
      }
    }
    return null
  }

  /** Build the vehicle for bot `index` at a place near the player, or null when there is none. */
  private build(index: number): { bot: Vehicle; place: { position: Vector3; heading: number; stacked?: boolean; spill?: { x: number; y: number; z: number } } } | null {
    const spanStart = longFrames.start()
    try {
      const kind = this.kindFor(index)
      const place = this.spot(index, kind)
      if (!place) return null
      const start = performance.now()
      const config = this.kindOverrides.has(index) ? 0 : fleetBuild(index, kind)
      const bot = this.acquireBotVehicle(kind, place.position, place.heading, config)
      bot.isLocal = false
      bot.botDriven = true
      // Prefer the deterministic slot id (`bot-${botIdBase + index}`) when unoccupied so quality
      // rebuilds and pacer departures/re-arrivals preserve a slot's name and personality nature;
      // fall back to `nextBotId` when an earlier slot was ejected and its neighbour still holds it.
      const slotNum = this.botIdBase + index
      const slotId = `bot-${slotNum}`
      const usedIds = new Set(this.bots.map(other => other.id))
      while (usedIds.has(`bot-${this.nextBotId}`)) this.nextBotId++
      bot.id = usedIds.has(slotId) ? `bot-${this.nextBotId++}` : slotId
      if (slotNum >= this.nextBotId) this.nextBotId = slotNum + 1
      const takenNames = new Set([
        this.player.name,
        ...this.bots.map(other => other.name),
        ...[...this.leaving.keys()].filter(other => other.id !== bot.id).map(other => other.name),
      ].filter(Boolean).map(n => n!.toLowerCase()))
      bot.name = uniqueBotName(`${worldSeed.value}:${bot.id}`, takenNames)
      bot.setColors(...fleetPaint(index, kind))
      try { performance.measure('mira:bot build', { start, end: performance.now(), detail: kind }) } catch { /* Older engines. */ }
      return { bot, place }
    } finally {
      longFrames.end('bot.build', spanStart)
    }
  }

  /** Build a recovery callback bound to `bot` so vehicle swaps never teleport a retired/pooled hull. */
  private makeRecovery(bot: Vehicle, index: number): () => boolean {
    return () => {
      if (bot.detached || !bot.body.isValid()) return false
      // Reuse the same vehicle and stable identity when sticky terrain defeats it, keeping clear
      // of both human players and other bots so recovery never teleports inside another hull.
      const humans: { x: number; z: number }[] = []
      const otherBots: { x: number; z: number }[] = []
      const isAlive = (v: Vehicle) => typeof v.body.isValid !== 'function' || v.body.isValid()
      for (const o of this.materializationOccupants()) {
        if (o.human) humans.push(o)
      }
      for (const other of this.bots) {
        if (other === bot || !isAlive(other)) continue
        otherBots.push(other.body.translation())
      }
      for (const other of this.leaving.keys()) {
        if (other === bot || !isAlive(other)) continue
        otherBots.push(other.body.translation())
      }
      const wrap = this.terrain.wrapSize ?? 0
      const minHuman = Math.max(HUMAN_CLEAR_RADIUS, 10)
      const minBot = 8.5
      const clear = (x: number, z: number) =>
        !humans.some(h => flatDistXZ(h.x, h.z, x, z, wrap) < minHuman) &&
        !otherBots.some(b => flatDistXZ(b.x, b.z, x, z, wrap) < minBot)
      for (let attempt = 0; attempt < 16; attempt++) {
        const spawn = this.terrain.spawnPoint(index + attempt + 1)
        if (!isSafeGround(this.terrain, spawn.position.x, spawn.position.z)) continue
        if (!clear(spawn.position.x, spawn.position.z)) continue
        // A jump, on every screen (#1201): not a slide to the pad, through whoever stands between.
        bot.teleport(spawn.position, spawn.heading); bot.teleportSeq++; return true
      }
      for (let attempt = 0; attempt < 16; attempt++) {
        const spawn = this.terrain.spawnPoint(index + attempt + 1)
        for (let side = 0; side < 4; side++) {
          const a = spawn.heading + side * (Math.PI / 2)
          const x = spawn.position.x + Math.sin(a) * 10, z = spawn.position.z + Math.cos(a) * 10
          if (!isSafeGround(this.terrain, x, z)) continue
          if (!clear(x, z)) continue
          bot.teleport(new Vector3(x, this.terrain.heightAt(x, z) + SPAWN_CLEARANCE, z), spawn.heading); bot.teleportSeq++; return true
        }
      }
      return false
    }
  }

  /** Put a built bot into play: its brain, mind, effects and the arrival cloud. */
  private enter(bot: Vehicle, place: { position: Vector3; heading: number; stacked?: boolean; spill?: { x: number; y: number; z: number } }, index: number): void {
    const spanStart = longFrames.start()
    try {
      longFrames.event('bot.add')
      const brain = new BotBrain(this.game, this.terrain, bot, this.player, index)
      brain.requestRecovery = this.makeRecovery(bot, index)
      // Each bot gets a character from the world seed and its own id, and a mind to act on it.
      const pilot = createPilot(bot, this.terrain, this.game.world)
      brain.encounterPilot = pilot
      if (pilot) brain.mind = new Mind(bot, this.terrain, pilot, { seed: `${worldSeed.value}:${bot.id}`, navigator: this.navigator, places: this.places, others: this.getAllVehicles })
      // A moderator's overrides for this place in the line-up (the room keeps them across hosts).
      if (brain.mind) { natureOf(brain.mind.personality, this.natures); applyTraits(brain.mind.personality, this.traitOverrides.get(index)) }
      brain.navigator = this.navigator
      brain.setGear(this.remote ? null : this.gearHooks)
      brain.match = this.match
      brain.remote = this.remote
      brain.setTargets(this.targets)
      // Register brain first so its input reaches the vehicle in the same physics step.
      this.game.add(brain, 'Bot brain'); this.game.add(bot); this.brains.push(brain); this.bots.push(bot)
      this.syncAllVehicles()
      this.effects.set(bot, attachVehicleEffects(this.game, this.terrain, bot, { local: false }))
      for (const controller of this.brains) controller.setPeers(this.bots)
      // A capture wants every bot solid in its first frame: no arrival cloud.
      // Never materialize an unmounted bot shell: keep it hidden until its real shell mounts (#2085).
      if (this.effect && !this.capture && (bot.hiddenBy & VehicleHidden.unmounted) === 0) {
        void this.effect.begin(bot, { at: place.position, heading: place.heading, stack: place.stacked, spill: place.spill })
      } else if (place.spill) {
        bot.body.setLinvel(place.spill, true)
      }
    } finally {
      longFrames.end('bot.add', spanStart)
    }
  }

  /**
   * One bot arrives, in the arrival cloud at its place near the player. Its shaders compile in
   * the frame it is first drawn; arrivals are an interval apart, so those frames are spread
   * out. Resolves false when there was nowhere to put it.
   */
  private async arrive(index: number): Promise<boolean> {
    if (this.bots.length >= this.roomBotCap) return false
    // In the first second of a visit its kind's own shaders may still be on their way (gfx.lateShaders, #1477): never in parts.
    const parts = vehiclePartsWait(this.kindFor(index)), world = this.world
    if (parts) {
      await settled(parts)
      if (this.disposed || this.world !== world || this.bots.length !== index || index >= this.roomBotCap) return false
    }
    const built = this.build(index)
    if (!built) return false
    // Wait briefly while parked so ready/cached shells mount off-screen before Materialize ghosts them (#2085).
    if (built.bot.mountsUnseen && !built.bot.bodyReady) {
      built.bot.setParked(true)
      await settled(built.bot.waitForCoveredBody(), 1500)
      if (this.disposed || this.world !== world || this.bots.length !== index || index >= this.roomBotCap) {
        this.removeBotVehicle(built.bot)
        return false
      }
      built.bot.setParked(false)
      built.bot.botDriven = true
    }
    this.enter(built.bot, built.place, index)
    return true
  }

  /**
   * In a running game bots are paced and measured. Without a renderer (tests, headless
   * simulations) there is nothing to measure: the fleet appears at once.
   */
  private get paced(): boolean { return typeof (this.game as Partial<Game>).precompile === 'function' }

  private readonly pacerState = { have: 0, wanted: 0, targetMs: 1000 / 60, level: 0, open: false, judge: false, keep: false }

  /** Reconcile outside the physics iterator so removing bots cannot skip another body's step. */
  update(dt = 0) {
    if (this.disposed) return
    this.navigator.advanceRoutes()
    this.daydream.update(dt)
    if (this.remote || this.suspendDiagnosticPacing) return
    // The host's count is an upper bound; the level's budget and what this device was measured
    // to carry come under it. One arrival or departure at a time, an interval apart.
    const wanted = this.requested
    if (!this.paced || this.capture) {
      while (this.bots.length > wanted) this.removeLast()
      while (this.bots.length < wanted) { const built = this.build(this.bots.length); if (!built) break; this.enter(built.bot, built.place, this.bots.length) }
    } else {
      // Drop excess bots right away when humans fill the room, without waiting for arrivalInterval.
      while (this.bots.length > this.roomBotCap) this.depart()
      const governor = (this.game as { quality?: { governor?: { targetMs: number; level: number } } }).quality?.governor
      // A bot still compiling counts as here: it is judged from the moment it was asked for.
      // Wall time: performance.now() and the frame's own duration. Right for players; under a
      // capture tool's virtual clock frames look free or costly regardless of the real work.
      const gate = this.gate()
      const rawFrameMs = (this.game as { lastFrameMs?: number }).lastFrameMs
      const frameMs = typeof rawFrameMs === 'number' && rawFrameMs > 0 ? rawFrameMs : dt * 1000
      const ps = this.pacerState
      ps.have = this.bots.length + (this.arriving ? 1 : 0)
      ps.wanted = wanted
      ps.targetMs = governor?.targetMs ?? 1000 / 60
      ps.level = governor?.level ?? 0
      ps.open = gate !== 'closed'
      ps.judge = gate === 'playing'
      ps.keep = botsKeepCount.value
      const action = this.pacer.step(performance.now(), frameMs, ps)
      if (action === 'remove') { if (!this.arriving) this.depart() }
      else if (action === 'add' && !this.arriving && this.bots.length < this.roomBotCap) {
        this.arriving = true
        void this.arrive(this.bots.length).catch(error => { console.warn('Bot arrival failed', error); return false }).finally(() => { this.arriving = false })
      }
    }
    // On a round world most of the map is behind the planet. A bot there still drives (its
    // physics is the host's to run) but there is nothing of it to draw (roundCull.ts, which
    // also serves remote players and bots simulated elsewhere).
    this.cull.begin(this.game.camera, this.game.scene)
    for (const bot of this.bots) bot.setHidden(VehicleHidden.cull, this.cull.hidden(bot.body.translation()))
  }
  /**
   * Every hidden node of every bot: a bot hidden this frame (behind the camera or over the horizon,
   * see update) and, inside any bot, its other distance looks (hidden groups such as Box arm mid
   * body and the silhouette, around visible merged models). A quality change draws them too, so a
   * level's vehicle and shadow materials are built before they come into view in play: Medium is the
   * first level with shadows, and a bot that later drove into another look built that look in play.
   */
  *precompileQualityMeshes(): Iterable<Mesh> {
    const hidden: Object3D[] = []
    // Parents first: the preparation shows a node only once its ancestors are shown.
    const visit = (o: Object3D) => { if (!o.visible) hidden.push(o); for (const c of o.children) visit(c) }
    for (const bot of this.bots) visit(bot.object as unknown as Object3D)
    yield* hidden as unknown as Mesh[]
  }
  dispose() {
    this.disposed = true
    this.choreo.stop()
    this.endCapture(false)
    if (pathBotSource() === this.botSubjects) setPathBotSource(null)
    this.offWorld?.()
    this.offParams()
    this.covered.dispose()
    this.races.setHooks(null)
    this.daydream.dispose(); this.navigator.dispose?.()
    this.clearBots()
    this.targets = []
    this.allVehicles.length = 0
    this.sights = null
  }
}

/** Apply overrides to a bot's personality in place, and name its strongest trait again. */
function applyTraits(p: Personality, traits: BotTraits | undefined): void {
  if (!traits) return
  for (const key of BOT_TRAITS) { const v = traits[key]; if (typeof v === 'number' && Number.isFinite(v)) p[key] = Math.min(1, Math.max(0, v)) }
  const names = { boldness: 'daredevil', curiosity: 'explorer', sociability: 'shadow', mischief: 'trickster', patience: 'cruiser' } as const
  let best = -1
  for (const key of BOT_TRAITS) if (p[key] > best) { best = p[key]; p.archetype = names[key] }
}

/** The personality's own values, recorded the first time they are asked for (before any override). */
function natureOf(p: Personality, natures: WeakMap<object, BotTraits>): BotTraits {
  let n = natures.get(p)
  if (!n) { n = { boldness: p.boldness, curiosity: p.curiosity, sociability: p.sociability, mischief: p.mischief, patience: p.patience }; natures.set(p, n) }
  return n
}
