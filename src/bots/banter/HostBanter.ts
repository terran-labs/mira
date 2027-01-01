/**
 * Puts the banter director (Director.ts) in the game. Only the client that simulates the
 * bots (the host) runs it: it reads the real game state, the director decides, and the lines
 * go to the room as the bots' chat, so every player sees the same conversation.
 *
 * Cost: `update` adds a few seconds and returns on almost every frame. Twice a second it
 * samples each bot and player (a translation, a velocity and a height lookup each); once a
 * second the director thinks. Nothing here runs per physics step.
 */
import { StructurePlay } from '../play/StructurePlay'
import type { CreatureEncounterEvent, CreatureEncounterSpeaker } from '../play/CreatureEncounter'
import { CreatureLines, creatureLocation } from './creatureLines'
import { chatOn } from '../../../shared/chat'
import type { Game, System } from '../../core/Game'
import type { Vehicle } from '../../vehicles/Vehicle'
import { BOT_ID_BASE, MODE_EXPLORE, MODE_TAG } from '../../../shared/protocol'
import { PlayDirector, playWithMe, type PlayPerson } from '../play/PlayDirector'
import { GrappleRideDirector } from '../play/GrappleRide'
import { SkyTowDirector } from '../play/SkyTow'
import { SolarCampfireDirector, type SolarCampfireHost } from '../play/SolarCampfire'
import { HoverPodBreach } from '../play/HoverPodBreach'
import { WildlifeWatchDirector, type WildlifeWatchSighting } from '../play/WildlifeWatch'
import { createHovercraftPilot } from '../pilot/hovercraft'
import { botsPodBreach } from '../params'
import { hoverSubMode } from '../../../shared/previewParams'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { worldLavaAltitude } from '../../../shared/params'
import { liveBots } from '../../net/bots'
import type { ChatChannel, ChatLine } from '../../net/chat'
import type { BotBrain, BotTerrain } from '../BotBrain'
import { canDrive, followYou, topThrottle } from '../params'
import { pointsOfInterest, type PointOfInterest } from '../nav'
import type { BanterDirector, BanterBot, BanterPlayer, Directive } from './Director'
import { shortName } from './voices'
import { cloudCoverage } from '../../world/sky/skyParams'
import { terrainLook } from '../../world/terrain/settings'
import { HostRescue } from '../rescue/HostRescue'
import type { BotGearHooks } from '../gear'
import type { Navigator } from '../pilot/types'
import { params } from '../../../shared/params'
import type { BotPlayState } from '../../../shared/protocol'

/** What the bridge needs from networking. NetClient satisfies it. */
export interface BanterNet {
  readonly hostTerm: number
  readonly isHost: boolean
  readonly connected: boolean
  readonly offlineSolo?: boolean
  readonly id: number
  readonly mode: number
  readonly chat: ChatChannel
  readonly players: ReadonlyMap<number, { id: number; kind: string; bot?: boolean; play?: boolean }>
  /** Host: someone broke free of a bot's cord themselves (net 'unhook'). Set by HostBanter. */
  onBotUnhooked?: (by: number, bot: number) => void
  /** Room-backed playful-bot consent and remaining cooldown per player (#978). */
  botPlayStates?(): ReadonlyMap<number, BotPlayState>
  /** Host: persist and broadcast one player's playful-bot consent and cooldown (#978). */
  setBotPlayState?(player: number, state: BotPlayState): void
  /** Room updated one player's playful-bot consent or cooldown (#978). Set by HostBanter. */
  onBotPlayState?: (player: number, state: BotPlayState | null) => void
  /** Whether a remote person's game is paused (a hidden tab). */
  pausedOf?(id: number): boolean
  displayName(id: number): string
  /** A bot's hidden role, for its voice. */
  botRole?(id: number): string
  vehicleOf(id: number): Vehicle | undefined
  readonly botGearHooks: BotGearHooks
  botCord(id: number): { flying: boolean; to: number | null } | null
  /** Every cord the host draws, players' included: a player hooking a stuck bot helps. */
  readonly bungee?: { cordOf(id: number): { flying: boolean; to: number | null } | null }
}

export interface BanterBots {
  readonly remote?: boolean
  readonly vehicles: readonly Vehicle[]
  readonly brainList: readonly BotBrain[]
  readonly navigator?: Navigator
  setCreatureEncounterSpeaker(speaker: CreatureEncounterSpeaker | null): void
}

