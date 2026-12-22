/**
 * Chasers (Pesters in the code): slow glowing clouds of light that chase another player and tag them if they
 * catch up. They fade after `pester.life` seconds. How they look is in cloud.ts.
 *
 * Networking rides on the tag beam's messages: a Pester is a shot of kind 'pester' naming its
 * target (`shot.to`). Every client flies every Pester toward its own view of the target, so
 * screens differ a little, which is fine for something this slow and wobbly. Only the target's
 * own client, where the target's position is exact, decides it was caught, and reports it as
 * a hit; the room checks the shot was real, as for beams. The bump a caught vehicle gets is
 * capped by that player's own client, never by the sender.
 *
 * Positions are re-imaged near the local player every step, so Pesters survive the seam of
 * the wrapping world.
 */
import { EDGE_MAX_PX, EDGE_MIN_PX, metresPerPixel, ringEdges, type RingEdges } from '../pulse'
import { vehicleNightAmount } from '../../vehicles/skins/nightReadability'
import { pesterSize } from './params'
import * as THREE from 'three/webgpu'
import type { ShotInfo } from '../../../shared/protocol'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { aimFrom } from '../aim'
import { warmGear } from '../warm'
import { PesterCloud } from './cloud'
import { pesterAllowed, pesterLife, pesterMax, pesterRadius, pesterRange, pesterSpeed, pesterTurn } from './params'
import { steer, type V3 } from './steer'
import { HeldFire } from '../heldFire'

export interface PesterHooks {
  self(): number
  bodyOf(id: number): RAPIER.RigidBody | undefined
  vehicleIds(): number[]
  /** True if this client judges catches on the vehicle (its own, and bots it simulates). */
  judges(id: number): boolean
  heightAt(x: number, z: number): number
  wrapSize(): number
  inHand(): boolean
  /** Launch a Pester at `target` (null: none in range) from the local vehicle. */
  launch(target: number | null): void
  /** Whether a launch now would go (cooldown and the cap on Chasers in flight), so a held button looks for a target only then. */
  canLaunch?(): boolean
  /** A Pester caught a vehicle this client judges. */
  onCatch(shooter: number, shot: number, victim: number, at: THREE.Vector3, dir: THREE.Vector3): void
  /** A Pester caught something at `at`; once per Pester on every client. For the impact push. */
  onBurst?(at: THREE.Vector3): void
}

interface Orb {
  shooter: number
  id: number
  to: number | null
  pos: THREE.Vector3
  prev: THREE.Vector3
  vel: V3
  age: number
  life: number
  /** Seconds since popping, or -1 while alive. */
  popped: number
  /** Its place in the cloud's buffers, or -1 if every place was taken. */
  slot: number
}

/** Pesters keep this far above the ground. */
const HOVER = 1.4
/** The cone, degrees, in which an aimed-at vehicle is preferred over the nearest one. */
const PICK_CONE = 30
const PICK_CONE_COS = Math.cos((PICK_CONE * Math.PI) / 180)
/** Chasers given a dark outline at once (the first this many slots of the cloud). */
const OUTLINES = 16
const POP_TIME = 0.3
const INV_POP_TIME = 1 / POP_TIME
const MAX_CATCH_UP = 2
/** Lift and lean of a launch: up and ahead from the roof. */
const LAUNCH_UP = 0.5

/** Distance to its target, metres, at which a Pester is at its loosest and dimmest. */
const FAR = 60

export class Pesters implements System {
  private readonly orbs: Orb[] = []
  private readonly cloud = new PesterCloud()
  private readonly unwarm: () => void
  private fireWas = false
  /** The player's press, held: a Chaser goes each time one may (heldFire.ts). */
  private readonly trigger = new HeldFire()
  stats = { launched: 0, caught: 0, popped: 0 }

  constructor(private readonly game: Game, private readonly hooks: PesterHooks) {
    game.scene.add(this.cloud.haze, this.cloud.light)
    this.unwarm = warmGear(game, [], () => this.cloud.warm(), () => [this.cloud.haze, this.cloud.light])
    this.edges = ringEdges(game)
    this.edgeFirst = this.edges.look.take(OUTLINES)
  }
  /**
   * By day, a thin dark outline round each Chaser's core (pulse.ts RingEdges), facing the camera:
   * over a bright sky its additive glow alone washed out to a pale smudge. Kept 1.5 to 3 pixels
   * wide on screen, as the rings' edges are; nothing at night.
   */
  private readonly edges: { look: RingEdges; release(): void }
  private readonly edgeFirst: number
  private readonly edgeMatrix = new THREE.Matrix4()
  private readonly edgeAt = new THREE.Vector3()
  private readonly edgeScale = new THREE.Vector3()
  private readonly offsetScratch = new THREE.Vector3()

