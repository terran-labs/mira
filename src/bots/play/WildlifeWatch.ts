/**
 * Playful, peaceful wildlife watching in Explore (#795), mirroring #750's whale-shark encounters.
 *
 * When a free ground or hover bot passes near native land/shore wildlife in Explore, it can
 * occasionally glide to a calm stop at a natural vantage point (~5.5 to 8.5 m, strictly outside
 * every animal's hard safety halo), face the wildlife quietly for several seconds (giving curious
 * fawns and small animals room to look or approach on their own terms), wiggle its front wheels
 * gently while braked, and share a budgeted warm chat remark.
 */
import { nearestImage } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { defaultWildlifeBuffer, forEachWildlifeNear, WILDLIFE_VERTICAL_BAND } from '../../world/wildlifeRegistry'
import { isSafeGround, steeringError, type BotBrain, type BotTerrain, type BrainDirective } from '../BotBrain'
import { canDrive, topThrottle } from '../params'
import { WildlifeAvoidBuffer, wildlifeBrakePad, wildlifeVehiclePad } from '../mind/wildlifeSteer'
import { hashString, seededRandom } from '../random'

export interface WildlifeWatchSighting {
  botId: number
  creatureId: string
  label: string
  position: { x: number; y: number; z: number }
}

export interface WildlifeWatchBot {
  id: number
  brain: BotBrain
  vehicle: Vehicle
}

export interface WildlifeWatchHooks {
  now(): number
  explore(): boolean
  bots(): readonly WildlifeWatchBot[]
  terrain: BotTerrain
  rescuing(botId: number): boolean
  say(sighting: WildlifeWatchSighting): boolean
}

const DETECT_RANGE = 22
const VANTAGE_MIN = 5.8
const VANTAGE_TARGET = 7.0
const VANTAGE_MAX = 8.5
const APPROACH_MAX_S = 7.0
const WATCH_MIN_S = 5.0
const WATCH_SPAN_S = 3.5
const ROOM_COOLDOWN_S = 30
const BOT_COOLDOWN_S = 60
const SPECIES_COOLDOWN_S = 90
const VANTAGE_ANGLES = [0, 0.45, -0.45, 0.9, -0.9, 1.35, -1.35] as const

interface ActiveWatch {
  botId: number
  brain: BotBrain
  vehicle: Vehicle
  creatureId: string
  label: string
  animalX: number
  animalY: number
  animalZ: number
  animalBuf: number
  vantageX: number
  vantageZ: number
  phase: 'approach' | 'watch'
  elapsed: number
  watchDuration: number
  announced: boolean
  steer: number
  directive: Extract<BrainDirective, { kind: 'control' }>
  readonly avoid: WildlifeAvoidBuffer
}

export class WildlifeWatchDirector {
  private readonly random: () => number
  private active: ActiveWatch | null = null
  private roomCooldownUntil = 0
  private readonly botCooldownUntil = new Map<number, number>()
  private readonly speciesCooldownUntil = new Map<string, number>()

  // Reusable scan scratch to keep discovery zero-allocation.
  private scanRefX = 0
  private scanRefY = 0
  private scanRefZ = 0
  private scanWrap: number | undefined
  private scanFound = false
  private scanBestDist = Infinity
  private scanX = 0
  private scanY = 0
  private scanZ = 0
  private scanBuf = 0
  private scanId = ''
  private scanLabel = ''
  private readonly scanAvoid = new WildlifeAvoidBuffer()

  private readonly visitScan = (
    x: number,
    y: number,
    z: number,
    radius: number,
    buffer?: number,
    id?: string,
    label?: string,
    admirable?: boolean,
  ): void => {
    if (admirable === false) return
    const dy = y - this.scanRefY
    if (dy < -WILDLIFE_VERTICAL_BAND || dy > WILDLIFE_VERTICAL_BAND) return
    const wx = this.scanWrap ? nearestImage(x, this.scanRefX, this.scanWrap) : x
    const wz = this.scanWrap ? nearestImage(z, this.scanRefZ, this.scanWrap) : z
    const dist = Math.hypot(wx - this.scanRefX, wz - this.scanRefZ)
    const buf = buffer != null && buffer > 0 ? buffer : defaultWildlifeBuffer(radius)
    const minDist = buf + 0.5
    if (dist < minDist || dist > DETECT_RANGE || dist >= this.scanBestDist) return
    this.scanBestDist = dist
    this.scanFound = true
    this.scanX = wx
    this.scanY = y
    this.scanZ = wz
    this.scanBuf = buf
    this.scanId = id ?? 'wildlife'
    this.scanLabel = label ?? 'the local wildlife'
  }