// By terrain.look. 5 and 6 are regions of the Fire world and Mars (#1093), so they describe the
// ground and never name a world.
const LOOKS = ['volcanic', 'desert', 'alpine', 'island', 'icy', 'glassy', 'canyon-cut', 'lunar', 'swampy', 'rust-red']
const FEATURE_PHRASES: Record<string, [string, string]> = {
  vent: ['the lava vent', 'the hot spring'], peak: ['the peak', 'the peak'], summit: ['the summit', 'the summit'],
  shore: ['the lava shore', 'the shore'], 'road-end': ['the end of the road', 'the end of the road'],
  'road-mid': ['the road', 'the road'], spawn: ['the landing pad', 'the landing pad'],
  cavern: ['the secret cavern', 'the secret cavern'],
}
const SAMPLE = 0.5
const THINK = 1

function normalizeVehicleKind(kind: string): string {
  if (kind === 'buggy-classic' || kind === 'buggy-syn3h') return 'buggy'
  if (kind.includes('buggy-classic')) kind = kind.replace('buggy-classic', 'buggy')
  if (kind.includes('buggy-syn3h')) kind = kind.replace('buggy-syn3h', 'buggy')
  return kind
}

interface Track { air: number; idle: number; flipped: number }

type Position = { x: number; y: number; z: number }

export function terrainSightline(terrain: { wrapSize?: number; heightAt(x: number, z: number): number }, observer: Position, target: Position): boolean {
  const size = terrain.wrapSize
  const dx = size ? wrapDelta(observer.x, target.x, size) : target.x - observer.x
  const dz = size ? wrapDelta(observer.z, target.z, size) : target.z - observer.z
  const dy = target.y - observer.y
  if (dx * dx + dy * dy + dz * dz > 220 * 220) return false
  const steps = Math.ceil(Math.sqrt(dx * dx + dz * dz) * 0.25)
  const invSteps = 1 / steps
  for (let i = 1; i < steps; i++) {
    const t = i * invSteps
    const x = observer.x + dx * t, z = observer.z + dz * t
    if (terrain.heightAt(size ? wrapCoord(x, size) : x, size ? wrapCoord(z, size) : z) >= observer.y + dy * t + 1.5) return false
  }
  return true
}

export function invertedTime(previous: number, dt: number, zorbed: boolean, upY: number, speed: number): number {
  return !zorbed && upY < 0 && speed < 2 ? previous + dt : 0
}

export class HostBanter implements System {
  private Director?: typeof BanterDirector
  private loading = false
  private retryAt = 0
  private term: number | null = null
  // Mark lines in the bounded room scrollback so a slow or failed fetch retains no extra history.
  private waiting?: WeakSet<ChatLine>
  director: BanterDirector | null = null
  /** Bots rescuing each other (src/bots/rescue); runs with chatter on or off. */
  rescue: HostRescue | null = null
  /** Bots playing with people in Explore (src/bots/play): a grab for fun, and stop means stop. */
  play: PlayDirector | null = null
  /** Bots giving players a wild ride when grappled in a hovercraft or jet. */
  private readonly grappleTargets = new Map<number, number>()
  grappleRide: GrappleRideDirector | null = null
  /** Feisty bot jets occasionally hoisting fellow bots into the sky with Grapple. */
  skyTow: SkyTowDirector | null = null
  /** Bots gathering around a deployed Cyber Leviathan solar canopy in a campfire circle. */
  solarCampfire: SolarCampfireDirector | null = null
  /** Hovercraft bots breaching together (play/HoverPodBreach.ts, issue 455). */
  podBreach: HoverPodBreach | null = null
  /** Bots peacefully pausing at a respectful distance to watch native wildlife (#795). */
  wildlifeWatch: WildlifeWatchDirector | null = null
  readonly structures = new StructurePlay()
  /** Periodic cavern hangout director owned by StructurePlay (#516). */
  get cavernHangout() { return this.structures.cavernHangout }
  private sampleTime = 0
  private thinkTime = 0
  private readonly creatureLines = new CreatureLines()
  private readonly tracks = new Map<number, Track>()
  private botViews: BanterBot[] = []
  private playerViews: BanterPlayer[] = []
  private readonly humanVehicles: Vehicle[] = []
  private pois: PointOfInterest[] | null = null
  private readonly offWorld?: () => void
  private readonly unsubscribe: () => void
  private hour = 12
  /** Time spent in update, ms, for the cost report. */
  readonly cost = { calls: 0, ms: 0 }

