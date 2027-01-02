/**
 * World arch (#993): the arch as the game holds it. One class joins its parts.
 *
 * - Where it stands: `terrain.worldArchSite()` (archLayout.ts), found again on every rebuild of
 *   the ground and when the setting changes.
 * - The monolith: `buildArch` (archMesh.ts), seated at the site, with its colliders.
 * - The far view: `FarView`, in the opening, bending with the monolith. The arch is a door open
 *   both ways, so it is given the opening as the viewer faces it, and which side that is.
 * - The crossing asks for the world on the side the vehicle approaches, and tells
 *   it when the far view should fill the screen and when to hand back to the real world.
 *
 * With `world.arch` off, or on a world with no site, nothing exists: no mesh, no material, no
 * collider, no worker, no render target and no request. Turning the setting off removes it all.
 * This file and what only it needs are not even downloaded until a world has an arch (archSlot.ts).
 *
 * Nothing is built in view. When the world is entered with the setting already on, the stone's
 * one material and the far view's pipelines are made here at the build and warmed by the game's
 * covered precompile (`precompileMeshes`). When a host turns it on in play they are warmed behind
 * the settings veil (`precompileQualityMeshes`). The material and the far view are kept across a
 * rebuild and across a crossing, so the arch compiles nothing on arriving at another world. What
 * that world itself needs is built while the far view fills the screen (holdPipelines.ts).
 */
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import { shaderWorkCount } from '../../core/diagnosticShaders'
import type { Game, System } from '../../core/Game'
import type { HiddenAsk } from '../../core/hiddenAsk'
import { RAPIER } from '../../core/physics'
import { headingOf } from '../../core/worldEntry'
import { showsSky } from '../../fx/post/glowMark'
import { orthonormalPortalFrame } from '../../gear/portal/portalMath'
import type { ArchSeats } from './archSeats'
import { ArchPreviews } from './archPreviews'
import { ARCH_PREPARE_RANGE } from './archTransit'
import { nearestImage, wrapDistance } from '../../../shared/wrap'
import type { Vehicle } from '../../vehicles/Vehicle'
import { setCurveOwner } from '../curve'
import { monumentColliderDesc } from '../terrain/MonumentSystem'
import { AlienSkyMesh } from '../sky/AlienSkyMesh'
import { nightAmount } from '../sky/skyMath'
import type { Terrain } from '../Terrain'
import { liquidsAhead } from '../water/liquidsAhead'
import { qualityProfile, resolvedQualityProfile } from '../../core/quality'
import { ARCH_SHEET_ORDER, FarView, type FarViewOptions, FarWorldQueue } from './FarView'
import { FAR_LAND_SECONDS } from './farHour'
import { FAR_PAINT_PIECES } from './farLayers'
import { archFarRange } from './farViewParams'
import { archSun } from './archClock'
import { archSideOf, inArchDoorway, secondsToArch, seenThroughArch } from './archCrossing'
import { ARCH_DRIVE_SLICE_MS, ARCH_HOLD_SLICE_MS } from './archTransit'
import { archDesignation } from './archGlyphs'
import { type ArchMaterial, createArchMaterial } from './archMaterial'
import { type BuiltArch, buildArch } from './archMesh'
import { seatOnStone } from './archStanding'
import { CarShadow } from './carShadow'
import { ARCH_OPENING_HEIGHT, ARCH_RING_OUTER_RADIUS, type ArchDestination, archFacePose, type ArchLook, type ArchSite, type PortalPose } from './contract'
import { StoneTurn, turnOn, turnShown } from './crossingTurn'
import { CrossingLook, type CrossingPostSource, archCrossingLook } from './crossingLook'
import { DrawnOver } from './drawnOver'
import { HeldScene } from './heldScene'
import { type HoldBackend, HoldPipelines } from './holdPipelines'
import { archDestinations, archLook, worldArch } from './params'
import { RingOver } from './ringOver'
import { UnseenSolids } from './unseenSolids'

/** Seconds the full-screen far view takes to dissolve into the real far world after a crossing. */
const RELEASE_SECONDS = 0.6
/** Seconds after a crossing, and after the last of its world is built, in which what is drawn for the first time may come in a little late instead of stopping the picture. */
const LATE_SECONDS = 3
/** Seconds between looks at the far world's clock while its opening is on screen. */
const SUN_LOOK_SECONDS = 0.25
/** The longest a world's entry waits for the picture in its arch, milliseconds. Past it the opening shows that world's sky and haze, and clears in play. */
const ENTRY_PICTURE_MS = 10_000
/** Seconds the picture is moved on by in each step it is given under the cover, the most it takes of one. */
const ENTRY_PICTURE_STEP = 0.1
/** Those steps, once the far ground is in it: a piece painted in each, and then the land clears of its haze. */
const ENTRY_PICTURE_STEPS = FAR_PAINT_PIECES + Math.ceil(FAR_LAND_SECONDS / ENTRY_PICTURE_STEP)
/** The far sun is moved in the picture when it has turned this far, as a cosine (2 degrees). */
const SUN_STEP = Math.cos(2 * Math.PI / 180)
/**
 * The same for a painted picture in the dead of night (10 degrees). Once the last of the dusk is
 * gone nothing in the picture follows the sun but the slow drift of the starlight, the sun moves
 * three times as fast as by day, and each step paints the picture again. The stars are not in it.
 */
const NIGHT_SUN_STEP = Math.cos(10 * Math.PI / 180)
/**
 * What belongs to the driver's vehicle but hangs in the scene: the lamps every vehicle shares
 * (vehicles/effects) and a Zorb's shell. At a crossing the room's other vehicles and its bots are gone.
 */
const VEHICLE_PARTS: readonly string[] = ['headlamps', 'headlamp-pods', 'vehicle-lamps', 'zorb-shield']
/** How far behind the vehicle the held view lies, metres: past the nose of a long one. Whatever else is nearer it covers anyway. */
const SHEET_GAP = 6

export interface WorldArchOptions {
  game: Game
  post?: FarViewOptions['post'] & CrossingPostSource
  terrain: Terrain
  /** The world the player is on now: its recipe id, its name and its seed. */
  world(): { recipe: string; name: string; seed: number }
  /** The private home world this room's group came from, when there is one (`archHomeWorld`). */
  home?(): ArchDestination | null
  groupRecipe?(): string | undefined
  publicPreviews?(): ArchSeats | undefined
  /** The hour of day a player who crossed to it now would find there. Absent: the hour its recipe opens at. */
  hour?(destination: ArchDestination): number
  /** The player's vehicle now. */
  vehicle?(): Vehicle | undefined
  /** The world is on show and the player has control of it. */
  playing?(): boolean
}