  constructor(private readonly hooks: WildlifeWatchHooks, seed = 'wildlife-watch') {
    this.random = seededRandom(hashString(`wildlife-watch:${seed}`))
  }

  /** Currently watching bot id, or null (for diagnostics and tests). */
  get watchingBotId(): number | null {
    return this.active?.botId ?? null
  }

  /** True when `botId` is currently in a peaceful wildlife watch. */
  hasBot(botId: number): boolean {
    return this.active?.botId === botId
  }

  update(): void {
    const now = this.hooks.now()
    if (!this.hooks.explore() || !canDrive.value || !(topThrottle.value > 0)) {
      this.release()
      return
    }

    if (this.active) {
      const a = this.active
      const stillPresent = this.hooks.bots().some(b => b.id === a.botId && b.brain === a.brain)
      if (!stillPresent || !a.vehicle.body.isValid() || this.hooks.rescuing(a.botId) || a.brain.raceGoal || a.brain.match) {
        this.release()
      }
      return
    }

    if (now < this.roomCooldownUntil) return

    const terrain = this.hooks.terrain
    const wrap = terrain.wrapSize
    const bots = this.hooks.bots()
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i]
      const { id, brain, vehicle } = bot
      if (vehicle.kind === 'jet' || !vehicle.body.isValid()) continue
      if (brain.remote || brain.directive || brain.raceGoal || brain.match || brain.creatureGoal || brain.holdRecovery) continue
      if (this.hooks.rescuing(id)) continue
      if (brain.trouble.stuck >= 2 || brain.trouble.flipped > 0) continue
      if (now < (this.botCooldownUntil.get(id) ?? 0)) continue

      const here = vehicle.state.translation()
      this.scanRefX = here.x
      this.scanRefY = here.y
      this.scanRefZ = here.z
      this.scanWrap = wrap
      this.scanFound = false
      this.scanBestDist = Infinity
      forEachWildlifeNear(here.x, here.z, DETECT_RANGE, this.visitScan, wrap)
      if (!this.scanFound) continue
      if (now < (this.speciesCooldownUntil.get(this.scanLabel) ?? 0)) continue

      // Pick a calm vantage 5.8 to 8.5 m from the animal, strictly outside every animal's hard safety halo.
      const standDist = Math.max(VANTAGE_MIN, Math.min(VANTAGE_MAX, Math.max(VANTAGE_TARGET, this.scanBuf + 1.4)))
      const vx = here.x - this.scanX
      const vz = here.z - this.scanZ
      const vl = Math.hypot(vx, vz) || 1
      const ux = vx / vl
      const uz = vz / vl
      const pad = wildlifeVehiclePad(vehicle.kind)
      this.scanAvoid.collect(this.scanX, this.scanY, this.scanZ, standDist + 10, pad, wrap)

      let vantageX = NaN
      let vantageZ = NaN
      for (let ai = 0; ai < VANTAGE_ANGLES.length; ai++) {
        const ang = VANTAGE_ANGLES[ai]
        const cs = Math.cos(ang)
        const sn = Math.sin(ang)
        const rx = ux * cs - uz * sn
        const rz = ux * sn + uz * cs
        const cx = this.scanX + rx * standDist
        const cz = this.scanZ + rz * standDist
        if (!isSafeGround(terrain, cx, cz)) continue
        // Ensure the vantage stays strictly outside every nearby animal's hard safety halo.
        if (this.scanAvoid.pointInsideProtected(cx - this.scanX, cz - this.scanZ, 0.85)) continue
        vantageX = cx
        vantageZ = cz
        break
      }
      if (!Number.isFinite(vantageX)) continue

