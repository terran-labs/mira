/**
 * Laser tag projectiles, after Rocket.js.
 *
 * Every client simulates every shot from the same origin, direction and server timestamp,
 * so they fly the same path everywhere. A client that learns of a shot late replays the time
 * it missed (the original's lag compensation, Rocket.js 57).
 *
 * Hits on vehicles are decided only by the victim's own client, where that vehicle's
 * position is exact (Rocket.js 82-85). Everywhere else lasers pass through remote vehicles
 * until the server announces the hit.
 *
 * The beam grows from the fired muzzle along the simulated flight path.
 */
import { softenParticle } from '../fx/softDepth'
import * as THREE from 'three/webgpu'
import { curveAttachment } from '../world/curve'
import { normalView, positionViewDirection, uniform } from 'three/tsl'
import type { ShotInfo } from '../../shared/protocol'
import { wrapDelta } from '../../shared/wrap'
import type { Game, System } from '../core/Game'
import { retire } from '../core/retire'
import { FIXED_DT, GROUP_ALL, GROUP_LIQUID, GROUP_PROJECTILE, GROUP_TERRAIN, RAPIER, groups } from '../core/physics'
import { createGearEffects } from '../vehicles/effects'
import { hotExposureDim } from '../vehicles/skins/hotExposure'
import { muzzleWorld } from './cockpit'
import { laserGravity, laserLifetime, laserRicochet, laserSpeed, laserWaterRange, laserWaterSpeed } from './params'
import { bigRedRadius, bigRedSpeed, bigRedWaterSpeed } from './bigRedParams'
import { RED_PUFF, waterCometLength, waterImpactMoteLife, waterImpactSize, waterMuzzle, waterPuffGlow, waterPuffSize, waterSurfaceRing } from './waterShotLook'
import { WaterComet, type WaterCometMesh } from './waterComet'
import { warmGear } from './warm'
import { ImpactPulses } from './pulse'
import { plasmaFx, type PlasmaFx } from './plasma/PlasmaFx'
import { NO_FLOOR } from './plasma/PlasmaVolumes'
import { plasmaMuzzle, plasmaMuzzleRide, plasmaWidth } from './plasma/params'
import { ImpactFx, viewHeight, type ImpactTerrain } from './impact/ImpactFx'
import { CLIMB_SECONDS, Fireworks } from './fireworks/Fireworks'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'
import type { LiquidBody } from '../world/water/liquidWaves'
import { isWhaleSharkCollider } from '../world/water/whaleSharks/bodies'
import { thunderFlareHeight, thunderFuseAir, thunderFuseAirHeight, thunderFuseArm, thunderFuseGround, thunderSkipAngle, thunderSkipBounce, thunderSkipGravity, thunderSkipKeep, thunderSkipPush, thunderSkips, thunderLife as thunderLifeParam } from './thunderParams'
import { QUENCH_LENGTH, burstKept, thunderLife, fireworkSeed, fuseArmed, fuseRadius, fuseSenses, nearestOnSegment, skipOff, submergedAt, surfacedAt, type ThunderCause, type V3 } from './thunderRules'
import { thunderBlastRadius } from './blastParams'
import { DISTURBANCE_LASER, emitDisturbance } from '../world/disturbance'

export interface LaserHooks {
  /** Body of a player's (or bot's) vehicle, local or remote, if it exists here. */
  bodyOf(playerId: number): RAPIER.RigidBody | undefined
  /**
   * If this client judges hits on the vehicle with this body handle (its own player, and the
   * bots when it is host), that vehicle's id; otherwise null.
   */
  judgedId(handle: number): number | null
  /** True if the body belongs to some vehicle simulated elsewhere. */
  isVehicleBody(handle: number): boolean
  /** True if the body belongs to an active springy plant (allows laser hits on yielding young caps). */
  isFloraBody?(handle: number): boolean
  /** A shot struck a non-fixed physics body (e.g. a springy flora hinge). */
  onWorldHit?(bodyHandle: number, at: THREE.Vector3, dir: THREE.Vector3, red: boolean): void
  /**
   * A shot hit a vehicle this client judges. `dir` is the shot's unit direction; `red` for Big Red.
   * `soft` for a shot under water (#733): it tags, and shoves nothing at all.
   */
  onHit(shooter: number, shot: number, victim: number, at: THREE.Vector3, dir: THREE.Vector3, red: boolean, soft?: boolean): void
  /** Optional velocity-scaled personal shield interception (Rey #459): returns deflected velocity if blocked. */
  interceptShot?(victim: number, at: THREE.Vector3, vel: THREE.Vector3, red: boolean): { deflected: boolean; newVel: [number, number, number]; normal: [number, number, number] } | null
  /**
   * A shot ended at `at`, on anything; once per shot on every client. For the impact push;
   * `share` of the full push (a Plasma Thunder skip pushes less than its detonation).
   */
  onImpact?(at: THREE.Vector3, red: boolean, share?: number): void
  /** Vehicles this client judges (its own; the bots when it is host), for Plasma Thunder's fuse. */
  judged?(): Iterable<{ id: number; x: number; y: number; z: number; clearance: number }>
  /** True if this client speaks for shots from `shooter` (its own; a bot's when it is host). */
  ownsShot?(shooter: number): boolean
  /** Plasma Thunder went off here, as this client judged it: tell the room. */
  onDetonate?(shooter: number, shot: number, cause: ThunderCause, at: THREE.Vector3, victim?: number): void
  /** The shooter's two vehicle colours, for its fireworks. */
  colorsOf?(id: number): readonly [THREE.Color, THREE.Color] | undefined
  /** A Plasma Thunder bolt quenched by water or lava at `at`: where it went under, or at the nose when fired submerged (thunderRules.ts). */
  onQuench?(shooter: number, at: THREE.Vector3, atNose: boolean): void
  /** A Plasma Thunder burst, seen at `at` after `delay` s (a flare climbs first): for the map and the sound. */
  onBurst?(shooter: number, at: THREE.Vector3, cause: ThunderCause, delay: number): void
  /**
   * Writes the centre of a player's (or bot's) vehicle as it is drawn this frame, at blend
   * `alpha` between the last two physics steps, and returns true; false if it is not here.
   * Used to place the firing glow on the vehicle.
   */
  centreOf?(playerId: number, alpha: number, out: THREE.Vector3): boolean
  /** Writes the vehicle's middle and turn as drawn this frame; false if it is not here. For the bloom at its hull. */
  poseOf?(playerId: number, alpha: number, at: THREE.Vector3, turn: THREE.Quaternion): boolean
  /** Whether the camera is in that vehicle's own seat (Ride, or its scope). Not a distance: at speed the eye is metres behind the shot. */
  seatedIn?(playerId: number): boolean
  /** Writes the foremost point of a vehicle's drawn body, in the world; false if it is not here. */
  noseOf?(playerId: number, out: THREE.Vector3): boolean
  /** The world's terrain, for impacts that look like what they struck (impact/ImpactFx.ts). */
  terrain?(): (ImpactTerrain & { liquidBodyAt?(x: number, z: number): LiquidBody | null }) | undefined
}

interface Projectile {
  shooter: number
  id: number
  pos: THREE.Vector3
  prev: THREE.Vector3
  vel: THREE.Vector3
  age: number
  life: number
  /** Where the drawn plasma starts and ends this frame; `drawn` false while there is none. */
  tail: THREE.Vector3
  head: THREE.Vector3
  drawn: boolean
  /** Metres from the fired point to where the line of fire leaves the shooter's own hull (issue 825). */
  exit: number
  /** That place in the shooter's own frame, for a shot seen from its seat: the vehicle drives on after it. */
  hull?: THREE.Vector3
  /** Fired from the seat the camera is in: drawn slim and dim until it is well clear. */
  ride: boolean
  /** Big Red: fat, slow, no drop, no bounce, catches vehicles within its width. */
  red: boolean
  origin: THREE.Vector3
  /** Metres since the water exit while the air trail grows, negative otherwise. */
  airRun: number
  launchPivot?: THREE.Vector3
  /** The drawn tail is still extending from the fired muzzle. */
  tied: boolean
  /** Seconds since first drawn; -1 before. */
  shown: number
  /** Drawn length at the end of the hold, for a late shot whose head is already far out. */
  reach: number
  /** Plasma Thunder: skips off the ground so far. */
  skips: number
  /** Plasma Thunder under lava: metres run since it went under, fading; -1 above the surface. */
  quench: number
  /** Under water (#733): a slow soft puff, at the underwater speed, that shoves nothing. */
  under: boolean
  /** Metres run under water so far, over all its time there; it fades away at `laser.waterRange`. */
  wetRun: number
  /** Seconds flown above water: its lifetime counts these, so time spent drifting under water does not age it. */
  dryAge: number
  /** The single glowing mesh drawn while the shot is under water. */
  comet?: WaterCometMesh
  /** Seconds the comet has been drawn, for its swell and breathing. */
  puffAge: number
  /** Total wet travel at the last entry, so the tail grows only along this submerged leg. */
  wetStart: number
}

/** The soft bloom or a drifting fleck where a shot ends under water (#733). */
interface Mote {
  mesh: THREE.Mesh
  age: number
  life: number
  size: number
  /** A bloom swells, then fades; a fleck only shrinks and fades. */
  bloom: boolean
  base: THREE.Color
  color: THREE.Color
  vx: number
  vy: number
  vz: number
}

interface Glow {
  shooter: number
  age: number
  red: boolean
  mesh: THREE.Mesh
  /** Its size as a share of the full firing glow: less under water (`laser.waterMuzzle`). */
  scale: number
}