type SitedTerrain = Terrain & { worldArchSite?: () => ArchSite | null; unseen?: UnseenSolids | null }


class FaceLight {
  sun: readonly [number, number, number] | null = null
  site: ArchSite | null = null
  recipe = ''
  next = 0
}

export class WorldArch implements System {
  private readonly game: Game
  private readonly terrain: SitedTerrain
  private arch: BuiltArch | null = null
  private material: ArchMaterial | null = null
  private readonly queue = new FarWorldQueue()
  private view: FarView | null = null
  private other: FarView | null = null
  private colliders: RAPIER.Collider[] = []
  private site: ArchSite | null = null
  /** The opening: the aperture's centre in the world, and the arch's own axes (n out of its front). */
  private aperture: PortalPose | null = null
  /** The opening as the far view is given it: turned about when it is seen from the back, so n points at the viewer. */
  private face: PortalPose | null = null
  /** The side it is seen from: the camera's, and from a crossing to its hand-back the side the driver went in by. */
  private front = true
  private destinations: ArchDestination[] = []
  private readonly publicViews = new Map<string, ArchPreviews>()
  private orbit = ''
  private dirty = true
  /** A crossing is under way and the far ground is not in yet: this world's arch is left as it is. */
  private awaitingGround = false
  private filling = false
  /** The far view is dissolving into the real world after a crossing: its opening stays locked to the camera. */
  private handingBack = false
  /** The vehicle was let go behind the far view: its opening stands where this world's arch does, and the picture follows the camera. */
  private following = false
  /** Whether a driver may be let go behind the far view at all. Off until what is in the picture is also what is solid (#993). */
  letDriveOn = false
  /** The opening's frame in the camera's own space, taken at the crossing, so the view stays put on screen. */
  private readonly lock = new THREE.Matrix4()
  /** The far world's pipelines, while the vehicle is held and for a little after. */
  private hold: HoldPipelines | null = null
  /** Seconds left of that little. */
  private late = 0
  /** What the systems keep hidden, asked for over this crossing's draws; whether that is all of it; and whether the finished world was drawn before. */
  private ask: HiddenAsk | null = null
  private askedAll = false
  private drewWhole = false
  /** What is drawn of the world behind the far view, while the vehicle is held. */
  private stage: HeldScene | null = null
  /** The vehicle's draw order, from a crossing to the end of its dissolve. */
  private over: DrawnOver | null = null
  /** The ring's stone for over the far view, seen from a crossing to the end of its dissolve. */
  private ring: RingOver | null = null
  /** The stone's look on its way to the far world's, and how far it has come: from a crossing until it is there. */
  private turn: StoneTurn | null = null
  private turned = 0
  /** The shade under the vehicle over the far view, for as long, and how much of it is left as that dissolves. */
  private shadow: CarShadow | null = null
  private shade = 0
  /** Optional crossing visual look (development switch `arch.crossingLook`, 0 by default). */
  private crossing: CrossingLook | null = null
  /** Departing world recipe, look index, and recent driving speed cached before a crossing swaps the world. */
  private lastRecipe = ''
  private lastLook = 0
  private lastSpeed = 16
  /** The arch was built since the last physics step: a vehicle may be inside it. */
  private built = false
  /** The far sun the picture was last drawn with, and the far site it was found for. */
  private light = new FaceLight()
  private otherLight = new FaceLight()
  private readonly unsubscribe: (() => void)[] = []
  private disposed = false
  /** What there was to draw with when a player first had control beside an arch (`sayEntry`). Read by the tools too. */
  entryBuilt: { pipelines: number; fragmentShaders: number; characters: number; builds: number } | null = null
  private entered = false
  /** What the last crossing asked for before anybody sees it, and how far its shaders are. For the tools. */
  aheadOfSight: { readonly ask: HiddenAsk; readonly shaders: HoldPipelines['ahead'] } | null = null

  private readonly m4 = new THREE.Matrix4()
  private readonly v = new THREE.Vector3()
  private readonly ax = new THREE.Vector3()
  private readonly ay = new THREE.Vector3()
  private readonly az = new THREE.Vector3()

  constructor(private readonly options: WorldArchOptions) {
    this.game = options.game
    this.terrain = options.terrain
    // Turning the arch on or off rebuilds the ground (ProceduralTerrain), and the listener below
    // builds the arch on it once. Built on the setting's change as well it was built twice at every
    // crossing, the first time on the ground being left.
    const groundFollows = typeof this.terrain.onRegenerate === 'function'
    this.unsubscribe.push(params.onChange((id) => {
      if (id === qualityProfile.def.id && this.view && !this.filling && !this.handingBack) this.game.quality.preparePostChange('Updating the world arch', () => {})
      if (id === archCrossingLook.def.id && this.view && !this.filling && !this.handingBack) this.game.quality.preparePostChange('Updating the crossing look', () => {})
      if (id === archLook.def.id || (id === worldArch.def.id && !groundFollows)) this.dirty = true
    }))
    const off = this.terrain.onRegenerate?.(() => {
      this.awaitingGround = false
      // The trunks of that ground are made next: only those in the picture are solid.
      if (this.filling && this.terrain.unseen) this.terrain.unseen.pictured = this.view?.farPlants ?? null
      // In the same step as the new ground: the old world's colliders must not outlive it.
      this.rebuild()
    })
    if (off) this.unsubscribe.push(off)
    this.rebuild()
  }

  /**
   * Where the arch standing now is, or null when there is none. The terrain's own answer moves
   * with the room's sea level, and the stone only with the next rebuild: what a driver meets is this.
   */
  get standing(): ArchSite | null { return this.arch ? this.site : null }

  private viewFor(front: boolean): FarView | null { return front === this.front ? this.view : this.other }

  selection(front = this.front): ArchDestination | null {
    return this.destination(front)
  }

  destination(front = this.front): ArchDestination | null {
    return this.arch ? this.destinations[front ? 0 : 1] ?? null : null
  }