      const watch: ActiveWatch = {
        botId: id,
        brain,
        vehicle,
        creatureId: this.scanId,
        label: this.scanLabel,
        animalX: this.scanX,
        animalY: this.scanY,
        animalZ: this.scanZ,
        animalBuf: this.scanBuf,
        vantageX,
        vantageZ,
        phase: 'approach',
        elapsed: 0,
        watchDuration: WATCH_MIN_S + this.random() * WATCH_SPAN_S,
        announced: false,
        steer: 0,
        directive: null as unknown as Extract<BrainDirective, { kind: 'control' }>,
        avoid: new WildlifeAvoidBuffer(),
      }
      const directive: Extract<BrainDirective, { kind: 'control' }> = {
        kind: 'control',
        purpose: 'wildlife',
        step: (dt, input) => this.stepWatch(watch, dt, input),
      }
      watch.directive = directive
      this.active = watch
      this.roomCooldownUntil = now + ROOM_COOLDOWN_S
      this.botCooldownUntil.set(id, now + BOT_COOLDOWN_S)
      this.speciesCooldownUntil.set(watch.label, now + SPECIES_COOLDOWN_S)
      brain.directive = directive
      return
    }
  }

  private stepWatch(watch: ActiveWatch, dt: number, input: InputState): boolean {
    if (this.active !== watch || !this.hooks.explore() || !canDrive.value || !(topThrottle.value > 0)) {
      if (this.active === watch) this.active = null
      return false
    }
    const v = watch.vehicle
    if (!v.body.isValid()) {
      this.active = null
      return false
    }
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    watch.elapsed += dt
    const here = v.state.translation()
    const vel = v.state.linvel()
    const speed = Math.hypot(vel.x, vel.z)
    const r = v.state.rotation()
    const fwdX = -2 * (r.x * r.z + r.w * r.y)
    const fwdZ = -(1 - 2 * (r.x * r.x + r.y * r.y))
    const fLen = Math.hypot(fwdX, fwdZ) || 1
    const fx = fwdX / fLen
    const fz = fwdZ / fLen

    const terrain = this.hooks.terrain
    const wrap = terrain.wrapSize
    const pad = wildlifeVehiclePad(v.kind)
    const brakePad = wildlifeBrakePad(v.kind)
    watch.avoid.collect(here.x, here.y, here.z, 20, pad, wrap)
    const guard = watch.avoid.evaluateGuard(fx, fz, vel.x, vel.z, brakePad)

    // Never encroach inside the hard safety halo: hold brakes if ever pushed inside.
    if (guard.intruding && speed > 0.3) {
      input.y = 0
      input.brakes = true
      input.x = 0
      return true
    }

    const ax = wrap ? nearestImage(watch.animalX, here.x, wrap) : watch.animalX
    const az = wrap ? nearestImage(watch.animalZ, here.z, wrap) : watch.animalZ
    const distToAnimal = Math.hypot(ax - here.x, az - here.z)

    if (watch.phase === 'approach') {
      const vx = wrap ? nearestImage(watch.vantageX, here.x, wrap) : watch.vantageX
      const vz = wrap ? nearestImage(watch.vantageZ, here.z, wrap) : watch.vantageZ
      const dx = vx - here.x
      const dz = vz - here.z
      const distToVantage = Math.hypot(dx, dz)

      // Settle into peaceful watch once at the vantage OR already at natural viewing distance (5.8..8.5 m) and calm.
      if (
        distToVantage < 1.5
        || (distToAnimal <= VANTAGE_MAX && distToAnimal >= watch.animalBuf + 0.8 && speed < 1.2)
        || guard.yielding
        || watch.elapsed >= APPROACH_MAX_S
      ) {
        watch.phase = 'watch'
        watch.elapsed = 0
      } else {
        const err = steeringError({ x: fx, z: fz }, { x: dx, z: dz })
        const desiredSteer = Math.max(-1, Math.min(1, err * 1.4))
        const maxRate = 3.0 * dt
        watch.steer += Math.max(-maxRate, Math.min(maxRate, desiredSteer - watch.steer))
        input.x = watch.steer
        const desiredSpeed = Math.min(3.2, distToVantage * 0.6, guard.speedLimit)
        if (speed > desiredSpeed + 0.3 || desiredSpeed < 0.25) {
          input.y = 0
          input.brakes = true
        } else {
          input.brakes = false
          input.y = Math.min(0.4, Math.max(0.14, (desiredSpeed - speed) * 0.25)) * topThrottle.value
        }
        return true
      }
    }

    // Phase: peaceful watch. Stay calmly braked at a natural viewing distance with a gentle playful wheel wiggle.
    input.y = 0
    input.brakes = true
    input.fire = false
    input.zorb = false
    input.x = speed < 0.4 ? Math.sin(watch.elapsed * 3.8) * 0.45 : 0

    if (!watch.announced && speed < 0.8 && watch.elapsed >= 0.4 && distToAnimal <= VANTAGE_MAX + 3) {
      watch.announced = true
      this.hooks.say({
        botId: watch.botId,
        creatureId: watch.creatureId,
        label: watch.label,
        position: { x: watch.animalX, y: watch.animalY, z: watch.animalZ },
      })
    }

    if (watch.elapsed >= watch.watchDuration) {
      this.active = null
      return false
    }
    return true
  }

  release(): void {
    const a = this.active
    if (!a) return
    this.active = null
    if (a.brain.directive === a.directive) {
      a.brain.directive = null
    }
  }

  clear(): void {
    this.release()
    this.roomCooldownUntil = 0
    this.botCooldownUntil.clear()
    this.speciesCooldownUntil.clear()
  }

  dispose(): void {
    this.clear()
  }
}
