/** Cache each real player vehicle so repeat switches retain their compiled GPU programs. */
import * as THREE from 'three/webgpu'
import { recordEntryWarmIssue } from '../core/diagnostics'
import { vehiclePartsWait, wantVehicle } from '../core/lateVehicleParts'
import { longFrames } from '../core/longFrames'
import { breathe, hurry, workBesideMotion } from '../core/sliced'
import type { CoveredWarm, Game } from '../core/Game'
import { KEEP_SPECIAL_ON_EXIT } from '../core/Input'
import { coverPose } from '../core/coveredFleet'
import { needsVehicleModel } from './available'
import type { Terrain } from '../world/Terrain'
import { attachVehicleEffects } from './effects'
import { HeadlightSpot } from './effects/headlightSpot'
import { canonicalVehicleKind, createVehicle, ensureVehicleLoaded, ensureVehiclesLoaded, getReyTransferHelpers, isVehicleAvailable, isVehicleLoaded, isVehicleSelectable, type VehicleKind } from './index'
import { resolveVehicleConfig } from './configs'
import { CYBER_CONFIG, CYBER_REST_HEIGHT, LEVIATHAN_REST_HEIGHT } from './cyber/params'
import { TRACK_POD_LIFT } from './trackPod'
import type { PlayerSlot } from './PlayerSlot'
import { REST_HEIGHT, type Vehicle } from './Vehicle'
import { drawPlayerVehicleWarm } from './PlayerVehicleWarm'
import { hoverSubMode } from '../../shared/previewParams'
import type { Omega } from './omega/Omega'
import type { Rey } from './rey/Rey'
import type { OmegaTransfer, ParkedOmega } from './rey/omegaTransfer'
import { seabedFloor, type Materialize } from './effects/Materialize'
import { unseenBodiesPending, unseenBodiesSettled } from './unseenBody'

const isRey = (vehicle: Vehicle): vehicle is Rey => vehicle.kind === 'rey'
const isOmega = (vehicle: Vehicle): vehicle is Omega => vehicle.kind === 'omega'

export { seabedFloor }

/** Metres of air left under the new vehicle's resting height when it has to be lifted clear. */
export const SWAP_CLEARANCE = 0.3

/** Where and how the old vehicle was moving when the player switched. */
export interface SwapPose {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number; w: number }
  linvel: { x: number; y: number; z: number }
  angvel: { x: number; y: number; z: number }
}

/** Where the new vehicle starts and how it is moving. */
export interface SwapPlacement {
  position: THREE.Vector3
  heading: number
  linvel: THREE.Vector3
  angvel: THREE.Vector3
  /** Metres the vehicle was raised to clear the ground or liquid (0 when it stayed put). */
  lift: number
}

const finite = (n: number) => (Number.isFinite(n) ? n : 0)

/**
 * The placement rule for a switch, the owner's of 16 November 2026: "switch at their current
 * location, velocity, etc., rather than dropping back into the home point".
 *
 *  - Same place. Raised only as far as the new body needs to clear the ground or the liquid
 *    surface under it (its resting height plus SWAP_CLEARANCE), never lowered: a switch in
 *    mid-air stays in mid-air and falls from there; one inside lava comes out on top. Under
 *    water it stays under water (the owner on v26.11.3006, issue 81: "If I'm on the seafloor
 *    and I switch from a buggy to the jet, the jet should materialize on the seafloor, not at
 *    the surface of the ocean"): the bed is its floor there (seabedFloor).
 *  - Same heading, level. The nose's heading carries over; pitch and roll do not, so a switch
 *    while upside down or tumbling comes out the right way up, and a differently shaped body
 *    is never rotated into the ground.
 *  - Same velocity. All of it, except that a lifted vehicle does not keep sinking into what it
 *    was lifted out of. Of the spin only the yaw rate carries; the rest belonged to a pose
 *    that was just levelled.
 */
function cacheKey(kind: VehicleKind, config = 0): string {
  const key = canonicalVehicleKind(kind)
  const cfg = resolveVehicleConfig(key, config)
  return cfg ? `${key}:${cfg}` : key
}

// Pure-data Omega build rest heights matching omegaBody.ts + omegaChassis.ts + omegaWheels.ts
// without statically importing Omega's 3D body or wheel geometry into startup.
const OMEGA_GROUND_Y = -0.95
const OMEGA_WHEEL_RADIUS = 0.47
const OMEGA_POD_RADIUS = 0.49
const OMEGA_BUILD_REST = [
  { lift: 0.06, radius: OMEGA_WHEEL_RADIUS * 1.0 },
  { lift: 0.26, radius: OMEGA_WHEEL_RADIUS * 1.45 },
  { lift: TRACK_POD_LIFT, radius: OMEGA_POD_RADIUS * 1.0 },
  { lift: 0.10, radius: OMEGA_WHEEL_RADIUS * 1.08 },
] as const