  reserve(held: ArchDestination | null): void {
    for (const [recipe, preview] of this.publicViews) preview.reserve(recipe === held?.recipe)
  }

  /** Another player's vehicle has left this world through the arch, at `at`: the opening shimmers there once. */
  shimmer(at: { x: number; y: number; z: number }): void {
    if (!this.face) return
    const { p } = this.face, size = this.terrain.wrapSize ?? 0
    this.view?.shimmer(size > 0 ? { x: nearestImage(at.x, p[0], size), y: at.y, z: nearestImage(at.z, p[2], size) } : at)
  }

  /** The far pose the picture is drawn from now (null until the far world is ready). The crossing records how far the true arrival is from it. */
  pictureSite(front = this.front): PortalPose | null {
    return this.farSite(front)?.pose ?? null
  }

  /**
   * Where the far view's worker found the shown world's arch, by that world's own settings (null
   * until it has). A world shown again before it is back has the view's stand-in, at the origin.
   */
  farSite(front = this.front): ArchSite | null {
    const view = this.viewFor(front)
    const seat = this.destination(front)
    if (!seat || view?.pictured?.recipe !== seat.recipe || view.pictured.seed !== seat.seed) return null
    const site = view?.picturedSite ?? null
    return site?.pose.p.some(v => v !== 0) ? site : null
  }

  /**
   * The crossing: `true` as the vehicle passes the frame (the far view covers the whole screen
   * and stays there while the far world is built), `false` when the far ground is drawn and the
   * vehicle is out of the far arch (the real world is shown again). No flash and no effect.
   * `front` is the side the driver went in by: a camera carried ahead of the vehicle has already
   * passed the plane, and the picture must still be the way the driver is going. `atOnce`: the far
   * view is of a world that is gone, so it is taken away without a dissolve.
   */
  fill(on: boolean, destination?: ArchDestination, front = this.front, atOnce = false): void {
    if (on) {
      this.closePreviews()
      this.filling = true
      this.handingBack = false
      this.setSide(front)
      this.view?.endRelease()
      this.other?.endRelease()
      this.other?.giveUp()
      this.following = false
      if (this.letDriveOn) (this.terrain.unseen ??= new UnseenSolids(this.game.world)).hiding = true
      this.awaitingGround = true
      this.askAhead(false)
      this.turnStone(destination)
      const pose = this.face
      if (pose) {
        this.game.camera.updateMatrixWorld()
        this.lock.copy(this.game.camera.matrixWorldInverse).multiply(this.poseMatrix(pose, this.m4))
        // Held, the view is over the screen from wherever in its range the camera stands. For a driver who backs
        // in, the opening was empty until now, and `covers` is asked in this same step.
        if (this.view) this.view.apertureMesh.visible = this.game.camera.getWorldPosition(this.v).distanceTo(this.ax.fromArray(pose.p)) < archFarRange.value
      }
      if (destination && this.view) {
        // A replacement that was still being made has lost the race to the car.
        this.view.setDestination(destination)
        this.view.prepare()
      }
      this.hold?.stop()
      const onScreen = (object: object) => this.view?.owns(object as THREE.Object3D) === true || this.crossing?.owns(object) === true || this.onVehicle(object as THREE.Object3D)
      // What waits for its shader is left out of the picture meanwhile. That is only unseen behind the
      // far view: with nothing over the screen it would be a black frame, so then nothing waits.
      const covered = () => this.covers
      this.hold = new HoldPipelines(this.game.renderer.backend as unknown as HoldBackend, this.game.scene, object => !(covered() || this.hold?.hasArrived) || onScreen(object))
      this.stage = new HeldScene(this.game.scene, object => onScreen(object) || object instanceof AlienSkyMesh || object === this.shadow?.mesh || (this.letDriveOn && object === this.arch?.group))
      this.over?.restore()
      this.over = new DrawnOver(ARCH_SHEET_ORDER)
      const entryVel = this.options.vehicle?.()?.body.linvel()
      const liveSpeed = entryVel ? Math.hypot(entryVel.x, entryVel.y, entryVel.z) : 0
      const toRecipe = destination?.recipe ?? this.destination(front)?.recipe ?? ''
      const currentRecipe = this.options?.world?.().recipe ?? ''
      const fromRecipe = this.lastRecipe && this.lastRecipe !== toRecipe ? this.lastRecipe : currentRecipe
      if (this.view) this.view.poolApproachLean = 0
      if (this.other) this.other.poolApproachLean = 0
      this.crossing?.begin({
        fromRecipe,
        toRecipe,
        fromLook: this.lastRecipe && this.lastRecipe !== toRecipe ? this.lastLook : (this.terrain?.lookIndex?.() ?? 0),
        speed: liveSpeed > 0.5 ? liveSpeed : this.lastSpeed,
        face: this.face,
        camera: this.game.camera,
        exposure: this.game.renderer.toneMappingExposure,
      })
      return
    }
    this.hold?.arrive()
    this.crossing?.release(atOnce)
    this.late = LATE_SECONDS
    this.stage = null
    this.filling = false
    // No far ground came: the arch that stands is still this world's.
    if (this.awaitingGround) this.turnBack()
    this.awaitingGround = false
    if (this.terrain.unseen) this.terrain.unseen.hiding = false
    // The full-screen picture dissolves into the real far world; `update` ends the hand-back.
    if (this.view && atOnce) {
      this.view.fill = 0
      this.view.driveOn = this.following = false
      this.settleOrder()
      if (this.arch) this.showDestination()
      this.coverDeferredTier()
    } else if (this.view) {
      this.view.release(RELEASE_SECONDS)
      this.handingBack = true
    } else this.settleOrder()
  }

  /** The crossing suppresses the settings cover. Wait for it now, including this frame's second update. */
  private coverDeferredTier(): void {
    const { view, other } = this
    if (!view || (!view.tierDue && !other?.tierDue)) return
    view.waitingForCover = true
    if (other) other.waitingForCover = true
    this.game.quality.preparePostChange('Updating the world arch', () => {
      view.waitingForCover = false
      if (other) other.waitingForCover = false
    })
  }

  /** The ring in sight over the picture begins to take on the far world's look. Recipes stand in the order of their looks. */
  private turnStone(destination?: ArchDestination): void {
    const look = (RECIPE_IDS as readonly string[]).indexOf(destination?.recipe ?? '')
    if (!this.letDriveOn || !this.arch || !this.material || look < 0) return
    this.turn = new StoneTurn(this.material, look, this.game.renderer.toneMappingExposure)
    this.turned = 0
  }

