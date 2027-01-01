import type { RaceState, RaceUpdate } from '../../shared/protocol'
import { nearestImage, wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Terrain } from '../world/Terrain'
import type { Vehicle } from '../vehicles/Vehicle'
import type { Navigator } from './pilot/types'
import type { PointOfInterest } from './nav'
import { planRoute } from './nav/budget'
import { GROUND_PROFILE } from './pilot/ground'

export interface BotRaceCandidate { id: number; vehicle: Vehicle; active: boolean; human: boolean }
export interface BotRaceHooks {
  /** Synchronized room clock in seconds. Install hooks only after clock synchronization. */
  now(): number
  /** Initially the actively driving host and its bots. Never lobby spectators. */
  candidates(): readonly BotRaceCandidate[]
  publish(update: RaceUpdate): void
}
const COUNTDOWN = 5, RUN = 120, RESULT = 8, COOLDOWN = 90
const FINISH_RING_X = new Float64Array(8)
const FINISH_RING_Z = new Float64Array(8)
for (let i = 0; i < 8; i++) {
  const a = i * Math.PI / 4
  FINISH_RING_X[i] = Math.cos(a) * 10
  FINISH_RING_Z[i] = Math.sin(a) * 10
}
const groundVehicle = (v: Vehicle) => v.kind !== 'jet' && v.kind !== 'hovercraft'