function swapRestHeight(kind: string, config = 0): number {
  const key = canonicalVehicleKind(kind)
  if (key === 'cyber') {
    const resolved = resolveVehicleConfig('cyber', config, { includeLabOnly: true })
    if (resolved === CYBER_CONFIG.knobby) return CYBER_REST_HEIGHT + 0.14 + 0.45 * 0.17
    if (resolved === CYBER_CONFIG.tracks) return CYBER_REST_HEIGHT + 0.125 + TRACK_POD_LIFT
    if (resolved === CYBER_CONFIG.leviathan) return LEVIATHAN_REST_HEIGHT
    return CYBER_REST_HEIGHT
  }
  if (key === 'omega') {
    const resolved = resolveVehicleConfig('omega', config, { includeLabOnly: true })
    const b = OMEGA_BUILD_REST[resolved] ?? OMEGA_BUILD_REST[0]
    return -(OMEGA_GROUND_Y + OMEGA_WHEEL_RADIUS - b.lift) + b.radius
  }
  return REST_HEIGHT[key] ?? 0.7
}

export function swapPlacement(pose: SwapPose, kind: string, terrain: Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'liquidKindAt' | 'supportBelow' | 'floeTopAt'>, config = 0): SwapPlacement {
  const t = pose.position, r = pose.rotation
  // Heading from the nose projected on the ground; from the roof when the nose points
  // straight up or down. The same rule as Vehicle.uprightRescue.
  let fx = -2 * (r.w * r.y + r.x * r.z)
  let fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
  if (fx * fx + fz * fz < 0.01) {
    fx = 2 * (r.w * r.z - r.x * r.y)
    fz = -2 * (r.y * r.z + r.w * r.x)
  }
  const heading = Math.atan2(-fx, -fz)
  const x = finite(t.x), z = finite(t.z)
  const surface = seabedFloor(terrain, x, z, t.y)
  const floor = surface + swapRestHeight(kind, config) + SWAP_CLEARANCE
  const y = Number.isFinite(t.y) ? Math.max(t.y, floor) : floor
  const lift = Number.isFinite(t.y) ? y - t.y : 0
  const v = pose.linvel, w = pose.angvel
  return {
    position: new THREE.Vector3(x, y, z),
    heading: Number.isFinite(heading) ? heading : 0,
    linvel: new THREE.Vector3(finite(v.x), lift > 0 ? Math.max(0, finite(v.y)) : finite(v.y), finite(v.z)),
    angvel: new THREE.Vector3(0, finite(w.y), 0),
    lift,
  }
}

export interface PlayerSwapPose extends SwapPose {
  atRest: boolean
}

/** Rey stands upright on a bank. A slight downhill slide counts as a moving
 * swap even with no input, so use foot support to decide when to align. */
function alignWheelSwap(rey: Rey, pose: PlayerSwapPose, terrain: Terrain, position: THREE.Vector3, rotation: THREE.Quaternion): void {
  if (rey.zorbed || rey.isHoverboarding || rey.isGliding || (!pose.atRest && !rey.wheelsGrounded)) return
  const { x, y, z } = pose.position
  const ground = terrain.heightAt(x, z)
  // normalAt describes the exterior. Keep the original pose on other supports,
  // including a cave floor, a bridge or the surface of a liquid.
  if (!(Math.abs(y - rey.restHeight() - ground) <= .24) || (terrain.liquidHeightAt?.(x, z) ?? -Infinity) > ground
    || (terrain.supportBelow?.(x, y, z) ?? ground) !== ground) return

  // The free space check may have moved the vehicle, or turned the truck round
  // to put its door beside Rey. Align it where it lands, facing that way.
  const up = terrain.normalAt(position.x, position.z, new THREE.Vector3())
  if (!(up.y > .5) || !Number.isFinite(up.x + up.y + up.z)) return
  // Intersect the vertical heading plane with the bank. Projecting the nose
  // onto the slope directly would turn the vehicle on diagonal approaches.
  const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(rotation)
  const right = new THREE.Vector3(-nose.z, 0, nose.x).normalize()
  const back = new THREE.Vector3().crossVectors(right, up).normalize()
  right.crossVectors(up, back)
  rotation.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, back))
}