  private turnBack(): void {
    this.turn?.show(0)
    this.turn = null
  }

  /** The far view is off the vehicle: its parts are drawn in their own order again. */
  private settleOrder(): void {
    this.over?.restore()
    this.over = null
    this.ring?.hide()
    if (this.shadow) this.shadow.mesh.visible = false
    const recipe = this.options?.world?.().recipe
    if (recipe) {
      this.lastRecipe = recipe
      this.lastLook = this.terrain?.lookIndex?.() ?? this.lastLook
    }
  }

  /**
   * Cut from the stone as soon as it stands, which is while the world is entered or a vehicle is held:
   * nobody drives in that frame. A crossing's far arch is cut in the step its ground comes in.
   */
  private ringOver(): RingOver | null {
    return this.letDriveOn && this.arch ? (this.ring ??= new RingOver(this.arch.lods)) : null
  }

  private carShadow(): CarShadow {
    if (!this.shadow) this.game.scene.add((this.shadow = new CarShadow()).mesh)
    return this.shadow
  }

  /** True while a vehicle is held and the far view truly covers the screen: the picture is whole from one side to the other. */
  get covers(): boolean { return this.filling && this.view?.apertureMesh.visible === true }

  /** True while the far view covers the screen and could follow a camera that moves on, over the ground its arch now stands on. */
  get canDriveOn(): boolean {
    // The far deck carries the vehicle from the first step: it stands, and does not sleep with what the picture leaves out.
    const deck = this.colliders.length > 0 && this.colliders.every(c => c.isValid() && c.isEnabled())
    return this.letDriveOn && deck && this.covers && !this.awaitingGround && this.face !== null && this.terrain.unseen?.known === true && this.view!.canDriveOn
  }

  /** The vehicle has been let go behind the far view: from here the picture is what the camera sees of that world, wherever it goes. */
  driveOn(): void { this.following = this.filling }

  /** False while the held vehicle's new world still has graphics pipelines to build, or some of it has not been asked for. */
  get farDrawn(): boolean { return (this.hold?.built ?? true) && (this.askedAll || !this.covers) }

  /**
   * What an entry prepares and the hold's own draws do not show: a lead behind the next ridge, the plates on a far
   * plain. Built when first seen, each would stop the driver's frame. So a crossing asks for the same list as an entry,
   * from the second draw of the finished world on: what is in sight has gone first. A little in each draw, for the
   * picture in the ring moves on meanwhile: as long as a slice of the ground's rebuild may take.
   */
  private askAhead(finished: boolean): void {
    if (!finished) { this.ask = null; this.askedAll = this.drewWhole = false; return }
    const again = this.drewWhole
    this.drewWhole = true
    if (!again || this.askedAll) return
    // The systems added after this one have still to prepare for this draw, and some hide what is idle.
    this.game.beforeNextDraw = () => {
      if (!this.covers) return
      const ask = this.ask ??= this.game.askHidden()
      const shown = ask.beforeDraw(this.following ? ARCH_DRIVE_SLICE_MS : ARCH_HOLD_SLICE_MS)
      if (!shown) this.askedAll = true
      else if (this.hold) {
        this.hold.aside = object => shown.has(object)
        this.aheadOfSight = { ask, shaders: this.hold.ahead }
      }
    }
  }

  /** A setting was changed behind the picture. The world is drawn only once what that needs is built too. */
  drawAgain(): void { this.hold?.again() }

  prepareWorldDraw(): void {
    // The rebuild starts after the crossing's own frame, whose draw is the dearest. The terrain is not ready
    // from the moment it is asked for one, but only `awaitingGround` says that the ground is still the near world's.
    const finished = !this.awaitingGround && this.terrain.ready !== false
    this.hold?.beforeDraw(finished)
    if (this.filling) this.askAhead(finished)
    // Only behind a far view that is truly on screen: without one the world must be seen.
    const stage = this.view?.apertureMesh.visible ? this.stage : null
    if (stage && !finished) {
      stage.hide(this.awaitingGround ? 'none' : 'ground')
      // The draw is made in this same task, so this runs right behind it.
      queueMicrotask(() => stage.restore())
    }
    if (!this.over) return
    const vehicle = this.options.vehicle?.(), raised = this.game.scene.children.filter(o => vehicle && o.visible && VEHICLE_PARTS.includes(o.name))
    if (vehicle) raised.push(vehicle.object)
    const stone = this.ringOver()?.show()
    if (stone) raised.push(stone)
    this.over.raise(raised)
  }

  /** True for the driver's vehicle, whatever hangs from it, and its parts that hang in the scene. */
  private onVehicle(object: THREE.Object3D): boolean {
    const vehicle = this.options.vehicle?.()?.object
    for (let o: THREE.Object3D | null = object; o; o = o.parent) if (o === vehicle || VEHICLE_PARTS.includes(o.name)) return true
    return false
  }

  /**
   * Before the first physics step on a rebuilt ground. The rebuild puts a vehicle back by the
   * terrain's height, which under the deck is metres down in the stone: put it back on the stone.
   */
  fixedUpdate(): void {
    this.wakeSolids()
    if (!this.built) return
    this.built = false
    // A crossing sets its own vehicle down.
    const vehicle = this.filling ? undefined : this.options.vehicle?.(), site = this.site
    if (!vehicle || !site) return
    const { p, n } = site.pose
    const seat = seatOnStone(this.colliders, vehicle.body.translation(), vehicle.restHeight(), p[1] - ARCH_OPENING_HEIGHT / 2, { x: n[0], z: n[2] }, site.wet)
    if (seat) vehicle.teleport(new THREE.Vector3(seat.x, seat.y, seat.z), headingOf(vehicle.body.rotation()))
  }

  /** The world is on show again: what the picture did not have turns solid, wherever the vehicle is clear of it. */
  private wakeSolids(): void {
    const unseen = this.terrain.unseen
    if (!unseen || unseen.hiding) return
    const vehicle = this.options.vehicle?.()
    // A world shown at the limit still has some to build.
    if (unseen.wake(vehicle ? vehicle.body.translation() : null, vehicle ? this.reach(vehicle) : 0, this.terrain.ready !== false)) this.terrain.unseen = null
  }