  /** Pesters the local player has out. */
  get mine(): number {
    const me = this.hooks.self(), orbs = this.orbs
    let n = 0
    for (let i = 0; i < orbs.length; i++) if (orbs[i].shooter === me && orbs[i].popped < 0) n++
    return n
  }

  /** Whether any Pester is out. Lets per-tick callers skip building `list()` in the usual case of none. */
  hasLive(): boolean {
    const orbs = this.orbs
    for (let i = 0; i < orbs.length; i++) if (orbs[i].popped < 0) return true
    return false
  }

  /** Every live Pester, for checks: shooter, target and position. */
  list(): { id: number; shooter: number; to: number | null; pos: [number, number, number]; velocity: [number, number, number] }[] {
    return this.orbs.filter((o) => o.popped < 0).map((o) => ({ id: o.id, shooter: o.shooter, to: o.to, pos: [o.pos.x, o.pos.y, o.pos.z], velocity: [o.vel[0], o.vel[1], o.vel[2]] }))
  }

  /** Metres to the closest Pester hunting the local player, or null. For the sound lane. */
  nearest(): number | null {
    const orbs = this.orbs
    if (orbs.length === 0) return null
    const me = this.hooks.self()
    let at: { x: number; y: number; z: number } | undefined
    let size = 0
    let bestSq = Infinity
    for (let i = 0; i < orbs.length; i++) {
      const o = orbs[i]
      if (o.to !== me || o.popped >= 0) continue
      if (!at) {
        at = this.hooks.bodyOf(me)?.translation()
        if (!at) return null
        size = this.hooks.wrapSize()
      }
      const dx = size > 0 ? wrapDelta(o.pos.x, at.x, size) : at.x - o.pos.x
      const dy = at.y - o.pos.y
      const dz = size > 0 ? wrapDelta(o.pos.z, at.z, size) : at.z - o.pos.z
      const dSq = dx * dx + dy * dy + dz * dz
      if (dSq < bestSq) bestSq = dSq
    }
    return bestSq < Infinity ? Math.sqrt(bestSq) : null
  }

  /**
   * The best target from the local vehicle: a vehicle inside the aim cone, else the nearest,
   * within range. Null if nobody is in range.
   */
  pick(): number | null {
    const self = this.hooks.self()
    const body = this.hooks.bodyOf(self)
    if (!body) return null
    const range = pesterRange.value, rangeSq = range * range, invRange = 1 / range
    const aim = aimFrom(this.game, body, range)
    const o = body.translation()
    let aimed: number | null = null, aimedScore = Infinity, nearest: number | null = null, nearestD = Infinity
    for (const id of this.hooks.vehicleIds()) {
      if (id === self) continue
      const b = this.hooks.bodyOf(id)
      if (!b) continue
      const to = this.offset(o, b.translation())
      const dSq = to.lengthSq()
      if (dSq > rangeSq || dSq < 0.25) continue
      const d = Math.sqrt(dSq)
      if (d < nearestD) { nearestD = d; nearest = id }
      const c = to.dot(aim.d) / d
      if (c >= PICK_CONE_COS) {
        const score = (1 - c) * 50 + d * invRange
        if (score < aimedScore) { aimedScore = score; aimed = id }
      }
    }
    return aimed ?? nearest
  }

  /** Muzzle direction for a launch: forward and up from the vehicle. */
  launchDirection(body: RAPIER.RigidBody): [number, number, number] {
    const aim = aimFrom(this.game, body, pesterRange.value)
    const dx = aim.d.x, dy = aim.d.y + LAUNCH_UP, dz = aim.d.z
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (len > 1e-6 && Number.isFinite(len)) { const inv = 1 / len; return [dx * inv, dy * inv, dz * inv] }
    return [0, 1, 0]
  }