/** The most impact motes drawn at once; the oldest goes first. */
const MAX_MOTES = 128
/** Seconds a bloom where a shot ends under water lasts. */
const BLOOM_SECONDS = 0.9

/** The longest a late shot is replayed; older ones are mostly gone anyway. */
const MAX_CATCH_UP = 2
/** The front leads the shot by half of LENGTH; the plasma trails TRAIL behind it (LaserAuto). */
const LENGTH = 4
const TRAIL = 10
/** A shot younger than this is fresh: it gets a muzzle flash. Replayed old shots do not. */
const FRESH = 0.15

/** The soft glow a shot has under water, linear RGB (#733). */
const HALO_RGB = [0.25, 1.6, 0.45] as const
/** Colours of an impact: the gear's own, bright (linear). */
const TAG_IMPACT = new THREE.Color(0.9, 4, 1.4)
const RED_IMPACT = new THREE.Color(4, 0.55, 0.35)
const RED_SHOCK = new THREE.Color(4, 0.55, 0.35).multiplyScalar(0.6)
const RED_HIT_SHOCK = new THREE.Color(4, 0.55, 0.35).multiplyScalar(1.2)
/** Up, for a detonation with no surface (in the air). */
const UP_NORMAL = new THREE.Vector3(0, 1, 0)
/** Seconds a client waits for the room to say where a shot it did not fire went off. */
const END_WAIT = 1.5
const RED_FALLBACK = new THREE.Color(0.9, 0.08, 0.05)
const GOLD_FALLBACK = new THREE.Color(1, 0.75, 0.3)
const TAG_SHOCK = new THREE.Color(0.9, 4, 1.4).multiplyScalar(0.85)
const TAG_HIT_SHOCK = new THREE.Color(0.9, 4, 1.4).multiplyScalar(1.3)
const RED_HALO_RGB = [1.8, 0.18, 0.1] as const
/** Big Red's look: this much fatter, and a little longer. */
const RED_WIDE = 3, RED_LONG = 1.6
/** The plasma in flight, linear RGB: deeper than an impact's, so the gas keeps its colour. */
const TAG_PLASMA = new THREE.Color(0.32, 3.6, 0.95)
const RED_PLASMA = new THREE.Color(4.2, 0.42, 0.2)
/** Never thinner on screen than this share of its distance (about four pixels each side at 1080): a hairline flickers. */
const THIN = 0.0042
/** How far round a vehicle its own hull is looked for, metres. */
const HULL_REACH = 9
/**
 * From the seat a shot off to one side is seen along its length, not end on: for each metre the
 * vehicle has drifted off its line it starts this many metres further out, up to ASIDE_MOST.
 */
const ASIDE = 5, ASIDE_MOST = 12
/**
 * Thunder flies no faster than a Jet or a Hovercraft can, so the real shot may never get ahead of the
 * hull. From the seat it is then drawn leading by this many metres, reached over LEAD_SECONDS, or its
 * driver would see no bolt at all. Anything slower is outrun sooner than the lead grows.
 */
const LEAD = 8, LEAD_SECONDS = 0.35
/** Offsets around the centre line Big Red checks for vehicles, as fractions of its radius. */
/** The plasma's front ahead of the simulated shot, and its full length behind that front, metres. */
const FRONT = LENGTH / 2
const SPAN = TRAIL
/**
 * A shot learnt of late (another player's, replayed) can already be far out on its first
 * frame. Its drawn tail starts at the fired muzzle and catches up at this speed, metres a second,
 * instead of the beam appearing detached in mid air.
 */
const RETRACT = 400
/** Seconds such a late shot's tail stays at the muzzle first, as a fresh shot's does. */
const HOLD = 0.04
/**
 * The firing glow: radius in metres, how long it lasts, and how far above the vehicle's
 * centre it sits, so it wells up through the body instead of pooling on the ground.
 */
const GLOW_RADIUS = 1.25
const GLOW_SECONDS = 0.16
const RED_GLOW_RADIUS = 2
const RED_GLOW_SECONDS = 0.28
const GLOW_LIFT = 0.35

const RED_RING = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]] as const
const COS_BEAM_OUTER = Math.cos(28 * Math.PI / 180)
const COS_BEAM_INNER = Math.cos(18 * Math.PI / 180)
const INV_BEAM_ANGLE = 1 / (COS_BEAM_INNER - COS_BEAM_OUTER)
const INV_BEAM_DIST = 1 / (45 - 30)

export class Lasers implements System {
  private readonly shots: Projectile[] = []
  /** Every bolt, bloom and burst, and the light they throw (plasma/PlasmaFx.ts). */
  private readonly plasma: PlasmaFx
  private readonly releasePlasma: () => void
  /**
   * The soft glow under water: a sphere bright at its middle and fading to nothing at its rim, so it
   * reads as light swelling out of the vehicle rather than a ball. Depth tested, so it shows
   * around the body and never through hills. Sized, not faded: the material is shared.
   */
  private readonly glowGeo = new THREE.SphereGeometry(1, 20, 14)
  private readonly cometLook = new WaterComet()
  private readonly up = new THREE.Vector3(0, 1, 0)
  private readonly glowColor = new THREE.Color(...HALO_RGB)
  private readonly redGlowColor = new THREE.Color(...RED_HALO_RGB)
  private readonly glowMat = Lasers.glowMaterial('gear beam glow', this.glowColor)
  private readonly glows: Glow[] = []
  private readonly centre = new THREE.Vector3()
  private readonly front = new THREE.Vector3()
  private readonly axis = new THREE.Vector3()
  private readonly effects: ReturnType<typeof createGearEffects> | null
  private readonly pulses: ImpactPulses
  /** What an impact looks like: flash, sparks, ground light, debris and scorch, by surface. */
  readonly fx: ImpactFx
  /** Plasma Thunder's fireworks. */
  readonly fireworks: Fireworks
  /** Plasma Thunder shots that have burst here (shooter:shot), so each bursts once. */
  private readonly burstKeys = new Set<string>()
  /** Shots another client speaks for, ended here, waiting for the room to say where they burst. */
  private readonly waiting = new Map<string, { shooter: number; shot: number; at: THREE.Vector3; normal: THREE.Vector3; until: number }>()
  /** Shots that already showed their impact here, so a later server confirmation does not repeat it. */
  private readonly impacted = new Set<string>()
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
  private readonly tmp = new THREE.Vector3()
  private readonly look = new THREE.Vector3()
  private readonly ricoScaled = new THREE.Vector3()
  private readonly ricoReflected = new THREE.Vector3()
  private readonly wideSide = new THREE.Vector3()
  private readonly wideUp = new THREE.Vector3()
  private readonly wideOrigin = new THREE.Vector3()
  private readonly wideAxisX = new THREE.Vector3(1, 0, 0)
  private readonly wideAxisY = new THREE.Vector3(0, 1, 0)
  private readonly stepFrom: V3 = [0, 0, 0]
  private readonly stepTo: V3 = [0, 0, 0]
  private readonly stepTarget: V3 = [0, 0, 0]
  private readonly fuseRule = { ground: 0, air: 0, airHeight: 0 }
  private readonly skipVel: V3 = [0, 0, 0]
  private readonly skipNorm: V3 = [0, 0, 0]
  private readonly skipOpts = { left: 0, maxAngle: 0, keep: 0, bounce: 0 }
  private liquidTerrain: ImpactTerrain | undefined
  private liquidFn: ((x: number, z: number) => number) | null = null
  /** Shots fired here, counted for ids. */
  private nextShotId = 1
  private readonly unwarm: () => void

  constructor(private readonly game: Game, private readonly hooks: LaserHooks) {
    this.pulses = new ImpactPulses(game)
    const plasma = plasmaFx(game)
    this.plasma = plasma.look; this.releasePlasma = plasma.release
    this.fx = new ImpactFx(game, () => this.hooks.terrain?.())
    this.fireworks = new Fireworks(game)
    let effects: ReturnType<typeof createGearEffects> | null = null
    try {
      effects = createGearEffects(game)
    } catch (err) {
      // Cosmetic only: lasers still fly and hit without sparks.
      console.warn('tag beam effects unavailable', err)
    }
    this.effects = effects
    this.unwarm = warmGear(game, [
      [this.glowGeo, this.glowMat],
      [this.cometLook.geometry, this.cometLook.material],
    ])
  }

  get count(): number {
    return this.shots.length
  }

  /** Zero-alloc read-only scan of all active laser/tag bolts (player, bot, and Big Red) for non-violent wildlife dodging (#707). */
  forEachActiveShot(fn: (x: number, y: number, z: number, vx: number, vy: number, vz: number) => void): void {
    const shots = this.shots
    for (let i = 0; i < shots.length; i++) {
      const p = shots[i]
      fn(p.pos.x, p.pos.y, p.pos.z, p.vel.x, p.vel.y, p.vel.z)
    }
  }