  /** The vehicle's half length seen from above, or its ball's radius, metres. */
  private reach(vehicle: Vehicle): number {
    return Math.max(vehicle.hullPlanRadius(), vehicle.zorb.active ? vehicle.zorb.radius : 0)
  }

  update(dt: number): void {
    if (this.disposed) return
    if (this.dirty && !this.awaitingGround) this.rebuild()
    if (!this.entered && this.options.playing?.()) {
      this.entered = true
      if (this.arch) {
        // A ring built before Play may only now know whether the player chose a public room.
        if (!this.publicViews.size && this.options.publicPreviews?.() && !this.filling) this.showDestination()
        this.sayEntry()
      }
    }
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    if (!this.filling && !this.handingBack) {
      this.crossing?.recordDepartFrame(
        !this.game.postConnected,
        this.options.post?.shadowToe ?? 0,
        this.game.renderer.toneMappingExposure,
      )
      const v = this.options.vehicle?.()?.body.linvel()
      if (v) {
        const sp = Math.hypot(v.x, v.y, v.z)
        if (Number.isFinite(sp) && sp > 0.5) this.lastSpeed = sp
      }
    }
    // What a world shown at the limit still has to build is first drawn after its arrival too.
    if (!this.filling && this.hold && this.terrain.ready !== false && (this.late -= step) <= 0) {
      this.hold.stop()
      this.hold = null
    }
    if (this.turn) {
      this.turned = turnOn(this.turned, step)
      this.turn.show(turnShown(this.turned), this.game.renderer.toneMappingExposure)
      // Kept until the far arch stands, for if that never comes the stone goes back.
      if (this.turned >= 1 && !this.awaitingGround) this.turn = null
    }
    const camera = this.game.camera
    const arch = this.arch
    if (arch && this.site) {
      const p = this.site.pose.p
      arch.selectLod(camera.getWorldPosition(this.v).distanceTo(this.ax.set(p[0], p[1], p[2])))
      arch.update(step)
    }
    let view = this.view
    if (!view) return
    if (this.filling || this.handingBack) {
      view.crossingIn = this.crossingIn
      // At once: the new world's settings are in force from here, and the old one is not drawn under them.
      if (this.filling) view.fill = 1
      const vehicle = this.letDriveOn ? this.options.vehicle?.() : undefined
      if (vehicle) {
        this.shade = this.filling ? 1 : this.shade - step / RELEASE_SECONDS
        this.carShadow().update(vehicle, this.game.world, this.terrain, this.shade, this.light.sun?.[1] ?? 1)
      }
      view.sheetDistance = Math.max(this.behindVehicle(camera), this.letDriveOn ? this.behindRing(camera) : 0)
      // The opening rides with the camera, so the view holds still on screen while the world
      // under the vehicle is replaced, and through the dissolve after.
      view.driveOn = this.filling && this.following
      // Ground that comes only now brings its arch's place with it, and the sun is still the middle of the map's.
      if (view.farSite && view.farSite !== this.light.site) this.followSun(step)
      view.update(camera, this.heldPose(), step)
      this.crossing?.update(
        camera,
        step,
        view.sheetDistance,
        this.game.renderer.toneMappingExposure,
        this.filling ? 0 : view.dissolve,
        this.options.vehicle?.()?.object.position,
        true,
        view,
      )
      if (this.filling || view.isReleasing) {
        // In at the front, out at the back. Prepare the way home under the held picture.
        if (!this.awaitingGround && this.other && this.face) {
          this.other.crossingIn = null
          this.followSun(step, this.other, this.otherLight)
          this.other.update(camera, this.face, step, true)
        }
        return
      }
      // Stop riding with the camera and draw the ring in this very frame.
      view.apertureMesh.visible = false
      this.handingBack = this.following = false
      this.settleOrder()
      if (!this.arch) { this.removeShared(); return }
      this.showDestination()
      this.coverDeferredTier()
    } else if (this.crossing?.isActive) {
      this.crossing.update(
        camera,
        step,
        0,
        this.game.renderer.toneMappingExposure,
        1,
        this.options.vehicle?.()?.object.position,
        false,
      )
    } else if (this.face && this.crossing) {
      const vehicle = this.options.vehicle?.()
      this.crossing.updateApproach(
        camera,
        step,
        this.face,
        vehicle?.object.position,
        vehicle?.body.linvel(),
        this.game.renderer.toneMappingExposure,
        this.lastRecipe || this.options.world().recipe,
        this.destination(this.front)?.recipe ?? '',
        this.lastLook || (this.terrain.lookIndex?.() ?? 0),
        view,
      )
      if (this.other) this.other.poolApproachLean = 0
    }
    if (this.publicViews.size && this.site) {
      const p = this.site.pose.p, at = this.options.vehicle?.()?.body.translation()
      const near = !!at && wrapDistance(at.x, at.z, p[0], p[2], this.terrain.wrapSize ?? 0) < ARCH_PREPARE_RANGE
      for (const preview of this.publicViews.values()) preview.approach(near)
    }
    // Out of range or out of view the far view returns at once and draws nothing.
    this.lookFrom(camera)
    view = this.view!
    const coming = this.crossingIn
    view.crossingIn = coming
    if (this.other && this.face && camera.getWorldPosition(this.v).distanceTo(this.ax.fromArray(this.face.p)) < archFarRange.value) {
      view.prepare()
      this.other.crossingIn = coming
      this.followSun(step, this.other, this.otherLight)
      this.other.update(camera, this.face, step, true)
    }
    // Unseen, the picture is kept up only for a driver who backs up to the plane: it is over their screen next.
    const beyond = this.vehicleBeyond(camera), backing = beyond && !this.hold && view.crossingIn !== null
    if (this.face && (!beyond || backing)) {
      this.followSun(step)
      view.update(camera, this.face, step)
    }
    if (this.face && !beyond) return
    view.apertureMesh.visible = false
    showsSky(view, false)
  }

  /**
   * True while the driver sees their own vehicle through the opening: a picture of another world there would
   * hide it. The camera trails its vehicle, so it is so as they come out, when they drive through an arch that
   * takes nobody, and whenever they park or back up with the ring behind them. On the way in a crossing begins
   * in the physics step that brings the vehicle to the plane, so the opening is never seen empty before one.
   */
  private vehicleBeyond(camera: THREE.Camera): boolean {
    const vehicle = this.options.vehicle?.()
    return !!vehicle && !!this.aperture && seenThroughArch(this.aperture, camera.getWorldPosition(this.v), vehicle.object.position, this.reach(vehicle))
  }