  /** Start a Pester. `age` is how long ago it was launched; that much is replayed. */
  spawn(shooter: number, shot: ShotInfo, age = 0): void {
    if (!shot.o.every(Number.isFinite) || !shot.d.every(Number.isFinite)) return
    // A shooter's own oldest Pester gives way if a relayed one would go past the cap here.
    let owned = 0
    let oldest: Orb | null = null
    for (let i = 0; i < this.orbs.length; i++) {
      const o = this.orbs[i]
      if (o.shooter === shooter && o.popped < 0) {
        if (!oldest) oldest = o
        owned++
      }
    }
    if (oldest && owned >= pesterMax.value) this.pop(oldest)
    if (this.orbs.length >= 64) {
      const evicted = this.orbs.shift()!
      this.cloud.free(evicted.slot)
    }
    const speed = pesterSpeed.value
    let sdx = shot.d[0], sdy = shot.d[1], sdz = shot.d[2]
    let dLen = Math.sqrt(sdx * sdx + sdy * sdy + sdz * sdz)
    if (!(dLen > 1e-6)) { sdx = 0; sdy = 0; sdz = -1; dLen = 1 }
    const dScale = speed / dLen
    const o: Orb = {
      shooter, id: shot.id, to: typeof shot.to === 'number' ? shot.to : null,
      pos: new THREE.Vector3(shot.o[0], shot.o[1], shot.o[2]), prev: new THREE.Vector3(shot.o[0], shot.o[1], shot.o[2]),
      vel: [sdx * dScale, sdy * dScale, sdz * dScale], age: 0, life: pesterLife.value, popped: -1,
      slot: this.cloud.take(),
    }
    this.orbs.push(o)
    const safeAge = Number.isFinite(age) ? age : 0
    let catchUp = Math.min(MAX_CATCH_UP, Math.max(0, safeAge))
    while (catchUp >= FIXED_DT && o.popped < 0) { this.step(o, FIXED_DT); catchUp -= FIXED_DT }
    o.prev.copy(o.pos)
    if (shooter === this.hooks.self()) this.stats.launched++
  }

  /** The room confirmed a catch: pop that Pester everywhere. */
  confirmHit(shooter: number, shot: number): void {
    const o = this.orbs.find((p) => p.shooter === shooter && p.id === shot && p.popped < 0)
    if (o) { this.hooks.onBurst?.(o.pos); this.pop(o) }
  }

  /** A player left: pop their Pesters. */
  forget(id: number): void {
    for (const o of this.orbs) if (o.shooter === id && o.popped < 0) this.pop(o)
  }

  /** Pesters here, in flight or popping, for automated checks. */
  get count(): number {
    return this.orbs.length
  }

  /** Remove every Pester in flight, popping or not, at once: for a world change or leaving it. */
  reset(): void {
    for (const o of this.orbs) this.cloud.free(o.slot)
    this.orbs.length = 0
    this.fireWas = false
    this.trigger.clear()
    this.wasDrawing = false
    if (this.hadOutlines) {
      for (let i = 0; i < OUTLINES; i++) this.edges.look.set(this.edgeFirst + i, null, 0)
      this.hadOutlines = false
      this.edges.look.commit()
    }
    this.cloud.update(this.game.time)
  }

  fixedUpdate(dt: number): void {
    if (!pesterAllowed.value) {
      for (const o of this.orbs) if (o.popped < 0) this.pop(o)
      this.fireWas = false
    } else {
      // Held, it sends one each time the cooldown and the cap on Chasers in flight allow, as
      // if pressed then (the launch refuses the rest); a press alone sends one, as always.
      this.trigger.step(this.game.input.state.fire, this.hooks.inHand())
      if (this.trigger.held && (this.hooks.canLaunch?.() ?? true)) this.hooks.launch(this.pick())
    }
    if (this.orbs.length === 0) return
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    if (safeDt === 0) return
    const size = this.hooks.wrapSize()
    const me = this.hooks.bodyOf(this.hooks.self())?.translation()
    const speed = pesterSpeed.value, turn = pesterTurn.value
    const r = pesterRadius.value, radiusSq = r * r
    for (let i = 0; i < this.orbs.length; i++) {
      const o = this.orbs[i]
      o.prev.copy(o.pos)
      if (o.popped < 0) this.step(o, safeDt, size, me, speed, turn, radiusSq)
    }
  }

  private wasDrawing = true
  private hadOutlines = true

