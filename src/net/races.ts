import type { ClientMessage, RaceState } from '../../shared/protocol'
import type { BotRaceCandidate, BotRaceHooks } from '../bots/races'

export interface RaceRole { id: number; host: boolean; connected: boolean }
export interface RacePresentation {
  /** Actual local play/lobby state, supplied by the composition root. */
  isDriving(): boolean
  setRace?(snapshot: Readonly<RaceState> | null, roomNow: () => number, role: Readonly<RaceRole>): void
}
export interface RaceBots {
  setRaces?(hooks: BotRaceHooks | null): void
  applyRace?(snapshot: RaceState | null): void
}

const EMPTY_CANDIDATES: readonly BotRaceCandidate[] = []

/** Network lifecycle only. The bot director decides races; the UI only presents snapshots. */
export class RaceBridge {
  snapshot: RaceState | null = null
  private presentation: RacePresentation | null = null
  private installed: RaceBots | null = null
  private readyConnected = false
  private readyId = -1
  private readyDriving = false
  private hasRole = false
  private roleId = -1
  private roleHost = false
  private roleConnected = false
  private readonly hooks: BotRaceHooks

  constructor(private readonly ctx: {
    now(): number
    role(): RaceRole
    synced(): boolean
    bots(): RaceBots | null
    candidates(): readonly BotRaceCandidate[]
    send(message: ClientMessage): void
  }) {
    this.hooks = { now: ctx.now, candidates: () => this.driving ? ctx.candidates() : EMPTY_CANDIDATES, publish: race => {
      const role = ctx.role()
      if (role.connected && role.host) ctx.send({ type: 'race', race })
    } }
  }

  get driving(): boolean { return this.presentation?.isDriving() === true }
  configure(presentation: RacePresentation): void { this.presentation = presentation; this.update(); this.present() }

  update(): void {
    const role = this.ctx.role()
    const driving = this.driving
    if (role.connected !== this.readyConnected || (role.connected && (role.id !== this.readyId || driving !== this.readyDriving))) {
      this.readyConnected = role.connected
      this.readyId = role.connected ? role.id : -1
      this.readyDriving = role.connected ? driving : false
      if (role.connected) this.ctx.send({ type: 'race-ready', driving })
    }
    const bots = role.connected && role.host && this.ctx.synced() && this.presentation ? this.ctx.bots() : null
    if (bots !== this.installed) {
      this.installed?.setRaces?.(null)
      this.installed = bots
      bots?.setRaces?.(this.hooks)
      bots?.applyRace?.(this.snapshot)
    }
    if (!this.hasRole || role.id !== this.roleId || role.host !== this.roleHost || role.connected !== this.roleConnected) {
      this.hasRole = true
      this.roleId = role.id
      this.roleHost = role.host
      this.roleConnected = role.connected
      this.present()
    }
  }

  receive(snapshot: RaceState | null): void {
    // WebSocket delivery is ordered. A lower revision can be a rejection correction for
    // an optimistic host proposal, so only the director knows whether it is stale.
    this.snapshot = snapshot
    this.installed?.applyRace?.(snapshot)
    this.present()
  }

  leave(): void {
    const role = this.ctx.role()
    if (role.connected && this.snapshot?.participants.some(p => p.id === role.id && p.status === 'racing')) {
      this.ctx.send({ type: 'race-leave', id: this.snapshot.id })
    }
  }

  cancel(): void {
    const role = this.ctx.role(), race = this.snapshot
    if (role.connected && role.host && race && (race.phase === 'countdown' || race.phase === 'running')) {
      this.ctx.send({ type: 'race', race: { ...race, revision: race.revision + 1, phase: 'cancelled', winnerId: null, reason: 'Host cancelled' } })
    }
  }

  disconnect(): void {
    this.readyConnected = false; this.readyId = -1; this.readyDriving = false
    this.hasRole = false; this.roleId = -1; this.roleHost = false; this.roleConnected = false
    this.installed?.setRaces?.(null); this.installed = null
    this.snapshot = null
    this.present()
  }

  private present(): void { this.presentation?.setRace?.(this.snapshot, this.ctx.now, this.ctx.role()) }
}