  /** Metres ahead of the camera to just past the far side of the driver's vehicle, or 0 when there is none. */
  private behindVehicle(camera: THREE.Camera): number {
    const vehicle = this.options.vehicle?.()
    if (!vehicle) return 0
    const ahead = vehicle.object.getWorldPosition(this.v).sub(camera.getWorldPosition(this.ax)).dot(camera.getWorldDirection(this.ay))
    return Math.max(0, ahead) + this.reach(vehicle) + SHEET_GAP
  }

  /** The same for the ring, or 0 when all of it is behind the camera: the held view may not cut into it. */
  private behindRing(camera: THREE.Camera): number {
    if (!this.site) return 0
    const p = this.nearCamera(this.site.pose)
    const ahead = this.ax.set(p[0], p[1], p[2]).sub(camera.getWorldPosition(this.v)).dot(camera.getWorldDirection(this.ay))
    return ahead > -ARCH_RING_OUTER_RADIUS ? ahead + ARCH_RING_OUTER_RADIUS + SHEET_GAP : 0
  }

  /** A place on this world in the wrap image nearest the camera. */
  private nearCamera(pose: PortalPose): PortalPose['p'] {
    const size = this.terrain.wrapSize ?? 0, eye = this.game.camera.getWorldPosition(this.v)
    return size > 0 ? [nearestImage(pose.p[0], eye.x, size), pose.p[1], nearestImage(pose.p[2], eye.z, size)] : pose.p
  }

  /**
   * How soon the driver is in a crossing, seconds: 0 all through one and until the new world has built
   * what it first shows, null while none is coming. For work that can wait, which must not take a frame
   * from the driver there. As cheap as asking where the vehicle is, so it may be asked every frame.
   */
  get crossingIn(): number | null {
    if (this.filling || this.handingBack || this.hold) return 0
    const vehicle = this.arch && this.site ? this.options.vehicle?.() : undefined
    if (!vehicle) return null
    return secondsToArch({ ...this.site!.pose, p: this.nearCamera(this.site!.pose) }, vehicle.body.translation(), vehicle.body.linvel())
  }

  /** The hour it is in that world, by which the picture is lit: what a driver who crosses now brings there. */
  hourOf(destination: ArchDestination): number | undefined { return this.options.hour?.(destination) }

  /**
   * Light the picture by the far world's own clock, seen from where its arch stands: a day passes
   * in minutes, so the hour a recipe opens at is soon not the hour a driver would come out to.
   */
  private followSun(step: number, view = this.view, light = this.light): void {
    const destination = view?.target, site = view?.farSite ?? null
    if (!view || !destination || !this.options.hour) return
    light.next -= step
    // Until its ground has come nobody knows where its arch stands: the sun of its hour at the middle of its map, once,
    // or its first sky would keep the sun of the world shown before. A new planet of the same world keeps the light on show.
    const moved = site ? site !== light.site : destination.recipe !== light.recipe
    if (!site && !moved) return
    if (!moved && light.next > 0) return
    light.next = SUN_LOOK_SECONDS
    const sun = archSun(destination, this.options.hour(destination), site?.pose.p ?? [0, 0, 0]), was = light.sun
    if (!moved && was) {
      // Full night at both ends: on the way out of it the next look takes the small step again, before any dawn shows.
      const least = view.isPainted && nightAmount(sun[1]) === 1 && nightAmount(was[1]) === 1 ? NIGHT_SUN_STEP : SUN_STEP
      if (sun[0] * was[0] + sun[1] * was[1] + sun[2] * was[2] > least) { view.turnStars(sun); return }
    }
    light.sun = sun
    light.site = site
    light.recipe = destination.recipe
    view.setSun(sun)
  }

  /**
   * Once, as the first world comes on show with an arch in it: what its entry built. An arch adds its own
   * shaders and may lengthen the others, and a phone pays for every character at its first entry.
   * `builds` also counts what was built and then replaced: with nothing built twice it stays the same.
   */
  private sayEntry(): void {
    const made = (this.game.renderer as unknown as { _pipelines?: { caches?: Map<unknown, unknown>; programs?: { fragment: Map<string, unknown> } } })._pipelines
    if (!made?.caches || !made.programs) return
    let characters = 0
    for (const code of made.programs.fragment.keys()) characters += code.length
    const { pipelines, fragmentShaders, builds } = this.entryBuilt = { pipelines: made.caches.size, fragmentShaders: made.programs.fragment.size, characters, builds: shaderWorkCount() }
    console.info(`world arch: the entry built ${pipelines} pipelines and ${characters} characters of fragment code in ${fragmentShaders} shaders, by ${builds} shader and pipeline builds in all`)
  }