  constructor(
    private readonly game: Game,
    private readonly terrain: BotTerrain,
    private readonly net: BanterNet,
    private readonly bots: BanterBots,
    private readonly environment?: { readonly hour: number },
    private readonly onLine?: (bot: number, name: string, text: string) => void,
  ) {
    this.offWorld = terrain.onRegenerate?.(() => {
      this.pois = null
      this.structures.clear()
      // A brush stroke edits the ground of the same world: the bots stay, and go on with what they were doing (#1508).
      if (terrain.regeneratedByReshape?.()) return
      this.creatureLines.clear()
      this.wildlifeWatch?.clear()
      this.solarCampfire?.dispose(); this.solarCampfire = null
      this.skyTow?.dispose(); this.skyTow = null
      this.podBreach?.dispose(); this.podBreach = null
      this.grappleRide?.dispose(); this.grappleRide = null
      this.play?.resetWorld()
      this.rescue?.dispose(); this.rescue = null
      this.tracks.clear()
      this.grappleTargets.clear()
    })
    // People's lines reach the director; it decides whether the bots answer or act.
    this.unsubscribe = net.chat.onHear((line) => {
      if (line.bot || line.system || !this.syncHost()) return
      if (this.ensurePlay().hear(line.from, line.text) || this.solarCampfire?.hear(line.from, line.text)) return
      if (this.director && this.botViews.length) this.director.hear(line.from, line.text)
      else if (!this.director || [...net.players.values()].some(p => p.bot)) {
        (this.waiting ??= new WeakSet()).add(line)
      }
    })
  }

  private clearHost(): void {
    this.bots.setCreatureEncounterSpeaker(null)
    this.creatureLines.clear()
    this.structures.clear()
    this.solarCampfire?.dispose(); this.solarCampfire = null
    this.wildlifeWatch?.dispose(); this.wildlifeWatch = null
    this.skyTow?.dispose(); this.skyTow = null
    this.podBreach?.dispose(); this.podBreach = null
    this.grappleRide?.dispose(); this.grappleRide = null
    this.play?.dispose(); this.play = null
    this.rescue?.dispose(); this.rescue = null
    this.director = null
    this.net.onBotUnhooked = undefined
    this.net.onBotPlayState = undefined
    this.tracks.clear()
    this.grappleTargets.clear()
    this.waiting = undefined
    this.botViews.length = this.playerViews.length = 0
  }

  private syncHost(): boolean {
    const term = this.net.connected && this.net.isHost ? this.net.hostTerm : null
    if (term !== this.term) {
      if (this.term !== null) this.clearHost()
      this.term = term
    }
    if (term === null) return false
    if (!this.Director && !this.loading && performance.now() >= this.retryAt) {
      this.loading = true
      // Cache only the code. A welcome, departure or handover during the fetch
      // must never install a director or replay another host's pending requests.
      import('./Director').then(module => { this.Director = module.BanterDirector })
        .catch(error => { this.retryAt = performance.now() + 5000; console.error('Mira: could not load bot dialogue', error) })
        .finally(() => { this.loading = false })
    }
    return true
  }