  update(dt: number, alpha: number): void {
    if (this.orbs.length === 0) {
      if (this.wasDrawing) {
        this.wasDrawing = false
        if (this.hadOutlines) {
          for (let i = 0; i < OUTLINES; i++) this.edges.look.set(this.edgeFirst + i, null, 0)
          this.hadOutlines = false
          this.edges.look.commit()
        }
        this.cloud.update(this.game.time)
      } else if (this.cloud.drawing) {
        // A warm-up (../warm.ts) with no Pester out: its empty instance draws its frames and
        // then stops, instead of drawing both halves of the cloud for the rest of the session.
        this.cloud.update(this.game.time)
      }
      return
    }
    this.wasDrawing = true
    const size = this.hooks.wrapSize(), day = 1 - vehicleNightAmount(this.game.scene)
    const showOutlines = day > 0.001
    // Slots whose Chaser ended last frame are cleared here; live ones are written below.
    const needEdgeCommit = showOutlines || this.hadOutlines
    if (needEdgeCommit) {
      for (let i = 0; i < OUTLINES; i++) this.edges.look.set(this.edgeFirst + i, null, 0)
    }
    this.hadOutlines = showOutlines
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
    const baseRadius = showOutlines ? pesterSize.value * (2.6 * 0.5 * 0.78) : 0
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const o = this.orbs[i]
      const x = o.prev.x + (o.pos.x - o.prev.x) * safeAlpha, y = o.prev.y + (o.pos.y - o.prev.y) * safeAlpha, z = o.prev.z + (o.pos.z - o.prev.z) * safeAlpha
      if (o.popped >= 0) {
        // Ended: the swarm scatters outward and fades where it was.
        o.popped += safeDt
        const k = o.popped * INV_POP_TIME
        if (k >= 1) {
          this.cloud.free(o.slot)
          this.orbs.splice(i, 1)
          continue
        }
        this.cloud.set(o.slot, x, y, z, 0, 0, 0, 1, k)
        if (showOutlines) this.outline(o.slot, x, y, z, k, day, baseRadius)
        continue
      }
      // Brighter and tighter the closer it is to catching its target.
      let energy = 0.3
      const t = o.to !== null ? this.hooks.bodyOf(o.to)?.translation() : undefined
      if (t) {
        const dx = size > 0 ? wrapDelta(x, t.x, size) : t.x - x
        const dy = t.y - y
        const dz = size > 0 ? wrapDelta(z, t.z, size) : t.z - z
        energy = Math.max(0.3, 1 - Math.sqrt(dx * dx + dy * dy + dz * dz) * (1 / FAR))
      }
      this.cloud.set(o.slot, x, y, z, o.vel[0], o.vel[1], o.vel[2], energy, 0)
      if (showOutlines) this.outline(o.slot, x, y, z, 0, day, baseRadius)
    }
    this.cloud.update(this.game.time)
    if (needEdgeCommit) this.edges.look.commit()
  }

  /** Chaser `slot`'s outline this frame, at its centre, as it scatters (`k`) and by daylight. */
  private outline(slot: number, x: number, y: number, z: number, k: number, day: number, baseRadius: number): void {
    if (slot < 0 || slot >= OUTLINES) return
    const cam = this.game.camera
    // Just outside the core's visible glow: about three quarters of its sprite's half width.
    const radius = baseRadius * (1 + k * 1.5)
    const at = this.edgeAt.set(x, y, z), mPerPx = metresPerPixel(this.game, at)
    const half = mPerPx > 0 ? Math.min(EDGE_MAX_PX, Math.max(EDGE_MIN_PX, 0.035 * radius / mPerPx)) * mPerPx / radius : 0.035
    this.edgeMatrix.compose(at, cam.quaternion, this.edgeScale.setScalar(radius))
    this.edges.look.set(this.edgeFirst + slot, this.edgeMatrix, (1 - k) * day, 0.94 + half, half)
  }

  dispose(): void {
    for (const o of this.orbs) this.cloud.free(o.slot)
    this.orbs.length = 0
    if (this.hadOutlines) {
      for (let i = 0; i < OUTLINES; i++) this.edges.look.set(this.edgeFirst + i, null, 0)
      this.hadOutlines = false
      this.edges.look.commit()
    }
    this.edges.release()
    this.unwarm()
    this.cloud.dispose()
  }

  // ---------------------------------------------------------------------------------------

  private readonly steerScratch: V3 = [0, 0, 0]

  private step(
    o: Orb, dt: number,
    size = this.hooks.wrapSize(),
    me = this.hooks.bodyOf(this.hooks.self())?.translation(),
    speed = pesterSpeed.value,
    turn = pesterTurn.value,
    radiusSq = pesterRadius.value * pesterRadius.value,
  ): void {
    o.age += dt
    if (o.age > o.life) { this.pop(o); return }
    if (size > 0 && me) {
      const x = nearestImage(o.pos.x, me.x, size), z = nearestImage(o.pos.z, me.z, size)
      o.prev.x += x - o.pos.x; o.prev.z += z - o.pos.z
      o.pos.x = x; o.pos.z = z
    }
    const target = o.to !== null ? this.hooks.bodyOf(o.to) : undefined
    let tx = 0, ty = 0, tz = 0
    if (target) {
      const t = target.translation()
      tx = t.x; ty = t.y; tz = t.z
      const dx = size > 0 ? wrapDelta(o.pos.x, tx, size) : tx - o.pos.x
      const dz = size > 0 ? wrapDelta(o.pos.z, tz, size) : tz - o.pos.z
      // Aim a little above the centre, at the cabin, and arrive by the side if it can.
      const to = this.steerScratch
      to[0] = dx; to[1] = ty - o.pos.y + 0.4; to[2] = dz
      steer(o.vel, to, speed, turn, dt)
    }
    o.pos.x += o.vel[0] * dt
    o.pos.y += o.vel[1] * dt
    o.pos.z += o.vel[2] * dt
    const floor = this.hooks.heightAt(o.pos.x, o.pos.z) + HOVER
    if (o.pos.y < floor) {
      if (o.pos.y >= floor - 3) {
        o.pos.y = floor
        if (o.vel[1] < 0) o.vel[1] = 0
      } else if (typeof this.game.world?.castRay === 'function') {
        // Beneath the exterior heightfield (chasing into a #705 cavern or under a stacked
        // crossing): skim the real 3D cavern floor instead of catapulting onto the mountain roof.
        const ray = this.floorRay ?? (this.floorRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }))
        ray.origin.x = o.pos.x; ray.origin.y = o.pos.y + 0.5; ray.origin.z = o.pos.z
        const hit = this.game.world.castRay(
          ray, HOVER + 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          groups(GROUP_ALL, GROUP_TERRAIN),
        )
        if (hit) {
          const cavernFloor = o.pos.y + 0.5 - hit.timeOfImpact + HOVER
          if (o.pos.y < cavernFloor) { o.pos.y = cavernFloor; if (o.vel[1] < 0) o.vel[1] = 0 }
        }
      }
    }
    if (target && o.to !== null && this.hooks.judges(o.to)) {
      const dx = size > 0 ? wrapDelta(o.pos.x, tx, size) : tx - o.pos.x
      const dy = ty - o.pos.y
      const dz = size > 0 ? wrapDelta(o.pos.z, tz, size) : tz - o.pos.z
      if (dx * dx + dy * dy + dz * dz <= radiusSq) {
        const dir = new THREE.Vector3(...o.vel).normalize()
        this.stats.caught++
        this.hooks.onCatch(o.shooter, o.id, o.to, o.pos.clone(), dir)
        this.hooks.onBurst?.(o.pos)
        this.pop(o)
      }
    }
  }

  /** From `from` to `p`, the short way round the wrap. */
  private offset(from: { x: number; y: number; z: number }, p: { x: number; y: number; z: number }): THREE.Vector3 {
    const size = this.hooks.wrapSize()
    return size > 0
      ? this.offsetScratch.set(wrapDelta(from.x, p.x, size), p.y - from.y, wrapDelta(from.z, p.z, size))
      : this.offsetScratch.set(p.x - from.x, p.y - from.y, p.z - from.z)
  }

  /**
   * A Chaser's look with no target and no network behind it, flying `seconds` from `o` along `d`
   * and then ending, for the in-game performance check.
   */
  showLook(o: THREE.Vector3, d: THREE.Vector3, seconds: number): void {
    this.spawn(-1, { id: ++this.lookShot, o: [o.x, o.y, o.z], d: [d.x, d.y, d.z], boost: 0, t: 0, k: 'pester' })
    const orb = this.orbs[this.orbs.length - 1]
    if (orb) orb.life = seconds
  }
  private lookShot = 1e6
  private floorRay: RAPIER.Ray | null = null

  private pop(o: Orb): void {
    if (o.popped >= 0) return
    o.popped = 0
    this.stats.popped++
  }
}