const hasMotion = ({ x, y, z }: SwapPose['linvel']): boolean => x !== 0 || y !== 0 || z !== 0
/** Outgoing speed (m/s) below which a grounded, quiet vehicle counts as standing on a bank (#1345). */
const STANDING_SWAP_SPEED = 0.75

function quietDriveControls({ x, y, z, w, zorb }: Vehicle['input']): boolean {
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z), Math.abs(w)) < 0.05 && !zorb
}

function shouldHoldStandingSwap(previous: Vehicle, pose: PlayerSwapPose, wasHeld: boolean, enteringTransfer: boolean): boolean {
  if (enteringTransfer) return true
  if (previous.zorbed) return false
  if (isRey(previous) && (previous.isHoverboarding || previous.isGliding)) return false
  const supported = wasHeld || pose.atRest || previous.wheelsGrounded > 0 || previous.standHold || previous.body.isSleeping()
  if (!supported || !quietDriveControls(previous.input)) return false
  const v = pose.linvel
  return v.x * v.x + v.y * v.y + v.z * v.z < STANDING_SWAP_SPEED * STANDING_SWAP_SPEED
}

/** Sample before cancelling a scan, releasing a Zorb, or parking the outgoing rig. */
export function capturePlayerSwap(vehicle: Vehicle, world: Game['world'], held = false): PlayerSwapPose {
  const body = vehicle.body
  const position = { ...body.translation() }, rotation = { ...body.rotation() }
  const linvel = { ...body.linvel() }, angvel = { ...body.angvel() }
  const moving = hasMotion(linvel) || hasMotion(angvel)
  // A zero-velocity frame at an unsupported jump apex is still a moving swap.
  let supported = held || vehicle.wheelsGrounded > 0 || body.isSleeping()
  if (!supported && !moving) {
    for (let i = 0; i < body.numColliders() && !supported; i++) {
      const collider = body.collider(i)
      world.contactPairsWith(collider, other => {
        if (other.parent() === body) return
        world.contactPair(collider, other, manifold => {
          if (manifold.numSolverContacts() > 0 && Math.abs(manifold.normal().y) > 0.25) supported = true
        })
      })
    }
  }
  // Ignore measured suspension residue only after a supported, idle rig has stayed in the
  // same pose for several physics steps. Keep the measured velocities for every moving swap.
  const suspensionResidue = Math.abs(linvel.x) <= 5e-6 && Math.abs(linvel.z) <= 5e-6 && Math.abs(linvel.y) <= 2e-4
    && Math.abs(angvel.x) <= 5e-6 && Math.abs(angvel.y) <= 5e-6 && Math.abs(angvel.z) <= 5e-6
  const atRest = supported && (!moving || (suspensionResidue && vehicle.hasSettledSwapPose(position, rotation)))
  return { position, rotation, linvel, angvel, atRest }
}

interface SwapPresentation {
  /** The outgoing rig was already in an arrival hold when the player selected the new kind. */
  wasHeld: boolean
  materialize?: Pick<Materialize, 'begin' | 'depart' | 'cancel'>
  isHeld(vehicle: Vehicle): boolean
  permitted(): boolean
}

export interface VehicleSwapper {
  /**
   * Put the player in a `kind` vehicle (and optional `config`) where they are now. Returns the
   * vehicle now being driven: a new one, or the current one untouched when it is already that
   * kind and configuration.
   */
  cached(kind: VehicleKind, config?: number): Vehicle | undefined
  /**
   * Build the vehicle parked and start its body on its way. Null when a switch to it can show the
   * finished vehicle now. A false result keeps the current vehicle and allows a fresh attempt.
   */
  prepare(kind: VehicleKind, config?: number): Promise<boolean> | null
  swap(kind: VehicleKind, config?: number, pose?: PlayerSwapPose, presentation?: SwapPresentation): Vehicle
  /** Release cached vehicles and effects. The active vehicle stays with the game. */
  dispose(): void
}

/**
 * `attach` gives a vehicle its effects and returns the disposer; the default is the game's
 * own, with the real headlight a local vehicle gets. The swapper attaches them to the slot's
 * current vehicle straight away, so do not attach effects to the player elsewhere.
 */