  private updateRides(): void {
    const net = this.net
    this.grappleRide ??= new GrappleRideDirector({
      now: () => this.game.time,
      racing: () => this.bots.brainList.some((b) => b.raceGoal),
      people: () => {
        if (net.offlineSolo) return net.vehicleOf(net.id)?.kind === 'rey' ? [{ id: net.id, name: '', rey: true }] : []
        const list: { id: number; name: string; rey: boolean }[] = []
        for (const p of net.players.values()) if (!p.bot) list.push({ id: p.id, name: net.displayName(p.id), rey: net.vehicleOf(p.id)?.kind === 'rey' })
        return list
      },
      playerCord: (id) => net.bungee?.cordOf(id) ?? null,
      bot: (botId) => {
        const brain = this.bots.brainList[botId - BOT_ID_BASE]
        return brain ? { id: botId, brain, vehicle: brain.vehicle } : null
      },
      terrain: this.terrain,
      rescuing: (botId) => this.rescue?.active().some((r) => r.stuck === botId || r.rescuers.includes(botId)) ?? false,
      sayEvent: (botId, key, ctx) => this.director?.sayEvent(botId, key, ctx) ?? false,
    })
    this.grappleRide.update()
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt < 0) return
    const host = this.syncHost()
    if (!host) {
      if (this.net.offlineSolo && !this.bots.remote) {
        if (this.grappleRide || this.net.bungee?.cordOf(this.net.id)) this.updateRides()
      } else if (this.grappleRide) {
        this.grappleRide.dispose()
        this.grappleRide = null
      }
      return
    }
    this.sampleTime += dt; this.thinkTime += dt
    if (this.sampleTime < SAMPLE) {
      if (this.grappleRide) {
        for (const person of this.net.players.values()) {
          if (person.bot) continue
          const cord = this.net.bungee?.cordOf(person.id)
          const target = cord && !cord.flying ? cord.to : null
          const previous = this.grappleTargets.get(person.id)
          if (target === null || target < BOT_ID_BASE) this.grappleTargets.delete(person.id)
          else this.grappleTargets.set(person.id, target)
          if (previous !== this.grappleTargets.get(person.id)) this.grappleRide.update()
        }
      }
      return
    }
    const t0 = performance.now()
    const elapsed = this.sampleTime
    this.sampleTime = 0
    const net = this.net
    if (this.Director && !this.director) {
      this.director = new this.Director(this.world(), this.hooks(), { seed: `${this.net.id}:${Date.now()}`, onLine: this.onLine })
      this.bots.setCreatureEncounterSpeaker((vehicle, event) => this.speakCreatureEncounter(vehicle, event))
    }
    this.rescue ??= new HostRescue(this.terrain, {
      get isHost() { return net.isHost }, get connected() { return net.connected }, get mode() { return net.mode },
      vehicleOf: (id) => net.vehicleOf(id), get botGearHooks() { return net.botGearHooks }, botCord: (id) => net.botCord(id),
      displayName: (id) => net.displayName(id), botRole: (id) => net.botRole?.(id) ?? '', people: () => {
        const ids: number[] = []
        for (const p of net.players.values()) if (!p.bot) ids.push(p.id)
        return ids
      },
      playerCord: (id) => net.bungee?.cordOf(id) ?? null,
    }, this.bots, this.bots.navigator ?? null, (e) => this.director?.rescue(e), (bot) => this.withPlayer(bot), (bot) => this.director?.playerOf(bot) ?? null, (bot) => (this.skyTow?.isTarget(bot) ?? false) || (this.solarCampfire?.hasBot(bot) ?? false) || (this.wildlifeWatch?.hasBot(bot) ?? false))
    this.rescue.update(elapsed)
    this.sample(elapsed)
    this.ensurePlay().update()
    const humans = this.humanVehicles
    humans.length = 0
    for (const person of net.players.values()) {
      if (person.bot) continue
      const v = net.vehicleOf(person.id)
      if (v) humans.push(v)
    }
    this.structures.update(this.game.time, this.terrain, this.bots.brainList,
      humans, net.mode === MODE_EXPLORE,
      (brain, words) => this.director?.announce(BOT_ID_BASE + this.bots.brainList.indexOf(brain), words))
    this.updateRides()
    this.skyTow ??= new SkyTowDirector({
      now: () => this.game.time,
      explore: () => net.mode === MODE_EXPLORE && !this.bots.brainList.some((b) => b.raceGoal),
      bots: () => this.bots.brainList.map((b, i) => ({
        id: BOT_ID_BASE + i,
        brain: b,
        vehicle: b.vehicle,
        mischief: b.mind?.personality.mischief ?? 0.5,
        boldness: b.mind?.personality.boldness ?? 0.5,
      })),
      terrain: this.terrain,
      gear: (botId) => this.rescue?.skyTowGear(botId) ?? null,
      rescuing: (botId) => this.rescue?.active().some((r) => r.stuck === botId || r.rescuers.includes(botId)) ?? false,
      distance: (a, b) => { const p = a.body.translation(), q = b.body.translation(), w = this.terrain.wrapSize; if (w) return wrapDistance(p.x, p.z, q.x, q.z, w); const dx = p.x - q.x, dz = p.z - q.z; return Math.sqrt(dx * dx + dz * dz) },
      say: (bot, text) => this.director?.announce(bot, text) ?? false,
    }, { seed: `${this.net.id}:${Date.now()}` })
    this.skyTow.update()
    this.podBreach ??= new HoverPodBreach({
      now: () => this.game.time,
      explore: () => net.mode === MODE_EXPLORE && !this.bots.brainList.some((b) => b.raceGoal),
      bots: () => this.bots.brainList.map((b, i) => ({ id: BOT_ID_BASE + i, brain: b, vehicle: b.vehicle })),
      terrain: this.terrain,
      rescuing: (botId) => this.rescue?.active().some((r) => r.stuck === botId || r.rescuers.includes(botId)) ?? false,
      enabled: () => Boolean(botsPodBreach.value) && Boolean(hoverSubMode.value),
      pilot: (vehicle) => createHovercraftPilot(vehicle, this.terrain),
    })
    this.podBreach.update()
    this.solarCampfire ??= new SolarCampfireDirector({
      now: () => this.game.time,
      explore: () => net.mode === MODE_EXPLORE && !this.bots.brainList.some((b) => b.raceGoal),
      hosts: () => {
        const list: SolarCampfireHost[] = []
        for (const p of net.players.values()) {
          if (p.bot) continue
          const v = net.vehicleOf(p.id)
          if (v) list.push({ id: p.id, name: net.displayName(p.id), vehicle: v })
        }
        for (let i = 0; i < this.bots.brainList.length; i++) {
          const id = BOT_ID_BASE + i
          list.push({ id, name: net.displayName(id), vehicle: this.bots.brainList[i].vehicle })
        }
        return list
      },
      bots: () => this.bots.brainList.map((b, i) => ({ id: BOT_ID_BASE + i, brain: b, vehicle: b.vehicle })),
      terrain: this.terrain,
      gear: (botId) => this.rescue?.campfireGear(botId) ?? null,
      rescuing: (botId) => this.rescue?.active().some((r) => r.stuck === botId || r.rescuers.includes(botId)) ?? false,
      distance: (a, b) => { const p = a.body.translation(), q = b.body.translation(), w = this.terrain.wrapSize; if (w) return wrapDistance(p.x, p.z, q.x, q.z, w); const dx = p.x - q.x, dz = p.z - q.z; return Math.sqrt(dx * dx + dz * dz) },
      sayEvent: (botId, key, ctx, exempt) => this.director?.sayEvent(botId, key, ctx, exempt) ?? false,
      hour: () => this.hour,
      botName: (botId) => shortName(net.displayName(botId)),
      sayTemplate: (botId, template, ctx, exempt) => this.director?.sayTemplate(botId, template, ctx, exempt) ?? false,
    }, { seed: `${this.net.id}:${Date.now()}` })
    this.solarCampfire.update()
    this.wildlifeWatch ??= new WildlifeWatchDirector({
      now: () => this.game.time,
      explore: () => net.mode === MODE_EXPLORE && !this.bots.brainList.some((b) => b.raceGoal),
      bots: () => this.bots.brainList.map((b, i) => ({ id: BOT_ID_BASE + i, brain: b, vehicle: b.vehicle })),
      terrain: this.terrain,
      rescuing: (botId) => this.rescue?.active().some((r) => r.stuck === botId || r.rescuers.includes(botId)) ?? false,
      say: (sighting) => this.speakWildlifeWatch(sighting),
    }, `${this.net.id}:${Date.now()}`)
    this.wildlifeWatch.update()
    if (this.director && this.waiting) {
      if (this.botViews.length) {
        for (const line of net.chat.lines) {
          if (this.waiting.has(line)) this.director.hear(line.from, line.text)
        }
        this.waiting = undefined
      } else if (![...net.players.values()].some(p => p.bot)) this.waiting = undefined
    }
    if (this.thinkTime >= THINK) { this.thinkTime = 0; this.director?.tick() }
    this.cost.calls++; this.cost.ms += performance.now() - t0
  }

  private speakCreatureEncounter(vehicle: Vehicle, event: CreatureEncounterEvent): boolean {
    const director = this.director
    if (!director || !this.net.connected || !this.net.isHost || this.net.hostTerm !== this.term
      || this.net.mode !== MODE_EXPLORE || !chatOn.value || !director.chatterOn || !vehicle.body.isValid()) return false
    const index = this.bots.vehicles.indexOf(vehicle)
    if (index < 0) return false
    const location = creatureLocation(event.position, this.terrain.spawnPoint(0).position, this.terrain.wrapSize)
    if (!location || !Number.isFinite(event.position.y)) return false
    if (event.kind === 'sighting' && !terrainSightline(this.terrain, vehicle.body.translation(), event.position)) return false
    return this.creatureLines.announce(this.game.time, event, location,
      (key, context) => director.sayEvent(BOT_ID_BASE + index, key, context))
  }

  private speakWildlifeWatch(sighting: WildlifeWatchSighting): boolean {
    const director = this.director
    if (!director || !this.net.connected || !this.net.isHost || this.net.hostTerm !== this.term
      || this.net.mode !== MODE_EXPLORE || !chatOn.value || !director.chatterOn) return false
    const vehicle = this.bots.brainList[sighting.botId - BOT_ID_BASE]?.vehicle
    if (!vehicle || !vehicle.body.isValid()) return false
    const location = creatureLocation(sighting.position, this.terrain.spawnPoint(0).position, this.terrain.wrapSize)
    if (!location || !Number.isFinite(sighting.position.y)) return false
    if (!terrainSightline(this.terrain, vehicle.body.translation(), sighting.position)) return false
    return this.creatureLines.announceWildlife(this.game.time, sighting.creatureId, sighting.label, location,
      (key, context) => director.sayEvent(sighting.botId, key, context))
  }

  dispose(): void { this.offWorld?.(); this.unsubscribe(); this.clearHost() }

  private ensurePlay(): PlayDirector {
    if (this.play) return this.play
    const net = this.net
    const play = new PlayDirector({
      now: () => this.game.time,
      explore: () => net.mode === MODE_EXPLORE && !this.bots.brainList.some(b => b.raceGoal),
      people: () => this.playPeople(),
      bots: () => this.bots.brainList.map((b, i) => ({ id: BOT_ID_BASE + i, vehicle: b.vehicle, free: b.vehicle.body.isValid() && !b.directive && !b.raceGoal })),
      // Read this.rescue dynamically so a world rebuild's replacement HostRescue is used (#978).
      tug: (bot, target, pull, hold) => this.rescue?.tug(bot, target, pull, hold) ?? null,
      attached: (bot, person) => { const c = net.botCord(bot); return !!c && !c.flying && c.to === person },
      say: (bot, text, exempt) => this.director?.announce(bot, text, exempt) ?? false,
      distance: (a, b) => { const p = a.body.translation(), q = b.body.translation(), w = this.terrain.wrapSize; if (w) return wrapDistance(p.x, p.z, q.x, q.z, w); const dx = p.x - q.x, dz = p.z - q.z; return Math.sqrt(dx * dx + dz * dz) },
      onStateChange: (person, state) => net.setBotPlayState?.(person, state),
    }, `${this.net.id}:${Date.now()}`)
    const synced = net.botPlayStates?.()
    if (synced) {
      for (const [id, state] of synced) {
        const info = net.players.get(id)
        if (info && !info.bot) play.applyState(id, state, info.play !== false)
      }
    }
    net.onBotUnhooked = (by, bot) => { this.play?.unhooked(by, bot); this.solarCampfire?.unhooked(by, bot) }
    net.onBotPlayState = (player, state) => {
      const info = net.players.get(player)
      this.play?.applyState(player, state, info?.play !== false)
    }
    this.play = play
    return play
  }

  /**
   * The people the bots may play with, and whether each is busy or struggling right now: fast,
   * airborne, in lava or water, on their side or roof, arriving, paused. (Racing is the whole
   * room's, in `explore`.) Uses the tracks `sample` keeps.
   */
  private playPeople(): PlayPerson[] {
    const out: PlayPerson[] = []
    for (const info of this.net.players.values()) {
      if (info.bot) continue
      const v = this.net.vehicleOf(info.id)
      if (!v || !v.body.isValid()) continue
      const p = v.body.translation(), vel = v.body.linvel(), r = v.body.rotation()
      const track = this.tracks.get(info.id)
      const liquid = this.terrain.liquidHeightAt?.(p.x, p.z)
      const wet = liquid != null && Number.isFinite(liquid) && liquid > this.terrain.heightAt(p.x, p.z) && p.y < liquid + 1
      const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
      const paused = this.net.pausedOf?.(info.id) === true
      const busy = vel.x * vel.x + vel.z * vel.z > 400 || (track?.air ?? 0) > 0 || wet || upY < 0.5
        || v.object.userData.materializing === true || paused
      const allows = info.play !== false && (info.id !== this.net.id || playWithMe.value !== false)
      out.push({ id: info.id, name: this.net.displayName(info.id), vehicle: v, allows, busy, unavailable: paused || wet })
    }
    return out
  }

  /** The player a bot is with: one who asked it, or the host it trails by default when close. */
  private withPlayer(bot: number): number | null {
    const asked = this.director?.playerOf(bot) ?? null
    if (asked !== null) return asked
    const brain = this.bots.brainList[bot - BOT_ID_BASE]
    const host = this.net.vehicleOf(this.net.id)
    if (!brain || !host || brain.mood !== 'chase' || !brain.vehicle.body.isValid() || !host.body.isValid()) return null
    const a = brain.vehicle.body.translation(), b = host.body.translation()
    const w = this.terrain.wrapSize
    const dx = w ? wrapDelta(b.x, a.x, w) : a.x - b.x
    const dz = w ? wrapDelta(b.z, a.z, w) : a.z - b.z
    return dx * dx + dz * dz < 2500 ? this.net.id : null
  }

  private seaKindParam = params.get('world.seaKind')
  private seaKindValue(): number {
    if (!this.seaKindParam) this.seaKindParam = params.get('world.seaKind')
    return Math.round(Number(this.seaKindParam?.value ?? 0))
  }

  private sample(dt: number): void {
    this.hour = this.environment?.hour ?? this.hour
    const lava = worldLavaAltitude.value
    const lavaSea = this.seaKindValue() === 0
    const brains = this.bots.brainList
    const views = this.botViews
    views.length = 0
    for (const [id, v] of liveBots(this.bots.vehicles, this.game.world)) {
      const brain = brains[id - BOT_ID_BASE]
      if (!brain) continue
      const p = v.body.translation(), vel = v.body.linvel()
      const track = this.track(id, v, dt, p, vel)
      const trouble = brain.trouble
      const sight = brain.mind?.sightKind ?? null
      const dest = brain.mind?.activity.destination
      const w = this.terrain.wrapSize
      const sdx = dest ? (w ? wrapDelta(p.x, dest.x, w) : dest.x - p.x) : 0
      const sdz = dest ? (w ? wrapDelta(p.z, dest.z, w) : dest.z - p.z) : 0
      views.push({
        id, name: this.net.displayName(id), role: this.net.botRole?.(id), x: p.x, y: p.y, z: p.z, speed: Math.sqrt(vel.x * vel.x + vel.z * vel.z),
        activity: brain.mind?.activity.kind ?? brain.mood, caption: brain.mind?.caption ?? 'driving about',
        stuckFor: trouble.stuck, flippedFor: Math.max(trouble.flipped, track.flipped), bogFor: trouble.bog, airFor: track.air, resets: brain.rescues,
        nearLava: lavaSea && p.y - lava < 2.5 && p.y - lava > -1,
        sight: sight && dest && sdx * sdx + sdz * sdz < 900 ? sight : null,
      })
    }
    const players = this.playerViews
    players.length = 0
    for (const info of this.net.players.values()) {
      if (info.bot) continue
      const v = this.net.vehicleOf(info.id)
      if (!v || !v.body.isValid()) continue
      const p = v.body.translation(), vel = v.body.linvel()
      const track = this.track(info.id, v, dt, p, vel)
      players.push({ zorbed: v.zorbed, id: info.id, name: this.net.displayName(info.id), x: p.x, y: p.y, z: p.z, speed: Math.sqrt(vel.x * vel.x + vel.z * vel.z), airFor: track.air, idleFor: track.idle, kind: normalizeVehicleKind(info.kind), flippedFor: track.flipped, stuckFor: 0 })
    }
    // A chasing bot that reaches its player has tagged them.
    for (const b of views) {
      const brain = brains[b.id - BOT_ID_BASE]
      const d = brain?.directive
      if (d?.kind !== 'chase' || !d.leader.body.isValid()) continue
      const q = d.leader.body.translation()
      const w = this.terrain.wrapSize
      const cdx = w ? wrapDelta(b.x, q.x, w) : q.x - b.x
      const cdz = w ? wrapDelta(b.z, q.z, w) : q.z - b.z
      if (cdx * cdx + cdz * cdz < 36) this.director?.caught(b.id)
    }
  }

  /** Seconds in the air, sitting still and upside down, accumulated per vehicle. */
  private track(id: number, v: Vehicle, dt: number, knownP?: { x: number; y: number; z: number }, knownVel?: { x: number; y: number; z: number }): Track {
    let t = this.tracks.get(id)
    if (!t) this.tracks.set(id, (t = { air: 0, idle: 0, flipped: 0 }))
    const p = knownP ?? v.body.translation(), vel = knownVel ?? v.body.linvel(), q = v.body.rotation()
    const ground = this.terrain.heightAt(p.x, p.z)
    const speed3 = Math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z)
    t.air = p.y - ground > 2.6 ? t.air + dt : 0
    t.idle = speed3 < 0.8 ? t.idle + dt : 0
    // The body's up vector's y component: 1 - 2(x^2 + z^2).
    const upY = 1 - 2 * (q.x * q.x + q.z * q.z)
    t.flipped = invertedTime(t.flipped, dt, v.zorbed, upY, speed3)
    return t
  }

  private world() {
    const self = this
    return {
      get wrapSize() { return self.terrain.wrapSize },
      now: () => this.game.time,
      bots: () => self.botViews,
      players: () => self.playerViews,
      hour: () => self.hour,
      planet: () => LOOKS[Math.round(terrainLook.value)] ?? 'small',
      sea: () => (self.seaKindValue() === 0 ? 'lava' as const : 'water' as const),
      hasLineOfSight: (a: BanterBot, b: BanterBot | BanterPlayer) => terrainSightline(self.terrain, a, b),
      cloudy: () => cloudCoverage.value > 0.55,
      feature: (x: number, z: number) => {
        self.pois ??= pointsOfInterest(self.terrain)
        const water = self.seaKindValue() === 1
        let best: PointOfInterest | null = null, bestD2 = 45 * 45
        const w = self.terrain.wrapSize
        for (const poi of self.pois) {
          if (poi.kind === 'road-mid') continue
          const dx = w ? wrapDelta(x, poi.x, w) : poi.x - x
          const dz = w ? wrapDelta(z, poi.z, w) : poi.z - z
          const d2 = dx * dx + dz * dz
          if (d2 < bestD2) { bestD2 = d2; best = poi }
        }
        if (!best) return null
        const phrase = FEATURE_PHRASES[best.kind]?.[water ? 1 : 0] ?? 'this spot'
        return { kind: best.kind, phrase }
      },
    }
  }

  private hooks() {
    return {
      say: (bot: number, text: string) => this.net.chat.sendAsBot(bot, text),
      allows: (what: 'follow' | 'drive') => canDrive.value && topThrottle.value > 0 && (what === 'drive' || followYou.value > 0),
      tagOn: () => this.net.mode === MODE_TAG,
      direct: (bot: number, d: Directive | null) => this.direct(bot, d),
      helpPlayer: (player: number) => this.rescue?.helpPlayer(player) ?? false,
    }
  }

  private direct(botId: number, d: Directive | null): boolean {
    const brain = this.bots.brainList[botId - BOT_ID_BASE]
    if (!brain?.mind) return false
    // A rescue in progress owns the bot; chat requests wait for it.
    if (brain.directive?.kind === 'control') return false
    if (!d) { brain.directive = null; return true }
    const until = brain.clock + d.seconds
    if (d.kind === 'stay') { brain.directive = { kind: 'stay', until }; return true }
    const leader = d.kind === 'pursueBot' ? this.net.vehicleOf(d.bot) : this.net.vehicleOf(d.player)
    if (!leader || !leader.body.isValid()) return false
    switch (d.kind) {
      case 'follow': brain.directive = { kind: 'follow', leader, until }; return true
      case 'chase': case 'pursueBot': brain.directive = { kind: 'chase', leader, until }; return true
      case 'avoid': brain.directive = { kind: 'avoid', threat: leader, until }; return true
      case 'goto': {
        const p = leader.body.translation()
        brain.directive = { kind: 'goto', x: p.x, y: p.y, z: p.z, radius: 9, until }
        return true
      }
    }
  }
}