/** Host-only race decisions. The room accepts transitions; this never advances on UI time. */
export class BotRaces {
  private hooks: BotRaceHooks | null = null
  private state: RaceUpdate | null = null
  private acknowledged = false
  private sentAt = 0
  private endsAt = 0
  private nextAt = 0
  private serial = 0
  private planning: Generator<void, void, void> | null = null
  private readonly previous = new Map<number, { x: number; y: number; z: number; teleportSeq: number }>()
  private readonly candidateById = new Map<number, BotRaceCandidate>()
  constructor(private readonly terrain: Terrain, private readonly navigator: Navigator, private readonly places: () => readonly PointOfInterest[]) {}
  setHooks(hooks: BotRaceHooks | null) {
    if (hooks === this.hooks) return
    this.stopPlanning()
    this.hooks = hooks; this.state = null; this.acknowledged = false; this.previous.clear()
    this.nextAt = hooks ? hooks.now() + 30 : Infinity
  }
  /** Accept server corrections, withdrawals and cancellations, including reconnect snapshots. */
  apply(state: RaceState | null) {
    if (!this.hooks) return
    if (!state) {
      if (this.state) this.nextAt = Math.max(this.nextAt, this.hooks.now() + COOLDOWN)
      this.state = null; this.previous.clear(); return
    }
    // A host must not adopt another host's simulation after transfer.
    if (!this.state || state.id !== this.state.id || (this.acknowledged && state.revision < this.state.revision)) return
    const updatedAt = Number.isFinite(state.updatedAt) ? state.updatedAt : this.hooks.now()
    const remainingMs = Number.isFinite(state.remainingMs) ? Math.max(0, state.remainingMs) : 0
    this.state = { ...state, remainingMs, destination: { ...state.destination }, participants: state.participants.map(p => ({ ...p })) }
    this.endsAt = updatedAt + remainingMs / 1000
    this.acknowledged = true
    if (state.phase === 'finished' || state.phase === 'cancelled') this.nextAt = Math.max(this.nextAt, updatedAt + COOLDOWN)
  }
  private stopPlanning() {
    this.planning?.return()
    this.planning = null
  }
  cancel(reason = 'world-changed') {
    this.stopPlanning()
    if (this.state && this.state.phase !== 'finished' && this.state.phase !== 'cancelled') this.transition('cancelled', RESULT, null, reason)
  }
  /** Destination for a participating bot. Countdown asks it to wait; humans keep control. */
  goal(vehicle: Vehicle): { countdown: boolean; destination: RaceUpdate['destination'] } | null {
    const state = this.state
    if (!state || !this.acknowledged || (state.phase !== 'countdown' && state.phase !== 'running')) return null
    const candidates = this.hooks?.candidates()
    if (!candidates) return null
    let candidateId = -1
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      if (!c.human && c.vehicle === vehicle) { candidateId = c.id; break }
    }
    if (candidateId < 0) return null
    const participants = state.participants
    for (let i = 0; i < participants.length; i++) {
      const p = participants[i]
      if (p.id === candidateId && p.status === 'racing') {
        return { countdown: state.phase === 'countdown', destination: state.destination }
      }
    }
    return null
  }
  update() {
    if (!this.hooks) return
    const now = this.hooks.now()
    if (!Number.isFinite(now)) return
    if (!this.state) {
      const candidates = this.hooks.candidates()
      let hasHumanGround = false
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i]
        if (c.human && c.active && c.vehicle.body.isValid() && groundVehicle(c.vehicle)) { hasHumanGround = true; break }
      }
      if (!hasHumanGround) {
        this.stopPlanning()
        this.nextAt = Math.max(this.nextAt, now + 30)
        return
      }
      if (!this.planning && now < this.nextAt) return
      this.planning ??= this.start()
      if (this.planning.next().done) {
        this.planning = null
        this.nextAt = now + 10
      }
      return
    }
    if (!this.acknowledged) {
      // A rejected/disconnected publication must not leave bots controlled indefinitely.
      if (now - this.sentAt > 5) { this.state = null; this.previous.clear(); this.nextAt = now + COOLDOWN }
      return
    }
    const state = this.state
    if (state.phase === 'finished' || state.phase === 'cancelled') {
      if (now >= this.endsAt) { this.state = null; this.previous.clear() }
      return
    }
    const candidates = this.hooks.candidates()
    const byId = this.candidateById
    byId.clear()
    for (let i = 0; i < candidates.length; i++) byId.set(candidates[i].id, candidates[i])
    let changed = false
    let racingCount = 0
    let hasRacingHuman = false
    const participants = state.participants
    for (let i = 0; i < participants.length; i++) {
      const p = participants[i]
      if (p.status !== 'racing') continue
      const c = byId.get(p.id)
      if (!c || !c.active || !c.vehicle.body.isValid() || !groundVehicle(c.vehicle)) {
        p.status = 'withdrawn'
        changed = true
      } else {
        racingCount++
        if (c.human) hasRacingHuman = true
      }
    }
    if (racingCount < 2 || !hasRacingHuman) { this.cancel('no-contest'); return }
    if (changed) { this.publish(); return }
    if (state.phase === 'countdown') {
      if (now >= this.endsAt) { this.previous.clear(); this.transition('running', Math.max(0, RUN - Math.max(0, now - this.endsAt))) }
      return
    }
    if (now >= this.endsAt) { this.transition('finished', RESULT, null, 'timeout'); return }
    const goal = state.destination
    const goalR2 = goal.radius * goal.radius
    const w = this.terrain.wrapSize
    let winner: number | null = null, earliest = Infinity
    let winnerParticipant: RaceUpdate['participants'][number] | null = null
    for (let i = 0; i < participants.length; i++) {
      const p = participants[i]
      if (p.status !== 'racing') continue
      const c = byId.get(p.id)!, raw = c.vehicle.body.translation()
      if (!Number.isFinite(raw.x + raw.y + raw.z)) continue
      const hx = w ? nearestImage(raw.x, goal.x, w) : raw.x, hy = raw.y, hz = w ? nearestImage(raw.z, goal.z, w) : raw.z
      const seq = c.vehicle.teleportSeq ?? 0
      const prev = this.previous.get(p.id)
      const ox0 = prev ? prev.x : hx, oy0 = prev ? prev.y : hy, oz0 = prev ? prev.z : hz
      const teleported = prev !== undefined && prev.teleportSeq !== seq
      if (prev) { prev.x = hx; prev.y = hy; prev.z = hz; prev.teleportSeq = seq }
      else this.previous.set(p.id, { x: hx, y: hy, z: hz, teleportSeq: seq })
      // A recovery or portal teleport cannot win. The next ordinary step may cross the finish.
      if (teleported) continue
      const dx = hx - ox0, dy = hy - oy0, dz = hz - oz0
      if (dx * dx + dy * dy + dz * dz > 225) continue
      const length2 = dx * dx + dz * dz
      const ox = ox0 - goal.x, oz = oz0 - goal.z
      // Count entry through the finish circle, not merely being parked inside after a reset.
      const outside = ox * ox + oz * oz - goalR2
      if (outside <= 0 || length2 < 1e-8) continue
      const dot = ox * dx + oz * dz, discriminant = dot * dot - length2 * outside
      if (discriminant < 0) continue
      const t = (-dot - Math.sqrt(discriminant)) / length2
      const y = oy0 + t * dy
      if (t >= 0 && t <= 1 && Math.abs(y - goal.y) < 6 && (t < earliest || t === earliest && p.id < (winner ?? Infinity))) {
        winner = p.id; earliest = t; winnerParticipant = p
      }
    }
    if (winner !== null) {
      winnerParticipant!.status = 'finished'
      this.transition('finished', RESULT, winner)
    }
  }
  private publish() {
    if (!this.state || !this.hooks) return
    this.state.revision++
    this.state.remainingMs = Math.max(0, Math.round((this.endsAt - this.hooks.now()) * 1000))
    this.acknowledged = false
    this.sentAt = this.hooks.now()
    this.hooks.publish({ ...this.state, destination: { ...this.state.destination }, participants: this.state.participants.map(p => ({ ...p })) })
  }
  private transition(phase: RaceUpdate['phase'], seconds: number, winnerId: number | null = null, reason?: string) {
    if (!this.state || !this.hooks) return
    this.state.phase = phase; this.state.winnerId = winnerId; this.state.reason = reason
    this.endsAt = this.hooks.now() + seconds
    if (phase === 'finished' || phase === 'cancelled') this.nextAt = this.hooks.now() + COOLDOWN
    this.publish()
  }
  private *start(): Generator<void, void, void> {
    const all = this.hooks!.candidates().filter(c => c.active && c.vehicle.body.isValid() && groundVehicle(c.vehicle)).sort((a, b) => a.id - b.id)
    const human = all.find(c => c.human)
    if (!human) return
    const w = this.terrain.wrapSize, raw = human.vehicle.body.translation()
    const fromX = w ? wrapCoord(raw.x, w) : raw.x
    const fromZ = w ? wrapCoord(raw.z, w) : raw.z
    const nearby: BotRaceCandidate[] = []
    for (let i = 0; i < all.length && nearby.length < 4; i++) {
      const c = all[i], p = c.vehicle.body.translation()
      const dx = (w ? nearestImage(p.x, fromX, w) : p.x) - fromX
      const dz = (w ? nearestImage(p.z, fromZ, w) : p.z) - fromZ
      if (dx * dx + dz * dz < 3600) nearby.push(c)
    }
    if (!nearby.includes(human) || nearby.length < 2) return
    const distanceTo = (p: { x: number; z: number }) => {
      const dx = (w ? nearestImage(p.x, fromX, w) : p.x) - fromX
      const dz = (w ? nearestImage(p.z, fromZ, w) : p.z) - fromZ
      return Math.sqrt(dx * dx + dz * dz)
    }
    // Avoid shorelines, hazards and underground caverns. A finish needs open dry ground around it;
    // cavern POIs sit below the exterior heightfield, where heightAt reads the mountain roof.
    const candidatesPlaces: { place: PointOfInterest; distance: number; score: number }[] = []
    for (const p of this.places()) {
      if (p.kind === 'shore' || p.kind === 'vent' || p.kind === 'cavern') continue
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue
      const distance = distanceTo(p)
      candidatesPlaces.push({ place: p, distance, score: Math.abs(distance - 150) })
    }
    candidatesPlaces.sort((a, b) => a.score - b.score)
    const limit = Math.min(8, candidatesPlaces.length)
    for (let pi = 0; pi < limit; pi++) {
      const { place, distance } = candidatesPlaces[pi]
      if (distance < 80 || distance > 250) continue
      const cx = w ? wrapCoord(place.x, w) : place.x
      const cz = w ? wrapCoord(place.z, w) : place.z
      const destY = this.terrain.heightAt(cx, cz)
      if (!Number.isFinite(destY) || destY < (this.terrain.liquidHeightAt?.(cx, cz) ?? -Infinity) + 0.5) continue
      let safe = true
      for (let i = 0; i < 8; i++) {
        const rx = place.x + FINISH_RING_X[i], rz = place.z + FINISH_RING_Z[i]
        const x = w ? wrapCoord(rx, w) : rx, z = w ? wrapCoord(rz, w) : rz
        if (!this.navigator.passable(x, z, GROUND_PROFILE) || this.terrain.heightAt(x, z) < (this.terrain.liquidHeightAt?.(x, z) ?? -Infinity) + 0.5) { safe = false; break }
      }
      if (!safe || !this.navigator.passable(cx, cz, GROUND_PROFILE)) continue
      const eligible: BotRaceCandidate[] = []
      const dest = { x: cx, z: cz }
      for (let ci = 0; ci < nearby.length; ci++) {
        const c = nearby[ci]
        if (!c.vehicle.body.isValid()) continue
        const p = c.vehicle.body.translation()
        const start = { x: w ? wrapCoord(p.x, w) : p.x, z: w ? wrapCoord(p.z, w) : p.z }
        const route = yield* planRoute(this.navigator, start, dest, GROUND_PROFILE)
        if (!route?.reached || !route.points.length) continue
        const pts = route.points
        let length = 0
        for (let k = 1; k < pts.length; k++) {
          const rdx = w ? wrapDelta(pts[k - 1].x, pts[k].x, w) : pts[k].x - pts[k - 1].x
          const rdz = w ? wrapDelta(pts[k - 1].z, pts[k].z, w) : pts[k].z - pts[k - 1].z
          length += Math.sqrt(rdx * rdx + rdz * rdz)
        }
        // The grid may route the long way round a seam. Do not announce a two-minute race
        // that requires circumnavigating the planet; use only routes the planner can deliver.
        const last = pts[pts.length - 1]
        const ex = w ? wrapDelta(cx, last.x, w) : last.x - cx
        const ez = w ? wrapDelta(cz, last.z, w) : last.z - cz
        if (length <= 500 && ex * ex + ez * ez < 144) eligible.push(c)
      }
      if (!eligible.includes(human) || eligible.length < 2) continue
      // Candidates can leave or switch vehicles while the search runs.
      const current = this.hooks!.candidates()
      if (!eligible.every(c => current.some(v => v.active && v.id === c.id && v.vehicle === c.vehicle && v.vehicle.body.isValid()))) return
      const now = this.hooks!.now()
      this.state = { id: `race-${human.id}-${Math.floor(now * 1000)}-${++this.serial}`, revision: 0, phase: 'countdown', remainingMs: COUNTDOWN * 1000, destination: { label: place.name ?? 'Landmark', x: cx, y: destY, z: cz, radius: 10 }, participants: eligible.map(c => ({ id: c.id, name: c.vehicle.name, status: 'racing' })), winnerId: null }
      this.endsAt = now + COUNTDOWN
      this.publish()
      return
    }
  }
}