  private static glowMaterial(name: string, defaultColor: THREE.Color): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({
      name, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    })
    m.colorNode = uniform(defaultColor).onObjectUpdate(({ object }) => (object?.userData?.glowColor as THREE.Color | undefined) ?? defaultColor)
    // Facing the camera at the middle, edge on at the rim: a soft disc in every direction.
    const d = normalView.dot(positionViewDirection).max(0).toVar()
    m.opacityNode = d.mul(d).mul(d).mul(d.sqrt()).mul(0.75)
    softenParticle(m, .08)
    return m
  }

  private readonly aimQ = new THREE.Quaternion()
  private readonly aimFwd = new THREE.Vector3()
  private readonly aimO = new THREE.Vector3()

  /** World-space muzzle and firing direction. */
  aim(body: RAPIER.RigidBody, now: number): ShotInfo {
    const r = body.rotation()
    const q = this.aimQ.set(r.x, r.y, r.z, r.w)
    const fwd = this.aimFwd.set(0, 0, -1).applyQuaternion(q)
    // From the middle of the cockpit (gear/cockpit.ts), not the nose.
    const o = muzzleWorld(body, this.aimO)
    return { id: this.nextShotId++, o: [o.x, o.y, o.z], d: [fwd.x, fwd.y, fwd.z], boost: 0, t: now }
  }

  /** Start a shot. `age` is how long ago it was fired, in seconds; that much is replayed. */
  spawn(shooter: number, shot: ShotInfo, age = 0): void {
    if (!shot.o.every(Number.isFinite) || !shot.d.every(Number.isFinite)) return
    const red = shot.k === 'red'
    // Fired under water (#733), it leaves the muzzle as a slow puff; above, at its air speed.
    const under = this.inWater(shot.o[0], shot.o[1], shot.o[2])
    const speed = under ? this.waterSpeedOf(red) : red ? bigRedSpeed.value : laserSpeed.value
    const vel = new THREE.Vector3(...shot.d)
    if (vel.lengthSq() < 1e-8) vel.set(0, 0, -1)
    vel.normalize().multiplyScalar(speed)
    const p: Projectile = {
      shooter,
      id: shot.id,
      pos: new THREE.Vector3(...shot.o),
      prev: new THREE.Vector3(...shot.o),
      vel,
      age: 0,
      // The room checks hits against this same lifetime, so Big Red keeps it too.
      life: red ? thunderLife(laserLifetime(laserSpeed.value), thunderLifeParam.value) : laserLifetime(laserSpeed.value),
      tail: new THREE.Vector3(...shot.o),
      head: new THREE.Vector3(...shot.o),
      drawn: false,
      exit: 0,
      ride: false,
      red,
      origin: new THREE.Vector3(...shot.o),
      airRun: -1,
      tied: true,
      shown: -1,
      reach: 0,
      skips: 0,
      quench: -1,
      under,
      wetRun: 0,
      dryAge: 0,
      puffAge: 0,
      wetStart: 0,
    }
    if (under) p.tied = false
    const shooterBody = this.hooks.bodyOf(shooter), body = age < FRESH ? shooterBody : undefined
    // A shot learnt of late: the vehicle has moved on, but its shape has not. Measure from its cockpit now.
    if (shooterBody && !body && !under) p.exit = this.hullExit(shooter, shooterBody, muzzleWorld(shooterBody, this.front), this.tmp.copy(vel).normalize())
    if (body) {
      const { x, y, z } = body.translation()
      p.launchPivot = new THREE.Vector3(x, y, z)
      const way = this.tmp.copy(vel).normalize()
      p.exit = under ? 0 : this.hullExit(shooter, body, p.origin, way)
    }
    p.ride = this.hooks.seatedIn?.(shooter) ?? false
    if (p.ride && body && !under) {
      const t = body.translation(), r = body.rotation()
      p.hull = p.origin.clone().addScaledVector(this.tmp.copy(vel).normalize(), p.exit).sub(this.hullAt.set(t.x, t.y, t.z)).applyQuaternion(this.hullTurn.set(r.x, r.y, r.z, r.w).invert())
    }
    if (age < FRESH && under) {
      // Under water, only a small soft swell of the vehicle's light: no sparks, no flash.
      if (this.hooks.centreOf) this.addGlow(shooter, red, waterMuzzle.value)
    } else if (age < FRESH) {
      const way = this.tmp.copy(vel).normalize()
      // Without a vehicle to leave, the old sparks at the muzzle stand in.
      if (!body) this.effects?.muzzle(p.pos.clone(), way.clone(), red)
      this.muzzle(p, way, body)
    }
    if (this.shots.length >= 96) this.kill(0)
    this.shots.push(p)
    const safeAge = Number.isFinite(age) ? age : 0
    let catchUp = Math.min(MAX_CATCH_UP, Math.max(0, safeAge))
    while (catchUp >= FIXED_DT && this.shots.includes(p)) {
      this.advance(p, FIXED_DT)
      catchUp -= FIXED_DT
    }
    p.prev.copy(p.pos)
  }

  private readonly hullAt = new THREE.Vector3()
  private readonly hullTurn = new THREE.Quaternion()
  /**
   * How far along its line of fire a shot leaves the shooter's own vehicle, metres (issue 825).
   * Shots start at the driver's eye (cockpit.ts), so anything drawn there is a flash inside the
   * cabin. Found by looking back from outside at the body's own colliders, whichever it has, and
   * never short of its drawn nose. Drawing only: the simulated shot still starts where it is fired.
   */
  private hullExit(shooter: number, body: RAPIER.RigidBody, origin: THREE.Vector3, dir: THREE.Vector3): number {
    let exit = 0
    const ray = this.ray
    ray.origin.x = origin.x + dir.x * HULL_REACH; ray.origin.y = origin.y + dir.y * HULL_REACH; ray.origin.z = origin.z + dir.z * HULL_REACH
    ray.dir.x = -dir.x; ray.dir.y = -dir.y; ray.dir.z = -dir.z
    for (let i = 0, n = body.numColliders?.() ?? 0; i < n; i++) {
      const collider = body.collider(i)
      if (collider.isSensor()) continue
      const toi = collider.castRay(ray, HULL_REACH, false)
      if (toi >= 0) exit = Math.max(exit, HULL_REACH - toi)
    }
    // The drawn body reaches past its colliders at the nose. Only for a shot that passes near it.
    if (this.hooks.noseOf?.(shooter, this.hullAt)) {
      const nose = this.hullAt.sub(origin), along = nose.dot(dir)
      if (along > 0 && nose.lengthSq() - along * along < 1.2 * 1.2) exit = Math.max(exit, along)
    }
    return Math.min(HULL_REACH, exit)
  }

  /**
   * Metres along the shot's line to the hull it left, as drawn this frame. A fast vehicle drives on
   * into the space its shot has just crossed, so from its own seat the plasma must start ahead of
   * where the hull is now, or the driver's eye passes through the tail. A jet flies a little off its
   * nose too, which puts the shot above the canopy: it starts further out, not across the glass.
   */
  private hullNow(p: Projectile, dir: THREE.Vector3): number {
    if (!p.hull || !this.hooks.poseOf?.(p.shooter, this.alpha, this.hullAt, this.hullTurn)) return p.exit
    const to = this.look.copy(p.hull).applyQuaternion(this.hullTurn).add(this.hullAt).sub(p.origin), along = to.dot(dir)
    return Math.max(p.exit, along + Math.min(ASIDE_MOST, ASIDE * Math.sqrt(Math.max(0, to.lengthSq() - along * along))))
  }

  /**
   * The bloom where a shot leaves the hull: a ball of its gas that bursts off the metal and tears
   * away, riding with the vehicle so a fast one never drives into its own light. From the driver's
   * seat it is a small faint breath of it, out beyond the glass.
   */
  private muzzle(p: Projectile, dir: THREE.Vector3, body?: RAPIER.RigidBody): void {
    const red = p.red, k = p.ride ? plasmaMuzzleRide.value : 1
    const at = p.origin.clone().addScaledVector(dir, p.exit + (red ? 0.35 : 0.12))
    let follow: ((out: THREE.Vector3) => boolean) | undefined
    if (body && this.hooks.poseOf) {
      const t = body.translation(), r = body.rotation()
      const local = at.clone().sub(this.hullAt.set(t.x, t.y, t.z)).applyQuaternion(this.hullTurn.set(r.x, r.y, r.z, r.w).invert())
      follow = (out) => {
        if (!this.hooks.poseOf!(p.shooter, this.alpha, this.hullAt, this.hullTurn)) return false
        out.copy(local).applyQuaternion(this.hullTurn).add(this.hullAt)
        return true
      }
    }
    const size = p.ride ? 0.45 : 1
    this.plasma.burst({
      at, follow, color: red ? RED_PLASMA : TAG_PLASMA, seconds: red ? 0.42 : 0.2, strength: plasmaMuzzle.value * k * (red ? 1.3 : 1),
      from: (red ? 0.45 : 0.14) * size, to: (red ? 1.9 : 0.62) * size, light: red ? 14 : 6, lightStrength: plasmaMuzzle.value * (p.ride ? 0.4 * plasmaMuzzleRide.value : 1) * (red ? 1.1 : 0.7),
    })
    if (!p.ride) this.fx.muzzle(at, dir, red ? RED_IMPACT : TAG_IMPACT, red, body?.linvel())
  }

  /** The server confirmed a hit: end that shot everywhere with one impact. */
  confirmHit(shooter: number, shot: number, at?: THREE.Vector3): void {
    const i = this.shots.findIndex((s) => s.shooter === shooter && s.id === shot)
    const p = i >= 0 ? this.shots[i] : null
    const where = at ?? p?.pos
    if (where) this.impact(shooter, shot, where, p ? p.vel.clone().normalize().negate() : undefined, p?.red ?? false, true)
    if (i >= 0) this.kill(i)
  }

  /**
   * The world wrapped under the local player, who moved one tile over by (dx, dz) (Vehicle's
   * tileshift): carry everything drawn here with it, so nothing jumps at the seam. Shots in
   * flight, their glows, a burst waiting for the room's word, impacts, scorches and fireworks.
   */
  shift(dx: number, dz: number): void {
    for (const p of this.shots) {
      p.origin.x += dx; p.origin.z += dz; p.pos.x += dx; p.pos.z += dz; p.prev.x += dx; p.prev.z += dz
      if (p.comet) { p.comet.position.x += dx; p.comet.position.z += dz }
      if (p.launchPivot) { p.launchPivot.x += dx; p.launchPivot.z += dz }
    }
    for (const w of this.waiting.values()) { w.at.x += dx; w.at.z += dz }
    for (const m of this.motes) { m.mesh.position.x += dx; m.mesh.position.z += dz }
    this.pulses.shift(dx, dz); this.plasma.shift(dx, dz); this.fx.shift(dx, dz); this.fireworks.shift(dx, dz)
  }

  /** Remove every shot in flight and clear active impact/firework pools for a world change. */
  reset(): void {
    while (this.shots.length) this.kill(this.shots.length - 1)
    while (this.glows.length) this.dropGlow(this.glows.length - 1)
    while (this.motes.length) this.dropMote(this.motes.length - 1)
    this.pulses.reset()
    this.plasma.reset()
    this.fx.reset()
    this.fireworks.reset()
    this.waiting.clear()
    this.burstKeys.clear()
    this.impacted.clear()
  }

  fixedUpdate(dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    if (safeDt === 0) return
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const p = this.shots[i]
      this.advance(p, safeDt)
    }
  }

  /** Hidden meshes to draw under the world entry's cover: the fireworks' (Fireworks.precompileMeshes). */
  *precompileMeshes(): Iterable<THREE.Mesh> { yield* this.fireworks.precompileMeshes() }

  private lastDim = Number.NaN
  /** The blend between the last two physics steps this frame draws. */
  private alpha = 1
  private rayShooter = -1
  private rayShooterHandle = -1
  private readonly rayFilter = (c: RAPIER.Collider): boolean => {
    // Whale sharks (#717) ignore shots entirely: a shot passes through with no impact at all,
    // so there is nothing to see and nothing to farm (owner, 14 December 2026).
    if (isWhaleSharkCollider(c.handle)) return false
    const parent = c.parent()
    if (c.isSensor()) return Boolean(parent && this.hooks.isFloraBody?.(parent.handle))
    if (!parent) return true
    // The launcher is immune (Rocket.js 79).
    if (this.rayShooterHandle !== -1 && parent.handle === this.rayShooterHandle) return false
    const judged = this.hooks.judgedId(parent.handle)
    if (judged !== null) return judged !== this.rayShooter
    // Remote vehicles are judged by their own clients.
    return !this.hooks.isVehicleBody(parent.handle)
  }
  private readonly wideFilter = (c: RAPIER.Collider): boolean => {
    const parent = c.parent()
    if (!parent || (this.rayShooterHandle !== -1 && parent.handle === this.rayShooterHandle)) return false
    const judged = this.hooks.judgedId(parent.handle)
    return judged !== null && judged !== this.rayShooter
  }

  update(dt: number, alpha: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
    this.alpha = safeAlpha
    this.pulses.update(safeDt)
    this.fx.update(safeDt)
    this.fireworks.update(safeDt)
    if (this.motes.length) this.updateMotes(safeDt)
    // A shot another client spoke for, whose word never came: burst where it ended, no push.
    if (this.waiting.size) {
      for (const [key, w] of this.waiting) if (this.game.time > w.until) { this.waiting.delete(key); this.burst(w.shooter, w.shot, w.at, w.normal, 'end', false) }
    }
    const drawing = this.plasma.begin(safeDt, this.shots.length)
    for (let i = 0; i < this.shots.length; i++) this.place(this.shots[i], safeDt, safeAlpha)
    if (drawing) this.plasma.end()
    // The sky raises the exposure at night, which would bleach these unlit HDR colours toward
    // white. Scale each from its own constant when a shot or glow is active; never from the
    // current colour, which would compound. The plasma does the same in its shader.
    if (this.shots.length === 0 && this.glows.length === 0) return
    const dim = hotExposureDim(this.game.renderer.toneMappingExposure)
    if (dim !== this.lastDim) {
      this.lastDim = dim
      this.glowColor.setRGB(HALO_RGB[0] * dim, HALO_RGB[1] * dim, HALO_RGB[2] * dim)
      this.redGlowColor.setRGB(RED_HALO_RGB[0] * dim, RED_HALO_RGB[1] * dim, RED_HALO_RGB[2] * dim)
    }
    const camPos = this.game.camera?.position
    for (let i = this.glows.length - 1; i >= 0; i--) {
      const g = this.glows[i]
      g.age += safeDt
      const red = g.red
      const t = g.age / (red ? RED_GLOW_SECONDS : GLOW_SECONDS)
      if (t >= 1 || !this.hooks.centreOf?.(g.shooter, safeAlpha, this.centre)) {
        this.dropGlow(i)
        continue
      }
      // Swells fast, then sinks back into the vehicle; hidden at cockpit camera distance.
      const r = (red ? RED_GLOW_RADIUS : GLOW_RADIUS) * g.scale * Math.sin(Math.PI * Math.sqrt(t))
      g.mesh.position.copy(this.centre).y += GLOW_LIFT
      g.mesh.scale.setScalar(Math.max(1e-3, r))
      if (!camPos) { g.mesh.visible = true }
      else {
        const minD = red ? 0.6 : Math.max(0.6, r * 1.8)
        g.mesh.visible = g.mesh.position.distanceToSquared(camPos) >= minD * minD
      }
    }
  }

  /**
   * Where a shot is drawn this frame. Free flying, its front is the interpolated shot plus half
   * the core, and it is one span long behind that, along its velocity. Tied, its tail starts where
   * the line of fire leaves the shooter's hull and it runs from there to the same front, so it
   * grows out of the vehicle and nothing is ever drawn inside. It lets go once a full span is out.
   */
  private place(p: Projectile, dt: number, alpha: number): void {
    if (p.under) { this.placeComet(p, dt, alpha); return }
    const long = p.red ? RED_LONG : 1
    const span = SPAN * long
    const at = this.tmp.lerpVectors(p.prev, p.pos, alpha)
    const dir = this.axis.copy(p.vel)
    if (dir.lengthSq() < 1e-12) dir.set(0, 0, 1)
    dir.normalize()
    // Interpolation can still show the last wet step. Keep the soft comet through the
    // crossing, then grow the air trail only along the new leg of the flight.
    // A full Tag span here would put eight metres of bright plasma back under water.
    let emerged = 1
    let len = span, clear = span
    if (p.airRun >= 0) {
      const travel = p.airRun - at.distanceTo(p.pos)
      if (travel <= 1e-3) { this.placeComet(p, dt, alpha); return }
      emerged = THREE.MathUtils.smoothstep(travel, 0, span)
      len = clear = Math.min(span, travel + FRONT * long * emerged)
      if (travel >= span) p.airRun = -1
    }
    this.dropComet(p)
    p.shown = p.shown < 0 ? 0 : p.shown + dt
    const front = this.front.copy(at).addScaledVector(dir, FRONT * long * emerged)
    if (p.tied) {
      const out = Math.max(0, this.look.subVectors(front, p.origin).dot(dir))
      const ahead = out - this.hullNow(p, dir)
      clear = p.ride ? Math.max(ahead, LEAD * THREE.MathUtils.smoothstep(p.shown, 0, LEAD_SECONDS)) : ahead
      if (clear > ahead) front.addScaledVector(dir, clear - ahead)
      if (p.shown <= HOLD) p.reach = Math.max(p.reach, out)
      const allowed = Math.max(span, p.reach - RETRACT * Math.max(0, p.shown - HOLD))
      len = Math.min(allowed, clear)
      if (clear > span && allowed <= span) p.tied = false
    }
    p.drawn = len > 1e-3
    if (!p.drawn) return
    p.head.copy(front)
    p.tail.copy(front).addScaledVector(dir, -len)
    // While leaving the muzzle, the visible beam shares the shooter's rigid frame.
    // Ease it onto its own spherical path over the next beam length.
    if (p.launchPivot) {
      const weight = 1 - THREE.MathUtils.smoothstep(at.distanceTo(p.origin), span, 2 * span)
      if (weight > 0) {
        p.head.lerp(curveAttachment(p.launchPivot, this.look.copy(p.head)), weight)
        p.tail.lerp(curveAttachment(p.launchPivot, this.look.copy(p.tail)), weight)
      } else p.launchPivot = undefined
    }
    const camera = this.game.camera
    const distance = camera ? camera.position.distanceTo(p.head) : 0
    let radius = plasmaWidth.value * (p.red ? RED_WIDE : 1), strength = p.red ? 1.25 : 1
    if (p.ride) {
      // From the seat it was fired in it is seen from straight behind, all its length in one spot:
      // it comes up out of nothing past the bonnet instead of lighting the glass.
      const away = THREE.MathUtils.smoothstep(clear, 1, 16)
      radius *= 0.45 + 0.55 * away; strength *= 0.12 + 1.05 * away
    }
    radius = Math.max(radius, distance * THIN)
    // Quenched under water or lava, the bolt thins away over its last few metres.
    if (p.red && p.quench >= 0) radius *= Math.max(0.05, 1 - p.quench / QUENCH_LENGTH)
    const color = p.red ? RED_PLASMA : TAG_PLASMA
    this.plasma.bolt(p.tail, p.head, radius, color, strength * emerged, (p.id * 0.618) % 1, p.shown, NO_FLOOR)
    // Its light comes up as it leaves: a bolt that lit the ground beside you at full strength would
    // be the same flash by another road. From your own seat that is as good as no light in flight:
    // `clear` stops at the bolt's own length once it lets go, so Tag's lights nothing and Thunder's
    // about a sixth. What it hits is lit in full. The owner chose the look with this in it.
    const out = p.ride ? THREE.MathUtils.smoothstep(clear, 10, 34) : 0.3 + 0.7 * THREE.MathUtils.smoothstep(clear, 1, 10)
    this.plasma.lights.add(this.look.copy(p.head).addScaledVector(dir, -Math.min(len, 4)), p.head, p.red ? 15 : 7, color, (p.red ? 1.1 : 0.7) * out * emerged)
  }

  /** Where the drawn beam starts and ends this frame, for checks. Null while it is hidden. */
  drawnSpan(shooter: number, shot: number): { tail: THREE.Vector3; head: THREE.Vector3 } | null {
    const p = this.shots.find((s) => s.shooter === shooter && s.id === shot)
    return p?.drawn ? { tail: p.tail.clone(), head: p.head.clone() } : null
  }

  private addGlow(shooter: number, red: boolean, scale = 1): void {
    if (!(scale > 0)) return
    // One glow per vehicle: a new shot restarts it rather than stacking light.
    const i = this.glows.findIndex((g) => g.shooter === shooter)
    if (i >= 0) this.dropGlow(i)
    const mesh = new THREE.Mesh(this.glowGeo, this.glowMat)
    mesh.visible = false
    mesh.renderOrder = 1
    mesh.userData.rigidCurveRoot = true
    mesh.userData.glowColor = red ? this.redGlowColor : this.glowColor
    registerAcrossWater(mesh, 'auto')
    this.game.scene.add(mesh)
    this.glows.push({ shooter, age: 0, red, mesh, scale })
  }

  private dropGlow(i: number): void {
    const mesh = this.glows[i].mesh
    unregisterAcrossWater(mesh)
    this.game.scene.remove(mesh)
    retire(mesh)
    this.glows.splice(i, 1)
  }

  dispose(): void {
    while (this.shots.length) this.kill(this.shots.length - 1)
    while (this.glows.length) this.dropGlow(this.glows.length - 1)
    while (this.motes.length) this.dropMote(this.motes.length - 1)
    this.glowGeo.dispose(); this.glowMat.dispose()
    this.cometLook.dispose()
    this.effects?.dispose()
    this.pulses.dispose()
    this.fx.dispose()
    this.releasePlasma()
    this.fireworks.dispose()
    this.unwarm()
  }

  /** Count only actual dry travel, including partial steps and shots replayed on arrival. */
  private advance(p: Projectile, dt: number): void {
    p.prev.copy(p.pos)
    const growing = !p.under && p.airRun >= 0
    this.step(p, dt)
    if (growing) p.airRun += p.prev.distanceTo(p.pos)
  }

  private step(p: Projectile, dt: number): void {
    p.age += dt
    if (p.under) { this.stepUnder(p, dt); return }
    p.dryAge += dt
    if (p.dryAge > p.life) {
      // Plasma Thunder goes off where it is when its life runs out: a burst in the air.
      if (p.red && p.quench < 0) this.detonate(p, p.pos.clone(), UP_NORMAL, 'end')
      else this.kill(this.shots.indexOf(p))
      return
    }
    // Rocket.js 71: laserGrav * 20 metres per second squared. Big Red flies flat until it
    // first skips off the ground; then it falls, so it comes down to skip again.
    if (!p.red) p.vel.y -= laserGravity.value * 20 * dt
    else if (p.skips > 0) p.vel.y -= thunderSkipGravity.value * dt
    const speed = p.vel.length()
    const dist = speed * dt
    if (dist < 1e-6) return
    const invSpeed = 1 / speed
    const dir = this.tmp.set(p.vel.x * invSpeed, p.vel.y * invSpeed, p.vel.z * invSpeed)
    const ro = this.ray.origin, rd = this.ray.dir
    ro.x = p.pos.x; ro.y = p.pos.y; ro.z = p.pos.z
    rd.x = dir.x; rd.y = dir.y; rd.z = dir.z

    const shooterBody = this.hooks.bodyOf(p.shooter)
    this.rayShooter = p.shooter
    this.rayShooterHandle = shooterBody ? shooterBody.handle : -1
    const hit = this.game.world.castRayAndGetNormal(
      this.ray, dist, true, undefined, groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID),
      undefined, shooterBody,
      this.rayFilter,
    )
    // Plasma Thunder never detonates under water or lava (thunderRules.ts): once under, it runs on
    // quenched; above, it is judged as always, up to where this step's flight goes under.
    if (p.red && p.quench >= 0) { this.underway(p, dir, dist, hit, shooterBody); return }
    let crossAt = Infinity
    let intoWater = false
    const level = this.liquidLevel()
    if (level) {
      const reachAll = hit ? hit.timeOfImpact : dist
      this.stepFrom[0] = p.pos.x; this.stepFrom[1] = p.pos.y; this.stepFrom[2] = p.pos.z
      this.stepTo[0] = p.pos.x + dir.x * reachAll; this.stepTo[1] = p.pos.y + dir.y * reachAll; this.stepTo[2] = p.pos.z + dir.z * reachAll
      const t = submergedAt(this.stepFrom, this.stepTo, level)
      if (t !== null && this.liquidKind(p.pos.x + dir.x * t * reachAll, p.pos.z + dir.z * t * reachAll) !== 'lava') {
        // Into water, tag or Thunder (#733): judged as always up to the surface, then a slow puff.
        crossAt = t * reachAll
        intoWater = true
      } else {
        // Into lava, unchanged: Thunder quenches; a tag beam splashes and flies on.
        if (t !== null && p.red) crossAt = t * reachAll
        if (!p.red && t !== null && t > 0) {
          const entry = p.pos.clone().addScaledVector(dir, t * reachAll)
          this.fx.impact(entry, UP_NORMAL, dir, false, TAG_IMPACT, false, true)
        }
      }
    }
    const parent0 = hit?.collider.parent()
    // Big Red is fat: if its centre line meets no vehicle we judge, look around the centre.
    if (p.red && crossAt > 0 && !(parent0 && this.hooks.judgedId(parent0.handle) !== null)) {
      const wide = this.wideCatch(p, dir, Math.min(hit ? hit.timeOfImpact : dist, crossAt), shooterBody)
      if (wide) {
        const shield = this.hooks.interceptShot?.(wide.victim, wide.point, p.vel, true)
        if (shield?.deflected) {
          p.vel.set(shield.newVel[0], shield.newVel[1], shield.newVel[2])
          p.pos.copy(wide.point).addScaledVector(this.tmp.set(shield.normal[0], shield.normal[1], shield.normal[2]), 0.55)
          p.tied = false
          return
        }
        // Contact with a vehicle: it goes off at once, armed or not.
        this.hooks.onHit(p.shooter, p.id, wide.victim, wide.point, dir.clone(), true)
        this.detonate(p, wide.point, dir.clone().negate(), 'contact', wide.victim)
        return
      }
    }
    if (hit && hit.timeOfImpact <= crossAt) {
      const point = new THREE.Vector3(p.pos.x + dir.x * hit.timeOfImpact, p.pos.y + dir.y * hit.timeOfImpact, p.pos.z + dir.z * hit.timeOfImpact)
      const parent = hit.collider.parent()
      const victim = parent ? this.hooks.judgedId(parent.handle) : null
      if (victim !== null) {
        const shield = this.hooks.interceptShot?.(victim, point, p.vel, p.red)
        if (shield?.deflected) {
          // Dune personal shield reflects fast projectiles safely away with zero violence (#459).
          p.vel.set(shield.newVel[0], shield.newVel[1], shield.newVel[2])
          p.pos.copy(point).addScaledVector(this.tmp.set(shield.normal[0], shield.normal[1], shield.normal[2]), 0.45)
          p.tied = false
          return
        }
        this.hooks.onHit(p.shooter, p.id, victim, point, dir.clone(), p.red)
        if (p.red) this.detonate(p, point, dir.clone().negate(), 'contact', victim)
        else { this.impact(p.shooter, p.id, point, dir.clone().negate(), false, true); this.kill(this.shots.indexOf(p)) }
        return
      }
    }
    // Plasma Thunder's proximity fuse, once armed: a vehicle this client judges within reach of
    // this step's flight (up to whatever it hits) sets it off. The shooter's own never does.
    if (p.red && crossAt > 0 && this.hooks.judged && fuseArmed(p.age, thunderFuseArm.value)) {
      const reach = Math.min(hit ? hit.timeOfImpact : dist, crossAt)
      this.stepFrom[0] = p.pos.x; this.stepFrom[1] = p.pos.y; this.stepFrom[2] = p.pos.z
      this.stepTo[0] = p.pos.x + dir.x * reach; this.stepTo[1] = p.pos.y + dir.y * reach; this.stepTo[2] = p.pos.z + dir.z * reach
      const rule = this.fuseRule
      rule.ground = thunderFuseGround.value; rule.air = thunderFuseAir.value; rule.airHeight = thunderFuseAirHeight.value
      const wrapSize = (this.hooks.terrain?.() as { wrapSize?: number } | undefined)?.wrapSize ?? 0
      for (const v of this.hooks.judged()) {
        if (v.id === p.shooter) continue
        // Bring judged vehicle into the bolt's wrap image so proximity fuses work across ±1024 m seams.
        const vx = wrapSize > 0 ? p.pos.x + wrapDelta(p.pos.x, v.x, wrapSize) : v.x
        const vz = wrapSize > 0 ? p.pos.z + wrapDelta(p.pos.z, v.z, wrapSize) : v.z
        // A vehicle under water or lava is out of the fuse's reach (thunderRules.ts fuseSenses).
        this.stepTarget[0] = vx; this.stepTarget[1] = v.y; this.stepTarget[2] = vz
        if (level && !fuseSenses(this.stepTarget, level(v.x, v.z))) continue
        const near = nearestOnSegment(this.stepFrom, this.stepTo, this.stepTarget)
        if (near.distance <= fuseRadius(v.clearance, rule)) {
          this.detonate(p, new THREE.Vector3(...near.point), dir.clone().negate(), 'fuse', v.id)
          return
        }
      }
    }
    if (crossAt < Infinity) { if (intoWater) this.enterWater(p, dir, crossAt); else this.quench(p, dir, crossAt); return }
    if (!hit) {
      p.pos.addScaledVector(dir, dist)
      return
    }
    const point = new THREE.Vector3(p.pos.x + dir.x * hit.timeOfImpact, p.pos.y + dir.y * hit.timeOfImpact, p.pos.z + dir.z * hit.timeOfImpact)
    const parent = hit.collider.parent()
    const n = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z)
    const isBody = parent && !parent.isFixed()
    if (isBody) this.hooks.onWorldHit?.(parent.handle, point, dir, p.red)
    if (p.red) {
      // Plasma Thunder off the ground: a skip if it came in shallow and has skips left, else
      // it goes off. Nothing skips off anything that moves.
      this.skipVel[0] = p.vel.x; this.skipVel[1] = p.vel.y; this.skipVel[2] = p.vel.z
      this.skipNorm[0] = n.x; this.skipNorm[1] = n.y; this.skipNorm[2] = n.z
      this.skipOpts.left = thunderSkips.value - p.skips
      this.skipOpts.maxAngle = thunderSkipAngle.value
      this.skipOpts.keep = thunderSkipKeep.value
      this.skipOpts.bounce = thunderSkipBounce.value
      const skip = isBody ? null : skipOff(this.skipVel, this.skipNorm, this.skipOpts)
      if (!skip) { this.detonate(p, point, n, 'end'); return }
      p.vel.set(...skip)
      p.pos.copy(point).addScaledVector(n, 0.05)
      p.skips++
      this.fx.impact(point, n, dir, false, RED_IMPACT, false)
      if (thunderSkipPush.value > 0) this.hooks.onImpact?.(point, true, thunderSkipPush.value)
      return
    }
    const rico = laserRicochet.value
    if (isBody || rico === 0) {
      this.impact(p.shooter, p.id, point, n, false, Boolean(isBody), dir)
      this.kill(this.shots.indexOf(p))
      return
    }
    // Rocket.js 107: rico * lerp(scale(v, n), reflect(v, n), rico).
    this.ricoScaled.set(p.vel.x * n.x, p.vel.y * n.y, p.vel.z * n.z)
    this.ricoReflected.copy(p.vel).reflect(n)
    p.vel.copy(this.ricoScaled.lerp(this.ricoReflected, rico).multiplyScalar(rico))
    p.pos.copy(point).addScaledVector(n, 0.05)
  }

  /** The shared liquid surface (terrain.liquidHeightAt, with its waves), or null on a world without one. */
  private liquidLevel(): ((x: number, z: number) => number) | null {
    const t = this.hooks.terrain?.()
    if (t !== this.liquidTerrain) {
      this.liquidTerrain = t
      this.liquidFn = t?.liquidHeightAt ? (x, z) => t.liquidHeightAt!(x, z) ?? -Infinity : null
    }
    return this.liquidFn
  }

  /**
   * Plasma Thunder goes under water or lava `reach` metres along `dir`: no burst. Fired while
   * submerged, it fizzles at the nose and is gone. Otherwise it makes the splash a Thunder hit
   * on water makes there (ImpactFx draws it on the surface, with steam or embers), and runs on
   * quenched (underway).
   */
  private quench(p: Projectile, dir: THREE.Vector3, reach: number): void {
    const at = new THREE.Vector3(p.pos.x + dir.x * reach, p.pos.y + dir.y * reach, p.pos.z + dir.z * reach)
    if (reach === 0 && p.age <= FIXED_DT * 1.5) {
      this.hooks.onQuench?.(p.shooter, at, true)
      this.kill(this.shots.indexOf(p))
      return
    }
    this.fx.impact(at, UP_NORMAL, dir, false, RED_IMPACT, true, reach > 0)
    this.hooks.onQuench?.(p.shooter, at, false)
    p.pos.copy(at)
    p.quench = 0
  }

  /**
   * A quenched bolt's run under the surface, fading (place): a vehicle it meets is tagged as a tag
   * beam's hit would tag it (no Thunder shove, no burst); anything else it meets, or QUENCH_LENGTH
   * metres, ends it quietly.
   */
  private underway(p: Projectile, dir: THREE.Vector3, dist: number, hit: { timeOfImpact: number; collider: RAPIER.Collider } | null, shooterBody?: RAPIER.RigidBody): void {
    const reach = hit ? hit.timeOfImpact : dist
    const parent = hit?.collider.parent()
    let victim = parent ? this.hooks.judgedId(parent.handle) : null
    let point = hit ? new THREE.Vector3(p.pos.x + dir.x * reach, p.pos.y + dir.y * reach, p.pos.z + dir.z * reach) : null
    if (victim === null) {
      const wide = this.wideCatch(p, dir, reach, shooterBody)
      if (wide) { victim = wide.victim; point = wide.point }
    }
    if (victim !== null && point) {
      this.hooks.onHit(p.shooter, p.id, victim, point, dir.clone(), false)
      this.kill(this.shots.indexOf(p))
      return
    }
    p.pos.addScaledVector(dir, reach)
    p.quench += reach
    if (hit || p.quench >= QUENCH_LENGTH) this.kill(this.shots.indexOf(p))
  }

  /**
   * Plasma Thunder goes off at `at` (thunderRules.ts). Contact and fuse are only ever found by
   * the client that judges the vehicle caught, and an end belongs to the shooter's client (the
   * host for a bot's shot): that client bursts at once and reports it to the room. Any other
   * client stops the bolt there and waits for the room's word on where it burst (detonated);
   * with none within END_WAIT seconds (the shooter left), it bursts there without a push.
   */
  private detonate(p: Projectile, at: THREE.Vector3, normal: THREE.Vector3, cause: ThunderCause, victim?: number): void {
    const key = `${p.shooter}:${p.id}`
    this.kill(this.shots.indexOf(p))
    if (this.burstKeys.has(key)) return
    const mine = cause !== 'end' || (this.hooks.ownsShot?.(p.shooter) ?? true)
    if (!mine) { this.waiting.set(key, { shooter: p.shooter, shot: p.id, at: at.clone(), normal: normal.clone(), until: this.game.time + END_WAIT }); return }
    this.hooks.onDetonate?.(p.shooter, p.id, cause, at, victim)
    this.burst(p.shooter, p.id, at, normal, cause, true)
  }

  /** The room says where Plasma Thunder shot `shot` from `shooter` went off: burst there, once. */
  detonated(shooter: number, shot: number, at: THREE.Vector3, cause: ThunderCause): void {
    const key = `${shooter}:${shot}`
    const i = this.shots.findIndex(s => s.shooter === shooter && s.id === shot)
    if (i >= 0) this.kill(i)
    const waited = this.waiting.get(key)
    this.waiting.delete(key)
    if (this.burstKeys.has(key)) return
    // Never a burst clearly under water or lava (a report from a client older than the rule):
    // tested against the liquid at rest, with room for any wave, so every client agrees.
    const terrain = this.hooks.terrain?.() as (ImpactTerrain & { liquidLevelAt?(x: number, z: number): number }) | undefined
    const rest = terrain?.liquidLevelAt?.(at.x, at.z) ?? terrain?.liquidHeightAt?.(at.x, at.z) ?? -Infinity
    if (!burstKept([at.x, at.y, at.z], rest)) return
    this.burst(shooter, shot, at, waited?.normal ?? UP_NORMAL, cause, true)
  }

  /** The look of a detonation (impact, ring, firework, flare) and, if `push`, its push. Once per shot. */
  private burst(shooter: number, shot: number, at: THREE.Vector3, normal: THREE.Vector3, cause: ThunderCause, push: boolean): void {
    const key = `${shooter}:${shot}`
    if (this.burstKeys.has(key)) return
    this.burstKeys.add(key)
    if (this.burstKeys.size > 256) this.burstKeys.delete(this.burstKeys.values().next().value as string)
    const exteriorGround = this.hooks.terrain?.()?.heightAt?.(at.x, at.z) ?? -Infinity
    const underRoof = Number.isFinite(exteriorGround) && at.y < exteriorGround - 2
    let ground = exteriorGround
    let ceilingBlocked = false
    if (underRoof && typeof this.game.world?.castRay === 'function') {
      // Inside a #705 cavern or under a stacked crossing: sample the real 3D floor and ceiling
      // so Plasma Thunder neither launches its star shell through solid rock nor projects
      // GroundGlow onto the exterior mountain peak overhead.
      const ro = this.ray.origin, rd = this.ray.dir
      // Step slightly off the hit surface along its normal so wall hits probe the open cavern
      // volume rather than returning toi = 0 inside the vertical wall collider.
      const px = at.x + normal.x * 0.25
      const py = at.y + Math.max(0, normal.y) * 0.25 + 0.25
      const pz = at.z + normal.z * 0.25
      ro.x = px; ro.y = py; ro.z = pz
      rd.x = 0; rd.y = -1; rd.z = 0
      const down = this.game.world.castRay(
        this.ray, 18, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        groups(GROUP_ALL, GROUP_TERRAIN),
      )
      ground = down ? py - down.timeOfImpact : -Infinity
      rd.y = 1
      const flareReach = Math.max(4, thunderFlareHeight.value + 4)
      const up = this.game.world.castRay(
        this.ray, flareReach, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        groups(GROUP_ALL, GROUP_TERRAIN),
      )
      ceilingBlocked = Boolean(up)
    }
    // In the air (a fuse, a vehicle, old age) it leaves sparks but no scorch.
    const inAir = cause !== 'end' || !Number.isFinite(ground) || at.y - ground > 2
    this.impact(shooter, shot, at, normal, true, inAir, normal.clone().negate())
    if (push) this.hooks.onImpact?.(at, true, 1)
    // On the ground, a star shell climbs before it bursts: a flare seen across the world.
    const climb = !ceilingBlocked && cause === 'end' && Number.isFinite(ground) && at.y - ground < 6 ? thunderFlareHeight.value : 0
    const colors = this.hooks.colorsOf?.(shooter) ?? [RED_FALLBACK, GOLD_FALLBACK] as const
    const terrain = this.hooks.terrain?.()
    this.fireworks.burst({
      at,
      climb,
      ground,
      colors,
      seed: fireworkSeed(shooter, shot),
      heightAt: !underRoof && terrain?.heightAt ? (x, z) => terrain.heightAt!(x, z) : undefined,
    })
    this.hooks.onBurst?.(shooter, at.clone().setY(at.y + climb), cause, climb > 0 ? CLIMB_SECONDS : 0)
  }

  /**
   * Big Red's width: rays parallel to the centre line, around it, that see only vehicles this
   * client judges, up to `reach` along the path. The nearest such vehicle, if any.
   */
  private wideCatch(p: Projectile, dir: THREE.Vector3, reach: number, shooterBody?: RAPIER.RigidBody): { victim: number; point: THREE.Vector3 } | null {
    const r = bigRedRadius.value
    if (!(r > 0) || !(reach > 0)) return null
    const side = this.wideSide.crossVectors(dir, Math.abs(dir.y) > 0.9 ? this.wideAxisX : this.wideAxisY).normalize()
    const up = this.wideUp.crossVectors(side, dir).normalize()
    const o = this.wideOrigin
    const ro = this.ray.origin, rd = this.ray.dir
    rd.x = dir.x; rd.y = dir.y; rd.z = dir.z
    this.rayShooter = p.shooter
    this.rayShooterHandle = shooterBody ? shooterBody.handle : -1
    let best: { victim: number; point: THREE.Vector3; toi: number } | null = null
    for (let i = 0; i < RED_RING.length; i++) {
      const a = RED_RING[i][0], b = RED_RING[i][1]
      o.copy(p.pos).addScaledVector(side, a * r).addScaledVector(up, b * r)
      ro.x = o.x; ro.y = o.y; ro.z = o.z
      const hit = this.game.world.castRay(
        this.ray, reach, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID),
        undefined, shooterBody,
        this.wideFilter,
      )
      if (!hit || (best && hit.timeOfImpact >= best.toi)) continue
      const victim = this.hooks.judgedId(hit.collider.parent()!.handle)!
      if (best) {
        best.victim = victim; best.toi = hit.timeOfImpact
        best.point.copy(o).addScaledVector(dir, hit.timeOfImpact)
      } else {
        best = { victim, toi: hit.timeOfImpact, point: o.clone().addScaledVector(dir, hit.timeOfImpact) }
      }
    }
    return best
  }

  /**
   * How far `at` is inside the local player's headlight beam, 0 to 1, from the chase camera that
   * sits behind the car and looks where it does: full within about 18 degrees of straight ahead
   * and 30 m, easing to nothing by 28 degrees and 45 m, so a hit at the beam's edge never flicks
   * its ring's edge on or off.
   */
  private inBeam(at: THREE.Vector3): number {
    const cam = this.game.camera
    if (!cam) return 0
    const to = this.look.subVectors(at, cam.position), distance = to.length()
    if (distance < 1e-3) return 1
    const ahead = to.dot(cam.getWorldDirection(this.axis)) / distance
    const ta = Math.min(1, Math.max(0, (ahead - COS_BEAM_OUTER) * INV_BEAM_ANGLE))
    const td = Math.min(1, Math.max(0, (distance - 30) * INV_BEAM_DIST))
    return (ta * ta * (3 - 2 * ta)) * (1 - td * td * (3 - 2 * td))
  }

  private lookShot = 0
  /** Draw a hit's look with no shot behind it and no push, for the in-game performance check: Tag, or Thunder when `red`. */
  showImpact(at: THREE.Vector3, normal: THREE.Vector3, red: boolean, onVehicle: boolean): void {
    this.impact(-1, ++this.lookShot, at, normal, red, onVehicle, undefined, false)
  }

  /**
   * The look of where a shot ended, once per shot. `onVehicle` for a vehicle (or anything else
   * that moves); `dir` the shot's own direction where known, else straight into the surface.
   */
  private impact(shooter: number, shot: number, at: THREE.Vector3, normal?: THREE.Vector3, red = false, onVehicle = false, dir?: THREE.Vector3, push = true): void {
    // Under water a shot ends in a soft bloom that pushes nothing (#733), however it got there.
    if (this.inWater(at.x, at.y, at.z)) { this.softImpact(shooter, shot, at, red, false); return }
    const key = `${shooter}:${shot}`
    if (this.impacted.has(key)) return
    this.impacted.add(key)
    if (this.impacted.size > 256) this.impacted.delete(this.impacted.values().next().value as string)
    emitDisturbance(at.x, at.y, at.z, 1.5, shooter, DISTURBANCE_LASER)
    const n = normal ?? new THREE.Vector3(0, 1, 0)
    this.fx.impact(at, n, dir ?? n.clone().negate(), onVehicle, red ? RED_IMPACT : TAG_IMPACT, red)
    // A shock ring: Thunder's the size of its push; Plasma Tag's small and quick, which is what
    // reads at a distance.
    // Thunder's is its push's reach (14 m by default: already large on screen at 40 m), so it
    // keeps that size; on a vehicle (or in the air) it is drawn brighter, to read by day.
    const beam = this.inBeam(at)
    if (red) this.pulses.emit(at, n, { radius: Math.max(1.5, thunderBlastRadius.value), seconds: 0.9, color: onVehicle ? RED_HIT_SHOCK : RED_SHOCK, beam })
    else {
      // Tag's grows with distance from the camera like the flash (from 12 m, up to 2.5 times),
      // or at 20 m it is a few pixels across and reads as nothing.
      const distance = this.game.camera.position.distanceTo(at), far = Math.min(2.5, Math.max(1, distance / 12))
      // On a vehicle: brighter, a little longer, and never smaller on screen than a set share of
      // its height (the band reaches about a third of the screen's height across, about half
      // of that a tenth of a second in, as it races out).
      this.pulses.emit(at, n, { radius: Math.max(2.2 * far, onVehicle ? viewHeight(this.game.camera, distance) * 0.23 : 0), seconds: onVehicle ? 0.55 : 0.42, color: onVehicle ? TAG_HIT_SHOCK : TAG_SHOCK, beam })
    }
    // Plasma Thunder's push comes with its burst (burst), once, where the room says.
    if (!red && push) this.hooks.onImpact?.(at, red)
  }

  // ---- Under water (#733): slow soft puffs that shove nothing --------------------------------

  /** Whether `x, y, z` is under water (not lava), by the shared wave height every client reads. */
  private inWater(x: number, y: number, z: number): boolean {
    const level = this.liquidLevel()
    if (!level) return false
    const l = level(x, z)
    return Number.isFinite(l) && y < l && this.liquidKind(x, z) !== 'lava'
  }

  private liquidKind(x: number, z: number): 'lava' | 'water' | null {
    return this.hooks.terrain?.()?.liquidKindAt?.(x, z) ?? 'water'
  }

  private waterSpeedOf(red: boolean): number {
    return Math.max(0.1, red ? bigRedWaterSpeed.value : laserWaterSpeed.value)
  }

  /**
   * A shot goes into water `reach` metres along `dir`: it slows to its underwater speed there and
   * flies on as a puff. No splash: a faint ring of light on the surface where it went in.
   */
  private enterWater(p: Projectile, dir: THREE.Vector3, reach: number): void {
    p.pos.set(p.pos.x + dir.x * reach, p.pos.y + dir.y * reach, p.pos.z + dir.z * reach)
    p.under = true
    p.tied = false
    p.puffAge = 0
    p.wetStart = p.wetRun
    p.vel.copy(dir).multiplyScalar(this.waterSpeedOf(p.red))
    this.surfaceRing(p.pos, p.red)
    emitDisturbance(p.pos.x, p.pos.y, p.pos.z, 1.5, p.shooter, DISTURBANCE_LASER)
  }

  /**
   * One step of a puff under water, at its slow speed and with no drop. A vehicle it meets is
   * tagged (soft: no shove, and Thunder never goes off under water); anything else it meets ends
   * it in a soft bloom. It picks up its air speed where it leaves the water, and fades away once
   * it has run `laser.waterRange` metres under the surface.
   */
  private stepUnder(p: Projectile, dt: number): void {
    const dir = this.tmp.copy(p.vel)
    if (dir.lengthSq() < 1e-12) dir.set(0, 0, -1)
    dir.normalize()
    const speed = this.waterSpeedOf(p.red)
    p.vel.copy(dir).multiplyScalar(speed)
    const dist = speed * dt
    const level = this.liquidLevel()
    let upAt = Infinity
    if (!level) upAt = 0
    else {
      this.stepFrom[0] = p.pos.x; this.stepFrom[1] = p.pos.y; this.stepFrom[2] = p.pos.z
      this.stepTo[0] = p.pos.x + dir.x * dist; this.stepTo[1] = p.pos.y + dir.y * dist; this.stepTo[2] = p.pos.z + dir.z * dist
      const t = surfacedAt(this.stepFrom, this.stepTo, level)
      if (t !== null) upAt = t * dist
    }
    const reach = Math.max(0, Math.min(dist, upAt, laserWaterRange.value - p.wetRun))
    const ro = this.ray.origin, rd = this.ray.dir
    ro.x = p.pos.x; ro.y = p.pos.y; ro.z = p.pos.z
    rd.x = dir.x; rd.y = dir.y; rd.z = dir.z
    const shooterBody = this.hooks.bodyOf(p.shooter)
    this.rayShooter = p.shooter
    this.rayShooterHandle = shooterBody ? shooterBody.handle : -1
    const hit = reach > 0 ? this.game.world.castRayAndGetNormal(
      this.ray, reach, true, undefined, groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID),
      undefined, shooterBody, this.rayFilter,
    ) : null
    const parent = hit?.collider.parent()
    let victim = parent ? this.hooks.judgedId(parent.handle) : null
    let point = hit ? new THREE.Vector3(p.pos.x + dir.x * hit.timeOfImpact, p.pos.y + dir.y * hit.timeOfImpact, p.pos.z + dir.z * hit.timeOfImpact) : null
    if (victim === null && p.red) {
      const wide = this.wideCatch(p, dir, hit ? hit.timeOfImpact : reach, shooterBody)
      if (wide) { victim = wide.victim; point = wide.point }
    }
    if (victim !== null && point) {
      // Tagged, as a tag beam's hit tags: Thunder's shove and burst never happen under water.
      this.hooks.onHit(p.shooter, p.id, victim, point, dir.clone(), false, true)
      this.softImpact(p.shooter, p.id, point, p.red, false)
      this.kill(this.shots.indexOf(p))
      return
    }
    if (hit && point) {
      this.softImpact(p.shooter, p.id, point, p.red, false)
      this.kill(this.shots.indexOf(p))
      return
    }
    p.pos.addScaledVector(dir, reach)
    p.wetRun += reach
    if (upAt <= dist && reach >= upAt) {
      // Out of the water: a beam again, at its air speed, with its air rules from here on.
      p.under = false
      p.airRun = 0
      p.launchPivot = undefined
      p.vel.copy(dir).multiplyScalar(p.red ? bigRedSpeed.value : laserSpeed.value)
      this.surfaceRing(p.pos, p.red)
      return
    }
    if (p.wetRun >= laserWaterRange.value - 1e-6) {
      this.softImpact(p.shooter, p.id, p.pos.clone(), p.red, true)
      this.kill(this.shots.indexOf(p))
    }
  }

  private readonly ringColour = new THREE.Color()
  /** A faint ring of light where a shot crosses the water's surface, either way. */
  private surfaceRing(at: THREE.Vector3, red: boolean): void {
    const k = waterSurfaceRing.value
    if (!(k > 0)) return
    this.ringColour.copy(red ? RED_SHOCK : TAG_SHOCK).multiplyScalar(k)
    this.pulses.emit(at, UP_NORMAL, { radius: red ? 2.6 : 1.6, seconds: 0.8, color: this.ringColour, darkEdge: false })
  }

  /**
   * Where a shot ends under water: a soft bloom of its own light and a few motes drifting up. No
   * flash, sparks, debris, scorch, ring or push. `faded` for one that ran out of reach: smaller.
   */
  private softImpact(shooter: number, shot: number, at: THREE.Vector3, red: boolean, faded: boolean): void {
    const key = `${shooter}:${shot}`
    if (this.impacted.has(key)) return
    this.impacted.add(key)
    if (this.impacted.size > 256) this.impacted.delete(this.impacted.values().next().value as string)
    emitDisturbance(at.x, at.y, at.z, 1.5, shooter, DISTURBANCE_LASER)
    const rgb = red ? RED_HALO_RGB : HALO_RGB
    const k = red ? RED_PUFF : 1
    const glow = waterPuffGlow.value * this.dimNow()
    const size = waterImpactSize.value * k * (faded ? 0.5 : 1)
    if (size > 0) this.addMote(at, size, BLOOM_SECONDS, rgb, glow * (faded ? 0.6 : 1), true, 0, 0.05, 0)
    const life = waterImpactMoteLife.value
    if (faded || !(life > 0)) return
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2, s = 0.25 + Math.random() * 0.35
      this.addMote(at, waterPuffSize.value * k * 0.45, life, rgb, glow * 0.7, false, Math.cos(a) * s, 0.12 + Math.random() * 0.2, Math.sin(a) * s)
    }
  }

  /** The exposure dim the beam colours use now (update keeps it). */
  private dimNow(): number {
    return Number.isFinite(this.lastDim) ? this.lastDim : hotExposureDim(this.game.renderer.toneMappingExposure)
  }

  /** Draw the continuous comet instead of the air beam. */
  private placeComet(p: Projectile, dt: number, alpha: number): void {
    p.drawn = false
    if (!p.comet) {
      p.comet = this.cometLook.createMesh()
      registerAcrossWater(p.comet, 'below')
      this.game.scene.add(p.comet)
    }
    p.puffAge += dt
    const at = this.tmp.lerpVectors(p.prev, p.pos, alpha)
    const axis = this.axis.copy(p.vel).normalize()
    const leg = p.wetRun - p.wetStart
    // Interpolation can still point to the air segment on the frame the shot enters.
    const lag = Math.min(leg, at.distanceTo(p.pos))
    at.copy(p.pos).addScaledVector(axis, -lag)
    const k = p.red ? RED_PUFF : 1
    const grow = Math.min(1, 0.35 + p.puffAge / 0.25)
    const breathe = 1 + 0.1 * Math.sin(p.puffAge * 7 + p.id)
    const size = waterPuffSize.value * k * grow * breathe
    const range = laserWaterRange.value
    const fade = 1 - THREE.MathUtils.smoothstep(p.wetRun, range - 4, range)
    const rgb = p.red ? RED_HALO_RGB : HALO_RGB
    const glow = waterPuffGlow.value * this.dimNow() * fade
    const comet = p.comet
    comet.position.copy(at)
    comet.quaternion.setFromUnitVectors(this.up, axis)
    // Begin as a compact glow, then extend the tail as the submerged path grows.
    const tail = Math.min(waterCometLength.value * k, Math.max(size, leg - lag))
    this.cometLook.setSize(comet, size, tail)
    comet.visible = size > 0 && glow > 0
    ;(comet.userData.glowColor as THREE.Color).setRGB(rgb[0] * glow, rgb[1] * glow, rgb[2] * glow)
    const terrain = this.hooks.terrain?.()
    const level = terrain?.liquidHeightAt?.(at.x, at.z)
    const sea = terrain?.liquidBodyAt?.(at.x, at.z)?.kind !== 'inland'
    ;(comet.userData.cometSurface as THREE.Vector2).set(level !== undefined && Number.isFinite(level) ? level : 1e6, Number(sea))
  }

  private dropComet(p: Projectile): void {
    const comet = p.comet
    if (!comet) return
    unregisterAcrossWater(comet)
    this.game.scene.remove(comet)
    retire(comet)
    p.comet = undefined
  }

  private readonly motes: Mote[] = []
  private addMote(at: THREE.Vector3, size: number, life: number, rgb: readonly [number, number, number], strength: number, bloom: boolean, vx: number, vy: number, vz: number): void {
    if (!(size > 0) || !(life > 0) || !(strength > 0)) return
    if (this.motes.length >= MAX_MOTES) this.dropMote(0)
    const color = new THREE.Color()
    const mesh = new THREE.Mesh(this.glowGeo, this.glowMat)
    mesh.renderOrder = 1
    mesh.userData.rigidCurveRoot = true
    mesh.userData.glowColor = color
    mesh.position.copy(at)
    mesh.scale.setScalar(1e-3)
    registerAcrossWater(mesh, 'auto')
    this.game.scene.add(mesh)
    this.motes.push({ mesh, age: 0, life, size, bloom, base: new THREE.Color(rgb[0] * strength, rgb[1] * strength, rgb[2] * strength), color, vx, vy, vz })
  }

  private updateMotes(dt: number): void {
    for (let i = this.motes.length - 1; i >= 0; i--) {
      const m = this.motes[i]
      m.age += dt
      const t = m.age / m.life
      if (t >= 1) { this.dropMote(i); continue }
      const r = m.bloom ? m.size * Math.sin(Math.PI * Math.min(1, Math.sqrt(t) * 0.9 + 0.1)) : m.size * (1 - 0.5 * t)
      const f = m.bloom ? 1 - t : (1 - t) * Math.sqrt(1 - t)
      m.mesh.scale.setScalar(Math.max(1e-3, r))
      m.color.copy(m.base).multiplyScalar(f)
      m.mesh.position.x += m.vx * dt; m.mesh.position.y += m.vy * dt; m.mesh.position.z += m.vz * dt
    }
  }

  private dropMote(i: number): void {
    const m = this.motes[i]
    unregisterAcrossWater(m.mesh)
    this.game.scene.remove(m.mesh)
    retire(m.mesh)
    this.motes.splice(i, 1)
  }

  /** Impact motes drawn now, for checks. */
  get moteCount(): number { return this.motes.length }

  /** Whether a shot is flying as a puff under water, and its velocity, for checks. Null when gone. */
  shotState(shooter: number, shot: number): { under: boolean; pos: THREE.Vector3; vel: THREE.Vector3 } | null {
    const p = this.shots.find((s) => s.shooter === shooter && s.id === shot)
    return p ? { under: p.under, pos: p.pos.clone(), vel: p.vel.clone() } : null
  }

  private kill(i: number): void {
    if (i < 0) return
    const shot = this.shots[i]
    this.dropComet(shot)
    this.shots.splice(i, 1)
  }
}