export function createVehicleSwapper(
  game: Game,
  terrain: Terrain,
  slot: PlayerSlot,
  attach?: (vehicle: Vehicle) => () => void,
  drawParkedRide?: (root: THREE.Object3D, draw: () => void) => void,
  deferOmegaUntilCovered = false,
): VehicleSwapper {
  const lights = [0,1].map(() => new HeadlightSpot(new THREE.Color(1,.9965517,.875),0,50,Math.PI/6,.45,2))
  const attachEffects = attach ?? ((vehicle: Vehicle) => attachVehicleEffects(game, terrain, vehicle, { local: true, spots: lights }))
  const cache = new Map<string, Vehicle>([[cacheKey(slot.current.kind, slot.current.config), slot.current]])
  let detach = attachEffects(slot.current)
  let disposed = false
  let transfer: { look: OmegaTransfer; presentation: SwapPresentation } | null = null
  let parkedOmega: ParkedOmega | null = null
  let parkedOwner: Rey | Omega | null = null
  const cancelTransfer = () => {
    transfer?.look.cancel()
    transfer = null
  }
  const clearParkedOmega = () => {
    if (parkedOwner) {
      parkedOwner.onBoardingReset = undefined
      if (isRey(parkedOwner)) parkedOwner.onParkedShift = undefined
    }
    parkedOwner = null
    parkedOmega?.dispose()
    parkedOmega = null
  }
  const clearAllParked = () => {
    cancelTransfer()
    clearParkedOmega()
  }
  const offRegenerate = terrain.onRegenerate?.(() => {
    if (terrain.regeneratedByReshape?.()) {
      if (parkedOmega && !parkedOmega.supported()) clearAllParked()
      return
    }
    clearAllParked()
  })
  // Read live from isVehicleSelectable so cold entry warms Cyber and Omega for every player while the
  // truck setting is enabled (#450), skips admin-only Rey for non-admins, and still warms it for
  // authenticated creator sessions; a remote admin's Rey renders via isVehicleAvailable (#151).
  const entryWarmKinds = () => (['jet', 'hovercraft', 'tank', 'cyber', 'omega', 'rey', 'buggy'] as const)
    .filter(kind => !(deferOmegaUntilCovered && kind === 'omega') && isVehicleSelectable(kind))
  const warmStats = {
    pending: true, current: null as string | null, get active() { return slot.current },
  }
  game.scene.userData.playerVehicleCache = warmStats
  let warming: Promise<void> | null = null
  /** The parked fleet being made under the cover, one vehicle per turn. */
  let building: Promise<void> | null = null
  let treadsWarmed = false

  const entryWarmEntries = (): { kind: VehicleKind; config: number }[] => {
    // Warm the active morph first, and only config 0 per kind (plus the player's own active config
    // if non-zero). Alternate in-game configs (Baja/Behemoth/Leviathan) reuse config 0's exact
    // GPU shaders and materials, so no parked copy of each is built and drawn here. A body that
    // arrives from a file (an Omega alternate is about 87 KiB) is still awaited under this cover
    // for every vehicle already in the room (unseenBodiesSettled below), and a later switch or
    // newcomer waits for its body out of sight (prepare, net/arrivals.ts, #1025).
    const kinds = entryWarmKinds()
    const activeKind = canonicalVehicleKind(slot.current.kind)
    const order = activeKind === 'hovercraft' && kinds.includes('hovercraft')
      ? ['hovercraft' as const, ...kinds.filter(kind => kind !== 'hovercraft')]
      : kinds
    const entries: { kind: VehicleKind; config: number }[] = []
    if (slot.current.config !== 0 && isVehicleAvailable(activeKind)) {
      entries.push({ kind: activeKind, config: slot.current.config })
    }
    for (const kind of order) entries.push({ kind, config: 0 })
    return entries
  }

  /**
   * A truck the player is waiting for is finished without further pauses, and mounts only once it is whole. Only the
   * trucks take these pauses: hurrying for a buggy would build the parked trucks in one go and hold the buggy up.
   */
  const finishNow = (vehicle: Vehicle) => {
    if ((vehicle.kind === 'cyber' || vehicle.kind === 'omega') && !vehicle.bodyReady) hurry(vehicle.waitForCoveredBody())
  }

  const ensureParkedVehicle = (kind: VehicleKind, config: number): Vehicle | undefined => {
    const key = cacheKey(kind, config)
    const existing = cache.get(key)
    if (existing) return existing
    const player = slot.current
    try {
      const vehicle = createVehicle(game, terrain, kind, player.object.position, 0, config)
      vehicle.setParked(true)
      vehicle.isLocal = true
      vehicle.setColors(player.colors.body, player.colors.accent, player.colors.trim, player.colors.skin)
      cache.set(key, vehicle)
      return vehicle
    } catch (error) {
      recordEntryWarmIssue('Player vehicle warm-up failed')
      console.warn('Covered vehicle creation failed', kind, config, error)
      return undefined
    }
  }

  async function warmVehicles(warm: CoveredWarm, includeParkedRide = !!warm.stage): Promise<void> {
    warmStats.pending = true
    try {
      finishNow(slot.current)
      const entries = entryWarmEntries().filter(({ kind }) => !warm.lobby || !needsVehicleModel(kind))
      await ensureVehiclesLoaded(entries.map(({ kind }) => kind))
      if (disposed) return
      // Kick off all missing entry vehicles up front so GLB-backed skins (cyber, omega) fetch and
      // parse concurrently rather than serializing one network request per loop iteration. Each takes a
      // turn of its own: made in one go they held the page, and the cloud over it, for all of them (#866).
      for (const { kind, config } of entries) {
        if (disposed) return
        if (cache.has(cacheKey(kind, config))) continue
        await breathe()
        if (disposed) return
        ensureParkedVehicle(kind, config)
      }
      for (const { kind, config } of entries) {
        if (disposed) return
        const key = cacheKey(kind, config)
        // Keep the lobby's per-mesh slices separate from entry and manual preparation.
        const ride = includeParkedRide && key === 'jet' && cache.get(key) !== slot.current ? drawParkedRide : undefined
        const look = 'player:' + key + (ride ? ':ride' : '')
        if (cache.has(key) && warm.prepared?.(look)) continue
        warmStats.current = key
        const vehicle = ensureParkedVehicle(kind, config)
        if (!vehicle) continue
        if (vehicle.awaitsCoveredBody) {
          const body = vehicle.waitForCoveredBody()
          const ready = await (warm.wait ? warm.wait(body) : body)
          if (vehicle.kind !== 'omega' && !ready) continue
        }
        if (disposed) return
        if (!warm.stage) await warm.yieldFrame(`Warming ${kind}`)
        if (disposed) return
        try {
          const model = vehicle
          coverPose(warm, look, model, draw => {
            if (disposed) return
            // Inside drawCoveredGear, while the gear and plume are visible.
            drawPlayerVehicleWarm(game, slot.current, model, { draw: (kind, root) => {
              if (ride && model !== slot.current && model.isLocal) ride(model.object, () => draw(kind, root, look))
              else draw(kind, root, look)
            } })
          })
        } catch (error) {
          recordEntryWarmIssue('Player vehicle warm-up failed')
          console.warn('Covered vehicle warm draw failed', kind, config, error)
        }
      }
      // Every body in the room, remote players' alternates included, mounts under this cover.
      // Only while covered: in play a held body waits for its own unseen moment, not for this.
      if (!disposed && unseenBodiesPending() > 0 && (game as { worldInView?: boolean }).worldInView !== true) {
        warmStats.current = 'room bodies'
        const bodies = unseenBodiesSettled()
        await (warm.wait ? warm.wait(bodies) : bodies)
      }
    } finally {
      warmStats.current = null
      warmStats.pending = false
    }
  }
  const swapper: VehicleSwapper = {
    cached: (kind, config = 0) => cache.get(cacheKey(kind, config)),
    prepare(kind, config = 0) {
      if (disposed) return Promise.resolve(false)
      const baseKind = canonicalVehicleKind(kind)
      const cfg = resolveVehicleConfig(baseKind, config)
      const finishPrepared = (): Promise<boolean> | null => {
        if (disposed) return Promise.resolve(false)
        const vehicle = ensureParkedVehicle(kind, cfg)
        if (!vehicle) return Promise.resolve(false)
        if (vehicle === slot.current) return null
        const key = cacheKey(kind, cfg)
        // Its own head or panes may still be on their way in the first second of play (gfx.lateShaders, #1477).
        const parts = vehiclePartsWait(baseKind, true)
        if (!vehicle.mountsUnseen || vehicle.bodyReady) return parts && parts.then(() => !disposed && cache.get(key) === vehicle)
        finishNow(vehicle)
        return Promise.all([vehicle.waitForCoveredBody(), parts]).then(([ok]) => {
          if (disposed || cache.get(key) !== vehicle) return false
          if (ok && vehicle.bodyReady) return true
          if (vehicle !== slot.current) {
            cache.delete(key)
            vehicle.dispose()
          }
          return false
        })
      }
      if (!isVehicleLoaded(kind)) {
        return ensureVehicleLoaded(kind).then(() => finishPrepared() ?? !disposed, () => false)
      }
      return finishPrepared()
    },
    swap(kind, config = 0, pose, presentation) {
      if (disposed) throw new Error('Vehicle swapper disposed')
      const previous = slot.current
      // Aliases and retired names all build the buggy: asking for one while driving it is no change.
      const baseKind = canonicalVehicleKind(kind)
      const prevBaseKind = canonicalVehicleKind(previous.kind)
      const cfg = resolveVehicleConfig(baseKind, config)
      const key = cacheKey(kind, cfg)
      if (baseKind === prevBaseKind && cfg === previous.config) return previous
      wantVehicle(baseKind, true)
      const spanStart = longFrames.start()
      try {
        longFrames.event('vehicle.swap')
        pose ??= capturePlayerSwap(previous, game.world)
        const wasStanding = shouldHoldStandingSwap(previous, pose, Boolean(presentation?.wasHeld), false)
        const reyTransfer = getReyTransferHelpers()
        const transferPair = (isRey(previous) && baseKind === 'omega') || (isOmega(previous) && baseKind === 'rey')
        let animateTransfer = Boolean(reyTransfer && transferPair && presentation?.permitted()
          && reyTransfer.canTransfer(pose, previous, terrain, presentation.wasHeld))
        // The regular placement rule still supplies the floor and heading for the resting scan.
        const place = swapPlacement(pose, baseKind, terrain, cfg)
        const position = place.position
        if (!pose.atRest && Number.isFinite(pose.position.y)) {
          position.y = wasStanding ? Math.max(pose.position.y, place.position.y - SWAP_CLEARANCE) : pose.position.y
        }
        const { x, y, z, w } = pose.rotation
        const rotation = new THREE.Quaternion(finite(x), finite(y), finite(z), Number.isFinite(w) ? w : 1).normalize()
        const next = cache.get(key) ?? createVehicle(game, terrain, kind, position, place.heading, cfg)
        cache.set(key, next)
        finishNow(next)
        const effect = presentation?.materialize
        let reenter: 'climb' | 'instant' | null = null
        let leaveParkedOmega = false
        if (isRey(previous) && isOmega(next) && parkedOmega && next === parkedOmega.omega && presentation) {
          reenter = parkedOmega.canReenter(pose, terrain.wrapSize ?? 0)
        }
        if (reenter !== null && isRey(previous) && isOmega(next)) {
          position.copy(parkedOmega!.position)
          rotation.copy(parkedOmega!.rotation)
          animateTransfer = Boolean(reenter === 'climb' && animateTransfer && next.craft.sculpted
            && next.craft.level === 0 && !next.underwaterSeal && !previous.isGliding && !previous.isHoverboarding)
        } else if (isRey(previous) && baseKind !== 'rey' && reyTransfer) {
          const climb = !!(animateTransfer && effect && isOmega(next) && next.craft.sculpted
            && next.craft.level === 0 && !next.underwaterSeal && !previous.isGliding && !previous.isHoverboarding)
          const mark = reyTransfer.vehicleSpace(game.world, terrain, previous, next, pose, position, rotation, climb)
          if (!mark) {
            if (next !== parkedOmega?.omega) next.setParked(true)
            return previous
          }
          position.copy(mark.at)
          rotation.copy(mark.facing)
          if (effect) animateTransfer = mark.climb
        } else if (isOmega(previous) && isRey(next) && presentation && !previous.underwaterSeal && reyTransfer) {
          const canExitParked = reyTransfer.canTransfer(pose, previous, terrain, presentation.wasHeld)
          const mark = canExitParked
            ? reyTransfer.vehicleSpace(game.world, terrain, previous, next, pose, position, rotation, true) : null
          if (mark?.climb) {
            position.copy(mark.at)
            leaveParkedOmega = true
            animateTransfer = Boolean(animateTransfer && previous.craft.sculpted && previous.craft.level === 0)
          } else animateTransfer = false
        } else if (isOmega(previous) && isRey(next)) {
          animateTransfer = false
        }
        cancelTransfer()
        if (reenter !== null) {
          const parked = parkedOmega!
          if (parkedOwner) {
            parkedOwner.onBoardingReset = undefined
            if (isRey(parkedOwner)) parkedOwner.onParkedShift = undefined
            parkedOwner = null
          }
          parked.releaseForEntry()
          parkedOmega = null
          next.setParked(false)
          next.snapPose(position, rotation)
          next.object.position.copy(position)
          next.object.quaternion.copy(rotation)
        } else {
          clearParkedOmega()
          if (isRey(previous) && next.getWaterWheels().length > 0) alignWheelSwap(previous, pose, terrain, position, rotation)
          next.teleport(position, place.heading)
          next.setParked(false)
          next.snapPose(position, rotation)
          next.object.position.copy(position)
          next.object.quaternion.copy(rotation)
        }
        next.isLocal = previous.isLocal
        next.id = previous.id
        next.name = previous.name
        next.spawnSlot = previous.spawnSlot
        next.setColors(previous.colors.body, previous.colors.accent, previous.colors.trim, previous.colors.skin)
        next.wind.copy(previous.wind)
        Object.assign(next.input, previous.input)
        if (baseKind !== prevBaseKind || baseKind === 'cyber') {
          // Vehicle-specific Space abilities (Hovercraft Sub, Buggy Wings, Jet Flight, Omega Roof,
          // Cyber thrusters) must not bleed across vehicle kinds, or between Cyber builds (#970), on swap.
          game.input.state.special = false
          next.input.special = false
          KEEP_SPECIAL_ON_EXIT.delete(game.input.state)
          KEEP_SPECIAL_ON_EXIT.delete(next.input)
        }
        if (previous.throttleLatchState !== null) {
          const axis = previous.kind === 'jet' ? 'z' : 'y'
          next.input[axis] = game.input.state[axis]
        }
        const linear = pose.linvel, angular = pose.angvel
        if (reenter !== null) {
          next.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
          next.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
        } else {
          next.body.setLinvel({ x: finite(linear.x), y: finite(linear.y), z: finite(linear.z) }, true)
          next.body.setAngvel({ x: finite(angular.x), y: finite(angular.y), z: finite(angular.z) }, true)
        }
        // The old vehicle's zorb ball goes with it; the zorb toggle is the player's and carries in
        // the input, so the new vehicle grows its own ball if the mode is still on.
        previous.zorb.remove()
        // Preserve interpolation before the camera, including cached vehicle activation.
        game.add(next, previous)
        // Attach first so the shared effect world stays alive even when there are no bots.
        const oldDetach = detach
        detach = attachEffects(next)
        oldDetach()
        try {
          game.input.cancelThrottle?.()
          slot.set(next)
        } finally {
          // Even if a follower fails, the old controller and collider must stop.
          game.remove(previous, false)
          previous.setParked(true)
        }
        if (leaveParkedOmega && isOmega(previous) && isRey(next) && reyTransfer) {
          parkedOmega = new reyTransfer.ParkedOmega(previous, game.world, game.scene, next, terrain)
          parkedOwner = next
          next.onBoardingReset = clearAllParked
          next.onParkedShift = (dx, dz) => parkedOmega?.shiftBy(dx, dz)
          const look = animateTransfer && presentation
            ? reyTransfer.OmegaTransfer.start(game.scene, next, previous, false, terrain, effect, { keepParked: true })
            : null
          if (look) transfer = { look, presentation: presentation! }
          else {
            previous.craft.setDriverDoor(0)
            previous.craft.setTransferDriverHidden(true)
          }
        } else if (reenter !== null && isRey(previous) && isOmega(next) && reyTransfer) {
          const look = reenter === 'climb' && animateTransfer && presentation
            ? reyTransfer.OmegaTransfer.start(game.scene, previous, next, true, terrain, effect, { alreadyParked: true })
            : null
          if (look) {
            transfer = { look, presentation: presentation! }
            parkedOwner = next
            next.onBoardingReset = clearAllParked
          } else {
            next.craft.setDriverDoor(0)
            next.craft.setTransferDriverHidden(false)
          }
        } else if (animateTransfer && presentation && reyTransfer) {
          const look = isRey(previous) && isOmega(next) && !previous.isHoverboarding && !previous.isGliding
            ? reyTransfer.OmegaTransfer.start(game.scene, previous, next, true, terrain, effect)
            : null
          if (look && isOmega(next)) {
            transfer = { look, presentation }
            parkedOwner = next
            next.onBoardingReset = clearAllParked
          }
        }
        next.standHold = wasStanding || Boolean(transfer?.look.entering) || reenter !== null
        // A dismount already has a visible rider, and re-entering a parked Omega reuses it in place.
        if (effect && !leaveParkedOmega && reenter === null && (!transfer || transfer.look.entering)) {
          void effect.begin(next, { swap: transfer || pose.atRest ? 'resting' : 'moving' })
        }
        return next
      } finally {
        longFrames.end('vehicle.swap', spanStart)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      offRegenerate?.()
      clearAllParked()
      delete game.scene.userData.playerVehicleCache
      detach()
      for (const vehicle of cache.values()) if (vehicle !== slot.current) vehicle.dispose()
      cache.clear()
      for (const light of lights) { light.removeFromParent(); light.target.removeFromParent(); light.dispose() }
      detach = () => {}
    },
  }
  const prepareFleet = (warm: CoveredWarm): Promise<void> => {
    if (disposed) return Promise.resolve()
    return warming ??= warmVehicles(warm).finally(() => { warming = null })
  }
  game.add({
    warmInLobby: true,
    update(dt) {
      if (game.isPaused) return
      if (parkedOmega && !parkedOmega.supported()) {
        clearAllParked()
        return
      }
      if (!transfer) return
      const { look, presentation } = transfer
      if (!presentation.permitted()) cancelTransfer()
      else if (look.update(dt, slot.current, presentation.isHeld(look.active))) {
        transfer = null
        if (parkedOwner && !parkedOmega) {
          parkedOwner.onBoardingReset = undefined
          parkedOwner = null
        }
      }
    },
    drawEntrySubmarine(draw: (root: THREE.Object3D) => void) {
      const player = slot.current
      if (hoverSubMode.value) player.drawEntrySubmarine?.(draw)
    },
    drawCoveredMinimal(draw) {
      // An idle buggy can have no sparks during entry. The first live emission
      // must also have a pipeline at Minimal.
      slot.current.drawCoveredMinimal(draw)
    },
    drawCoveredLowFleet(draw) {
      // Nest the synchronous attachment brackets so all parked models share one render.
      let submit = draw
      for (const vehicle of cache.values()) {
        if (vehicle === slot.current && vehicle.kind !== 'hovercraft') continue
        const next = submit
        submit = () => drawPlayerVehicleWarm(game, slot.current, vehicle, { draw: next })
      }
      submit()
    },
    shapeEntryFleet() {
      if (disposed) return
      const kinds = entryWarmKinds(), wanted = (kind: 'cyber' | 'omega') => kinds.includes(kind) && !cache.has(cacheKey(kind, 0))
      const whole = (kind: string) => { performance.mark(`mira:truck shape ${kind}`) }
      workBesideMotion(true)
      if (wanted('cyber')) void import('./cyber/stockBase').then(({ loadCyberShape }) => loadCyberShape(0)).then(() => whole('cyber')).catch(() => {})
      // Only once its files are here: without them it would make its stand-in, in one go. A failed file is left to
      // the truck's own load, which asks again.
      if (wanted('omega')) void import('./omega/stockBase').then(({ downloadOmegaShape, loadOmegaShape }) => downloadOmegaShape(0).then(() => loadOmegaShape(0))).then(() => whole('omega')).catch(() => {})
    },
    prefetchEntryFleet(phase) {
      if (disposed) return
      deferOmegaUntilCovered = false
      workBesideMotion(false)
      const kinds = entryWarmKinds()
      // Only the trucks need a head start for their bodies to load. Let the
      // room join and the ground request go first, then use the turns between
      // world draws for the other constructors. Staging fills any gaps (#1647).
      building ??= (async () => {
        const trucks = ['cyber', 'omega'] as const
        const order = phase === 'world' ? new Set([...trucks, ...kinds]) : trucks
        for (const kind of order) {
          if (!kinds.includes(kind) || cache.has(cacheKey(kind, 0))) continue
          await ensureVehicleLoaded(kind)
          await breathe()
          if (disposed || warming) return
          if (isVehicleSelectable(kind)) ensureParkedVehicle(kind, 0)
        }
      })().finally(() => { building = null })
    },
    async warmCpuDuringBatch(yieldFrame) {
      if (disposed || treadsWarmed) return
      const kinds = entryWarmKinds()
      if (!kinds.includes('cyber') && !kinds.includes('omega')) { treadsWarmed = true; return }
      // The alternate builds' tyre contact points (pure CPU ConvexHull, issue 592), overlapped with async shader compilation.
      const { warmAlternateTreads } = await import('./treadWarm')
      await warmAlternateTreads(kinds, async label => {
        if (disposed) return
        await yieldFrame(label)
      })
      if (!disposed) treadsWarmed = true
    },
    warmEntryFleet: prepareFleet,
    warmCovered: prepareFleet,
    // The parked player vehicles at a manual climb's new level, as at entry: the first switch to
    // one after a level change otherwise built its pipelines in play.
    warmClimbLooks(warm: CoveredWarm): Promise<void> {
      if (disposed) return Promise.resolve()
      // After any warm in flight (the entry's draws at its own level), a fresh pass at this one.
      const run: Promise<void> = (warming ?? Promise.resolve()).catch(() => {})
        // A shading edit can replace the parked Jet's paint while its Ride copies still wear the old tier.
        .then(() => disposed ? undefined : warmVehicles(warm, true))
        .finally(() => { if (warming === run) warming = null })
      warming = run
      return run
    },
    dispose: () => swapper.dispose(),
  }, 'Vehicle cache')
  return swapper
}