  /** For the game's covered precompile: the stone at each detail level, the opening and the held view's two passes. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.arch) yield* this.arch.lods
    // A crossing asks too (`askAhead`). Its picture is on the screen, and warming the view would paint it anew.
    if (this.view && !this.filling) {
      // The far scene's own pipelines, drawn once into its picture while the world is covered.
      try { this.view.warm() } catch (error) { console.warn('World arch: far view warm failed', error) }
      yield* this.view.precompileMeshes()
      if (this.other) yield* this.other.precompileMeshes()
      if (this.crossing) yield* this.crossing.precompileMeshes()
      yield* this.overPicture()
    }
  }

  /**
   * While a world is entered and its cover is up: a player who starts in sight of the arch finds the
   * picture whole in the ring, not still clearing. The far ground is made in its worker, beside the
   * graphics pipelines this same step waits for, and the picture is then stepped through its clearing
   * as it is seen from in front of the opening, whatever the game's camera looks at under the cover.
   */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    const opening = this.aperture, vehicle = this.options.vehicle?.()
    if (!this.view || !opening || !vehicle) return
    const { p, n } = opening, at = vehicle.body.translation(), x = at.x - p[0], y = at.y - p[1], z = at.z - p[2]
    if (!(Math.hypot(x, y, z) < archFarRange.value)) return
    const side = x * n[0] + y * n[1] + z * n[2] < 0 ? -20 : 20
    const eye = new THREE.PerspectiveCamera(60, this.game.camera.aspect, 0.1, 2000)
    eye.position.set(p[0] + n[0] * side, p[1] + n[1] * side, p[2] + n[2] * side)
    eye.lookAt(p[0], p[1], p[2])
    eye.updateMatrixWorld()
    this.lookFrom(eye)
    const view = this.view
    const from = performance.now(), until = from + ENTRY_PICTURE_MS
    for (let left = ENTRY_PICTURE_STEPS; left > 0 && this.view === view && this.aperture === opening && performance.now() < until;) {
      // A directory reply can replace either seed while the cover is up.
      view.prepare()
      this.other?.prepare()
      // Where there is no worker the far ground is made a slice at each update.
      if (view.farSite || view.stats.sliced) {
        view.update(eye, this.face!, ENTRY_PICTURE_STEP)
        this.followSun(SUN_LOOK_SECONDS)
        if (view.ready) left--
      } else await new Promise(resolve => setTimeout(resolve, 15))
      await yieldFrame('Preparing world')
    }
    // The systems after this one in the same step wait for it too, so its length is worth knowing (arch-link.mjs prints it).
    const { sliced, generationMs } = view.stats
    const ground = sliced ? 'made in slices on the page' : generationMs > 0 ? `made in ${Math.round(generationMs)} ms by the worker` : 'not here yet'
    console.info(`world arch: the entry waited ${Math.round(performance.now() - from)} ms for the picture (${view.ready ? 'whole' : 'not whole'}), the far ground ${ground}`)
  }

  /** What a driver who is let go sees over the picture beside the vehicle: its shade, and the ring at each detail level. */
  private *overPicture(): Iterable<THREE.Mesh> {
    const ring = this.ringOver()
    if (!ring) return
    yield this.carShadow().mesh
    yield* ring.meshes
  }

  /**
   * For the covered draw behind the settings veil. A change of quality level may change the far
   * view's tier, and FarView rebuilds its picture and opening material for a new tier inside
   * `update`: that update is made here, under the cover, whatever the camera's range, and the
   * new tier is warmed before the veil lifts.
   */
  *precompileQualityMeshes(): Iterable<THREE.Mesh> {
    const held = this.filling || this.handingBack
    if (!held) this.lookFrom(this.game.camera)
    const view = this.view
    if (view) {
      const pose = held ? this.heldPose() : this.face
      try {
        if (pose) view.update(this.game.camera, pose, 0)
        view.warm()
        this.other?.syncTier()
      } catch (error) { console.warn('World arch: far view warm failed', error) }
    }
    if (this.arch) yield* this.arch.lods
    if (view) yield* view.precompileQualityMeshes()
    if (this.other) yield* this.other.precompileQualityMeshes()
    if (this.crossing) yield* this.crossing.precompileMeshes()
    if (view) yield* this.overPicture()
  }

  /** The side of the opening the camera is on. On the plane itself the side it had is kept. */
  private lookFrom(camera: THREE.Camera): void {
    const a = this.aperture
    if (!a) return
    const eye = camera.getWorldPosition(this.v)
    const d = (eye.x - a.p[0]) * a.n[0] + (eye.y - a.p[1]) * a.n[1] + (eye.z - a.p[2]) * a.n[2]
    const vehicle = this.options.vehicle?.()
    if (vehicle && inArchDoorway(a, eye) && this.crossingIn !== null) {
      this.setSide(archSideOf(a, vehicle.body.translation(), vehicle.body.linvel()))
    } else if (d !== 0) this.setSide(d > 0)
  }

  /** Turn the opening to the side it is seen from, and the far view to the face of the far arch that lies straight on. */
  private setSide(front: boolean): void {
    if (front === this.front && this.face) return
    if (this.other && this.view && this.front !== front) {
      this.view.apertureMesh.visible = false
      showsSky(this.view, false)
      ;[this.view, this.other] = [this.other, this.view]
      ;[this.light, this.otherLight] = [this.otherLight, this.light]
    }
    this.front = front
    this.face = this.aperture ? archFacePose(this.aperture, front) : null
    this.tellSide()
  }

  private tellSide(): void {
    this.view?.setSide(this.front)
    this.other?.setSide(!this.front)
  }

  /**
   * The opening the held view is given. Once the driver drives on it is this world's own, seen from
   * the side they went in by: from there the picture's eye is the camera itself (FarView.ts). In the
   * wrap image nearest the camera, so a drive over the world's seam moves nothing.
   */
  private heldPose(): PortalPose {
    const face = this.following ? this.face : null
    return face ? { p: this.nearCamera(face), n: face.n, up: face.up } : this.lockedPose()
  }

  /** The opening as it was locked to the camera at the crossing, where the camera is now. */
  private lockedPose(): PortalPose {
    const camera = this.game.camera
    camera.updateMatrixWorld()
    this.m4.multiplyMatrices(camera.matrixWorld, this.lock)
    this.m4.extractBasis(this.ax, this.ay, this.az)
    this.v.setFromMatrixPosition(this.m4)
    return { p: [this.v.x, this.v.y, this.v.z], n: [this.az.x, this.az.y, this.az.z], up: [this.ay.x, this.ay.y, this.ay.z] }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.hold?.stop()
    this.hold = null
    this.settleOrder()
    for (const off of this.unsubscribe) off()
    this.unsubscribe.length = 0
    this.removeArch()
    this.removeShared()
  }

  private neighbours() {
    const destinations = archDestinations(this.options.world().recipe, this.options.home?.(), this.options.groupRecipe?.())
    return { destinations, key: JSON.stringify([!!this.options.publicPreviews?.(), destinations]) }
  }

  private setNeighbours(): void {
    // The way back to a private home shows that home's own world.
    const { destinations, key } = this.neighbours()
    // A dig can move the stone while a socket holds a seat in a numbered room.
    if (key !== this.orbit) {
      this.orbit = key
      this.destinations = destinations
    }
  }

  /** A welcome or recovery need not bring new terrain. Only changed exits need new signs. */
  roomKnown(): void {
    if (!this.arch || this.awaitingGround || this.neighbours().key === this.orbit) return
    this.game.quality.preparePostChange('Updating the world arch', () => {
      if (this.arch && !this.awaitingGround && this.neighbours().key !== this.orbit) this.rebuild()
    })
  }

  /** Find the site and build what stands on it, or remove everything when there is none. */
  private rebuild(): void {
    if (this.disposed) return
    this.dirty = false
    this.removeArch()
    const site = worldArch.value ? this.terrain.worldArchSite?.() ?? null : null
    this.site = site
    if (!site) {
      // Nothing here. A far view still filling the screen is kept until the crossing ends.
      if (!this.filling && !this.handingBack) this.removeShared()
      return
    }
    const world = this.options.world()
    this.setNeighbours()
    liquidsAhead.water = liquidsAhead.lava = true
    liquidsAhead.mire = this.destinations.some(d => d.recipe === 'swamp')

    const frame = orthonormalPortalFrame(site.pose.n, site.pose.up)
    const p = site.pose.p
    const sill = p[1] - ARCH_OPENING_HEIGHT / 2
    const look = this.terrain.lookIndex?.() ?? 0
    if (!this.filling && !this.handingBack) {
      this.lastRecipe = world.recipe
      this.lastLook = look
    }
    // One material for every arch this session: a rebuild or a new world sets uniforms on it.
    this.material ??= createArchMaterial(look)
    const arch = buildArch(Math.max(0, Math.min(2, Math.round(Number(archLook.value) || 0))) as ArchLook, {
      look,
      designation: archDesignation(world.name, world.seed),
      destinations: this.destinations.map(d => d.recipe as RecipeId),
      groundDrop: Math.max(0, sill - site.groundY),
      wet: site.wet,
      ground: (right, n) => this.terrain.heightAt(p[0] + frame.right[0] * right + frame.n[0] * n, p[2] + frame.right[2] * right + frame.n[2] * n) - sill,
    }, this.material)
    this.turn?.aim()
    const yaw = Math.atan2(frame.n[0], frame.n[2])
    arch.seat(p[0], p[1], p[2], yaw)
    this.game.scene.add(arch.group)
    this.arch = arch
    this.ringOver()
    const origin = { x: p[0], y: p[1], z: p[2], scale: 1 }
    for (const spec of arch.colliders) {
      // The description comes placed at the origin given.
      this.colliders.push(this.game.world.createCollider(monumentColliderDesc(spec, origin, yaw).desc))
    }
    this.built = true

    // The opening: the aperture's centre (half the stone's depth in) on the arch's own axes.
    const c = arch.aperture.centre
    this.aperture = {
      p: [
        p[0] + frame.right[0] * c[0] + frame.up[0] * c[1] + frame.n[0] * c[2],
        p[1] + frame.right[1] * c[0] + frame.up[1] * c[1] + frame.n[1] * c[2],
        p[2] + frame.right[2] * c[0] + frame.up[2] * c[1] + frame.n[2] * c[2],
      ],
      n: frame.n,
      up: frame.up,
    }
    this.face = archFacePose(this.aperture, this.front)
    if (!this.view) {
      const options = { renderer: this.game.renderer, post: this.options.post, graded: () => this.game.postConnected, queue: this.queue, mobile: () => resolvedQualityProfile() === 'mobile' }
      this.view = new FarView(options)
      this.other = new FarView(options)
      this.crossing = new CrossingLook(this.game.scene, options.mobile, this.game.renderer, this.options.post, () => this.game.postConnected)
      this.other.apertureMesh.visible = false
      this.game.scene.add(this.other.apertureMesh)
      this.tellSide()
      this.game.scene.add(this.view.apertureMesh)
      // New here, so nothing of it has been drawn. In play the next draws are covered while it is
      // prepared; before entry this does nothing, and the entry's own preparation has it.
      this.game.quality.preparePostChange('Raising the world arch', () => {})
    }
    // The far view and the stone round it bend with the planet as one piece.
    setCurveOwner(this.view.apertureMesh, arch.curveOwner)
    if (this.other) setCurveOwner(this.other.apertureMesh, arch.curveOwner)
    this.showDestination()
    if (this.filling || this.handingBack) this.other?.prepare()
  }

  /** Give the far view the world shown now. Cheap: it generates nothing until a player is near and looking. */
  private showDestination(): void {
    if (!this.view) return
    const seats = this.options.publicPreviews?.()
    if (!seats || [...this.publicViews.keys()].some(key => !this.destinations.some(d => d.recipe === key))) this.closePreviews()
    for (const [i, destination] of this.destinations.entries()) {
      const front = i === 0
      if ((this.filling || this.handingBack) && front === this.front) continue
      if (!seats) {
        this.viewFor(front)?.setDestination(destination)
        continue
      }
      // The preferred seat belongs to the approach, even when the camera faces the other way.
      let preview = this.publicViews.get(destination.recipe)
      if (!preview) {
        preview = new ArchPreviews(seats, planet => {
          this.destinations[i] = planet
          this.viewFor(front)?.setDestination(planet)
        })
        this.publicViews.set(destination.recipe, preview)
      }
      preview.select(destination.recipe)
    }
  }

  private closePreviews(): void {
    for (const preview of this.publicViews.values()) preview.close()
    this.publicViews.clear()
  }

  private poseMatrix(pose: PortalPose, out: THREE.Matrix4): THREE.Matrix4 {
    const f = orthonormalPortalFrame(pose.n, pose.up)
    out.makeBasis(this.ax.fromArray(f.right), this.ay.fromArray(f.up), this.az.fromArray(f.n))
    return out.setPosition(pose.p[0], pose.p[1], pose.p[2])
  }

  /** The monolith and its colliders. The material and the far view stay for the next build. */
  private removeArch(): void {
    for (const collider of this.colliders) {
      if (collider.isValid()) this.game.world.removeCollider(collider, true)
    }
    this.colliders.length = 0
    this.ring?.dispose()
    this.ring = null
    this.arch?.dispose()
    this.arch = null
    this.aperture = null
    this.face = null
    this.site = null
  }

  /** What is kept between builds: gone when the world has no arch. */
  private removeShared(): void {
    this.closePreviews()
    liquidsAhead.water = liquidsAhead.lava = liquidsAhead.mire = false
    this.view?.dispose()
    this.other?.dispose()
    this.queue.dispose()
    this.view = this.other = null
    this.light = new FaceLight()
    this.otherLight = new FaceLight()
    this.shadow?.dispose()
    this.shadow = null
    this.crossing?.dispose()
    this.crossing = null
    this.material?.material.dispose()
    this.material = null
    this.turn = null
    this.destinations = []
    this.orbit = ''
  }
}
