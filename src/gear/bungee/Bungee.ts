/**
 * The Bungee: a hook on a stretchy cord. It sticks to whatever it reaches, the ground or
 * another vehicle, and stays attached until the player lets go (or the host's timeout).
 *
 * Controls, with the Bungee in hand:
 *   tag control (click, L, Enter, gamepad A, touch TAG)  launch; hold to reel in
 *   X, gamepad LB, touch LET OUT                          let cord out
 *   G, gamepad RB, or a double tap of the tag control     let go
 * G lets go whatever gear is in hand, so a player can switch to the tag beam while hanging.
 * The mouse wheel, a trackpad scroll and a pinch always zoom the camera, cord or no cord (owner,
 * #735: "Stop having the scrollwheel set the grapple length").
 *
 * Physics is in rope.ts. Each client pulls only the vehicles it simulates (its own, and the
 * bots when it hosts), toward the other end as it sees it, carried forward by that end's lag.
 * A ground anchor is stored in the canonical tile and brought to the nearest image whenever
 * it is used, so a cord survives the seam of the wrapping world. Nothing about a cord is kept
 * in world x and z across steps except a hook in flight, which is re-imaged each step.
 *
 * Networking: `send` reports this player's cord as a CordWire whenever it changes, and
 * `applyRemote` takes another player's. The room relays and checks cords, so a cord to
 * another player pulls both vehicles: each client pulls the end it simulates.
 */
import { flashSwitches } from '../../core/flashSwitches'
import { VehicleAim, guideHook, hitchNear } from './vehicleAim'
import { readGamepads } from '../../../shared/gamepad'
import { whaleSharkTowPull, whaleSharkTowStiffness } from '../../../shared/whaleSharkParams'
import { reyVehicleAimAssist, whaleSharkBreachLift, worldGravity, zorbMaglevBank, zorbMaglevLevel } from '../../../shared/params'
import { reyGrappleReelMult } from '../../vehicles/rey/params'
import type { Traversal } from '../../vehicles/rey/traversal'
import * as THREE from 'three/webgpu'
import { isBotId, type CordWire } from '../../../shared/protocol'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { GROUP_ALL, GROUP_LIQUID, GROUP_PROJECTILE, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { aimFrom, castAim, type GearControl } from '../aim'
import { sharedLook } from '../warm'
import {
  bungeeAllowed, bungeeCooldown, bungeeDamping, bungeeHookSpeed, bungeeLength, bungeeMaxPull, bungeeMinLength,
  bungeeReelSpeed, bungeeSnap, bungeeStiffness, bungeeTimeout, bungeeVehicles, grappleReleaseTime, grappleSailTime,
} from './params'
import { LooseCord, type LooseKind } from './release'
import {
  cordGlow, cordPull, cordSag, createZorbMaglevState, predict, reducedMass, reelSpeedAt, shortCordTuning, stepZorbMaglev, zorbShellPoint,
  type CordTuning, type ZorbMaglevState, type ZorbMaglevTuning,
} from './rope'
import { drapeCord, type CordSurface } from './drape'
import { PHASE_WRAP, SLACK_RGB, TAUT_RGB, TETHER_SEGMENTS, TetherLook, paintGlow, reducedMotion, tetherColor } from './tether'
import { HeldFire } from '../heldFire'
import { curveAttachment, curveOffset, horizonState } from '../../world/curve'
import { HITCH_FALLBACK, NOSE_FALLBACK, NOSE_LEVER, noseWorld, pointVelocity, pullPoint, towHitchWorld } from '../nose'

type Vec3 = [number, number, number]

export type { CordWire }

/**
 * How many times faster Rey winds his cord in than a vehicle does. One setting holds it,
 * `rey.grappleReelMult` in the Rey settings. Whatever a world sends, he never reels at less
 * than double: that is what makes the cord a way to travel on foot.
 */
export function grappleReelMultiplier(kind?: string): number {
  if (kind !== 'rey') return 1
  const { def, value } = reyGrappleReelMult
  return THREE.MathUtils.clamp(Number.isFinite(value) ? value : def.default, 2, 4)
}

export interface BungeeVehicle {
  readonly traversal?: Traversal
  readonly gliderDeployed?: boolean
  readonly rig?: {
    setGrappleEquipped(on: boolean): void
    setGrappleLoad?(load: number): void
    getGrappleMuzzleWorld(out: THREE.Vector3, target?: THREE.Vector3): THREE.Vector3
  }
  readonly isHoverboarding?: boolean
  readonly wheelsGrounded?: number
  body: RAPIER.RigidBody
  readonly kind?: string
  object: THREE.Object3D
  /** The centre as drawn this frame (Vehicle.drawnCentre); `object` may not have moved yet. */
  drawnCentre?(alpha: number, out: THREE.Vector3): THREE.Vector3
  /** The centre of mass as drawn this frame (Vehicle.drawnCom). */
  drawnCom?(alpha: number, out: THREE.Vector3): THREE.Vector3
  /** The nose tip in the body's frame and as drawn this frame (Vehicle.noseLocal, drawnNose): the owner's end of a static/flora cord. */
  noseLocal?(out: THREE.Vector3): THREE.Vector3
  drawnNose?(alpha: number, out: THREE.Vector3): THREE.Vector3
  /** The configured receiver in the physics body frame and as drawn this frame. */
  towHitchLocal?(out: THREE.Vector3): THREE.Vector3
  drawnTowHitch?(alpha: number, out: THREE.Vector3): THREE.Vector3
  /** A Zorbed shooter can use the outer shell with maglev leveling (#515). */
  readonly zorbed?: boolean
  /** Active Zorb sphere state (Vehicle.zorb) for outer-shell attachment and glowing contact field (#515). */
  readonly zorb?: {
    readonly active: boolean
    readonly radius: number
    readonly offset: THREE.Vector3
    readonly contact: number
    centre(out: THREE.Vector3): THREE.Vector3
    setTetherContact?(dir: { x: number; y: number; z: number }, strength: number): void
  }
  /** Its paint (Vehicle.colors): a taut cord glows in its owner's colour. */
  readonly colors?: { readonly body: string; readonly accent: string }
  /** Monotonic portal transit counter (`Vehicle.teleportSeq`): snaps attached cords on portal teleport. */
  readonly teleportSeq?: number
  /** Once, when this rider's own hook catches a vehicle, before the first pull. */
  onVehicleGrapple?(anchor: THREE.Vector3, velocity: THREE.Vector3): void
  /** Optional wakeboarding tow signal (Rey #459): called each step while tethered so hoverboard carving & wake ramps engage. */
  onWakeboardTow?(
    anchorX: number, anchorY: number, anchorZ: number,
    towVx: number, towVy: number, towVz: number,
    pullForce: number,
    isVehicle: boolean,
  ): void
}

/**
 * Moving things the hook may hold that are neither ground nor a vehicle: whale sharks (#717).
 * Each keeps its own course; nothing the cord does moves it, so its end pulls with infinite
 * mass and the cord moves only the player who holds it.
 */
export interface BungeeMovers {
  /** True when the hook must pass through this collider as if it were water (a young whale shark). */
  refuses(colliderHandle: number): boolean
  /** The mover a collider belongs to and the touched point in its own frame, or null if it is not one. */
  catch(colliderHandle: number, at: THREE.Vector3): { key: number; local: Vec3 } | null
  /** Where point `local` of mover `key` is now and how fast it moves; false when it is gone from this world. */
  anchor(key: number, local: Vec3, pos: THREE.Vector3, vel: THREE.Vector3): boolean
  /** True only during a live breach of this towed adult. */
  breaching?(key: number): boolean
  /** A cord took hold of mover `key`, or let go: for the animal's calm acknowledgement only. */
  held?(key: number, on: boolean): void
}

export interface BungeeHooks {
  /** Whale sharks and any other moving creature the hook may hold (#717). */
  movers?(): BungeeMovers | undefined
  /** A specific moving anchor is required for this shot. A miss takes no other anchor. */
  requiredMover?(): number | undefined
  /** Local visual surface only; never changes the anchor or spring force. */
  surface?: CordSurface
  /** World terrain, for springy flora grapple anchors and live tension bending. */
  terrain?(): import('../../world/Terrain').Terrain | undefined
  control?(): GearControl
  /** Bots can send fewer reel updates while local cord physics still runs every step. */
  reportInterval?: number

  /** The local player's id. */
  self(): number
  vehicleIds?(): readonly number[]
  vehicleOf(id: number): BungeeVehicle | undefined
  /** Id of any vehicle with this body handle, local, remote or bot. */
  idOfBody(handle: number): number | null
  /** True if this client simulates the vehicle, so it may push it. */
  owns(id: number): boolean
  /** Seconds this client's view of the vehicle is behind; 0 for one it owns. */
  lagOf(id: number): number
  wrapSize(): number
  /** Server clock seconds. */
  now(): number
  /** True when the Bungee is the gear in hand. */
  inHand(): boolean
  /** Report the local player's cord. */
  send?(cord: CordWire): void
  /** A short cue for the sound lane to voice; optional. */
  cue?(name: 'bungeeLaunch' | 'bungeeAttach' | 'bungeeRelease', at: THREE.Vector3): void
  /**
   * The grabbed player asks the owner of a cord tied to them to let go (networking sends an
   * 'unhook'): a press of their own Grapple, or a double tap of brake. Optional.
   */
  unhook?(owner: number): void
  /** Whether breaking free is offered now (Explore only; see `unhook`). Without it, never. */
  mayUnhook?(): boolean
  /**
   * Whether vehicle `owner` was hit just now by `by` (a hit the room accepted, or a Yoink grab
   * or fling), so a relayed 'off' for its cord to `by` was the room severing it. Looks only:
   * without it, or after a lost or late message, the cord shows the plain release.
   */
  severedBy?(owner: number, by: number): boolean
}

/**
 * Why a cord was let go, for its effect and the rules that hook in (see Bungee.letGo):
 *   released  its owner let go (G, a double tap, the button, a bot finishing)
 *   unhooked  the player it was tied to asked (their own Grapple, or a double tap of brake)
 *   severed   the grappler was hit with other gear (the gear lane's rule)
 *   snapped   stretched past its limit
 *   timedOut  held longer than bungee.timeout
 */
export type CordRelease = 'released' | 'unhooked' | 'severed' | 'snapped' | 'timedOut'

interface Hook {
  pos: THREE.Vector3
  vel: THREE.Vector3
  age: number
  travelled: number
  skipped: Set<number>
}

interface Cord {
  owner: number
  hook: Hook | null
  guide?: { target: BungeeVehicle; seq: number }
  /** Vehicle at the far end, or null for a ground anchor. */
  to: number | null
  /**
   * Which end of that vehicle the cord holds (#579): its rear tow receiver, or its front grapple
   * point when the puller was in front of it as the hook caught. Chosen once at the catch, so a
   * puller circling round a held vehicle does not make the cord hop from end to end.
   */
  toEnd: 'hitch' | 'nose'
  /**
   * Which end of the puller the cord leaves for a vehicle tow (#657): its front grapple point when
   * the hooked vehicle was ahead of it at the catch, else its rear tow receiver. Chosen once at
   * the catch so turning round a held vehicle does not make the cord hop. Ignored for static/flora
   * cords (always front nose), a towing Jet (centre of mass), and a Zorbed puller (outer shell).
   */
  fromEnd: 'hitch' | 'nose'
  /** Ground anchor, canonical, and its surface normal. */
  at: THREE.Vector3 | null
  reelRate?: number
  /** Optional springy flora body handle and rest-frame attachment offset when grappled to a plant. */
  floraHandle?: number
  floraLocal?: { x: number; y: number; z: number }
  /** Tied to a moving creature (#717): its key and the hook point in its own frame. `at` follows it. */
  mover?: { key: number; local: Vec3 }
  normal: THREE.Vector3
  rest: number
  since: number
  /** Game time this cord was last heard of, for another player's (UNHEARD). */
  heardAt: number
  /** For drawing: last pull, reduced mass and the free fall of the slack midpoint. */
  pull: number
  mass: number
  drop: number
  dropSpeed: number
  twang: number
  /** For drawing: +1 when the pull carries the owner toward the far end, -1 the far end toward the owner. */
  flow: number
  /** For drawing: how far the beads have run, metres, kept within PHASE_WRAP. */
  phase: number
  /** For drawing: the owner's paint the taut colour was made from, and that colour. */
  paint: { body: string; accent: string; rgb: number[] }
  /** Place in the shared tether buffers (tether.ts), or -1 when every place is taken. */
  slot: number
  /** The cord as last drawn, owner's end first, and its colour: where a release effect starts. */
  drawn: THREE.Vector3[] | null
  drawnRgb: number[]
  /** Per-end smoothed horizontal acceleration state for Zorbed maglev leveling & turn banking (#515). */
  maglevA: ZorbMaglevState
  maglevB: ZorbMaglevState
  /** Last seen vehicle instances and portal transit counts, so portal teleports snap cleanly without breaking swaps. */
  ownerVehicle?: BungeeVehicle
  ownerTeleportSeq: number
  targetVehicle?: BungeeVehicle
  targetTeleportSeq: number
}

/** A let-go cord fading in a slot of its own, and whose ends it reels back to. */
interface Loose {
  toEnd?: 'hitch' | 'nose'
  fromVehicle?: boolean
  fromEnd?: 'hitch' | 'nose'
  cord: LooseCord
  slot: number
  owner: number
  /** A severed cord's far vehicle, or null. */
  to: number | null
  /** A severed ground cord's anchor, or null. */
  anchor: THREE.Vector3 | null
}

/** The flash where a cord is severed or snaps: white gold. */
const FLASH_RGB = [4, 3.1, 1.6]
/** How much brighter a missed hook's sailing cord is drawn than the cord was. */
const SAIL_BRIGHT = 2

export const SEGMENTS = 24
/** Each layer's width grows with distance past this many metres per metre of width. */
const MIN_SCREEN = 0.03
/** The cord's strength slider is in multiples of this, whatever the world's gravity. */
const EARTH_G = 9.81
const raycasterScratch = new THREE.Raycaster()
const meshesScratch: THREE.Mesh[] = []

function isOpaqueMaterial(material: THREE.Material | THREE.Material[]): boolean {
  if (Array.isArray(material)) return material.some(isOpaqueMaterial)
  return !material.transparent && (material.opacity ?? 1) >= 0.95
}

/**
 * Reject grapple hits that strike only transparent meshes (canopies, force-field wings,
 * shields) without touching any opaque structural mesh along the ray segment.
 */
export function isTransparentOnlyHit(root: THREE.Object3D, origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): boolean {
  meshesScratch.length = 0
  let hasOpaque = false
  root.traverseVisible((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    if (obj.name.includes('plume') || obj.name.includes('thrust')) return
    meshesScratch.push(obj)
    if (isOpaqueMaterial(obj.material)) hasOpaque = true
  })
  // If the vehicle has only a placeholder fallback or no opaque hull meshes yet, do not reject hits.
  if (!meshesScratch.length || !hasOpaque) return false
  root.updateMatrixWorld(true)
  raycasterScratch.set(origin, dir)
  raycasterScratch.near = 0
  // Cover full vehicle length (e.g. 7.2 m Cyber Leviathan) along axial shots behind glass.
  raycasterScratch.far = maxDist + 10
  const hits = raycasterScratch.intersectObjects(meshesScratch, false)
  if (!hits.length) return false
  for (const hit of hits) {
    if (isOpaqueMaterial(hit.object instanceof THREE.Mesh ? hit.object.material : [])) return false
  }
  return true
}

function bodyCom(body: RAPIER.RigidBody, out = new THREE.Vector3()): THREE.Vector3 {
  const c = (body as { worldCom?: () => { x: number; y: number; z: number } }).worldCom?.() ?? body.translation()
  return out.set(c.x, c.y, c.z)
}

/** Muzzle, in the vehicle's frame when no cockpit is registered. */
export const BUNGEE_MUZZLE_UP = 1.1
export const BUNGEE_MUZZLE_AHEAD = 1.2
/** Straight ahead aim tilts up this much (radians) so a free cursor still reaches ledges. */
const LIFT = 0.12
const DOUBLE_TAP = 0.35
const RESEND = 2
/**
 * Someone else's cord on our vehicle is over once we have heard nothing of it for this long:
 * four resends. The room ends one whose owner went away, sooner; this is for when that word
 * never comes, so we are never left tied to a vehicle nobody is driving (#986).
 */
const UNHEARD = RESEND * 4
const SEND_GAP = 0.1

/**
 * A camera facing ribbon along a cord, drawn once per material. The Yoink's beam draws with
 * it; the Grapple's own cords are drawn by tether.ts.
 */
export class CordView {
  readonly group = new THREE.Group()
  readonly points = Array.from({ length: SEGMENTS + 1 }, () => new THREE.Vector3())
  private readonly layers: { geo: THREE.BufferGeometry; width: number }[] = []
  private readonly side = new THREE.Vector3()
  private readonly tan = new THREE.Vector3()
  private readonly view = new THREE.Vector3()

  constructor(mats: THREE.Material[], widths: number[]) {
    const index: number[] = []
    for (let i = 0; i < SEGMENTS; i++) {
      const a = i * 2
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
    mats.forEach((mat, k) => {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((SEGMENTS + 1) * 6), 3).setUsage(THREE.StreamDrawUsage))
      geo.setIndex(index)
      const mesh = new THREE.Mesh(geo, mat)
      mesh.frustumCulled = false
      mesh.renderOrder = k - 1
      this.group.add(mesh)
      this.layers.push({ geo, width: widths[k] })
    })
  }

  private readonly unitSide = new Float32Array((SEGMENTS + 1) * 3)
  private readonly viewDist = new Float32Array(SEGMENTS + 1)

  draw(camera: THREE.Vector3): void {
    const { side, tan, view, unitSide, viewDist } = this
    // Compute unit camera-facing ribbon normal and camera distance once across all layers.
    for (let i = 0; i <= SEGMENTS; i++) {
      const p = this.points[i]
      tan.subVectors(this.points[i < SEGMENTS ? i + 1 : SEGMENTS], this.points[i > 0 ? i - 1 : 0])
      view.subVectors(camera, p)
      viewDist[i] = view.length()
      side.crossVectors(tan, view).normalize()
      const i3 = i * 3
      unitSide[i3] = side.x; unitSide[i3 + 1] = side.y; unitSide[i3 + 2] = side.z
    }
    for (let li = 0; li < this.layers.length; li++) {
      const { geo, width } = this.layers[li]
      const pos = geo.getAttribute('position') as THREE.BufferAttribute
      const minScale = width * MIN_SCREEN
      for (let i = 0; i <= SEGMENTS; i++) {
        const p = this.points[i]
        // Never thinner than about two pixels: a far cord stays a visible line.
        const halfW = Math.max(width, viewDist[i] * minScale) * 0.5
        const i3 = i * 3
        const sx = unitSide[i3] * halfW, sy = unitSide[i3 + 1] * halfW, sz = unitSide[i3 + 2] * halfW
        pos.setXYZ(i * 2, p.x - sx, p.y - sy, p.z - sz)
        pos.setXYZ(i * 2 + 1, p.x + sx, p.y + sy, p.z + sz)
      }
      pos.needsUpdate = true
    }
  }

  dispose(): void {
    this.group.removeFromParent()
    for (const { geo } of this.layers) geo.dispose()
    retire(this.group)
  }
}

export class Bungee implements System {
  private readonly cords = new Map<number, Cord>()
  /** Let-go cords still fading (release.ts). Looks only. */
  private readonly loose: Loose[] = []
  private readonly shared: { look: TetherLook; release(): void }
  private readonly look: TetherLook
  /** This Bungee's landing marker in the shared look, or -1 (bots aim without one). */
  private readonly marker: number
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
  /** Scratch for drawing, so a frame allocates nothing per cord. */
  private readonly points = Array.from({ length: TETHER_SEGMENTS + 1 }, () => new THREE.Vector3())
  private readonly drawA = new THREE.Vector3()
  private readonly drawB = new THREE.Vector3()
  private readonly drawSide = new THREE.Vector3()
  private readonly rgb = [0, 0, 0]
  private readonly sailRgb = [0, 0, 0]

  private fireWas = false
  /**
   * The player's press, held (heldFire.ts): a launch refused while the Grapple recharges goes
   * as soon as it is ready. Once it has gone, holding reels in, as it always has.
   */
  private readonly trigger = new HeldFire()
  private waiting = false
  private lastPress = -Infinity
  private brakeWas = false
  private lastBrake = -Infinity
  private readyAt = 0
  private readonly keys = new Set<string>()
  private padWas = { release: false }
  private sentAt = -Infinity
  private sentRest = 0
  private keepSlack = false
  private readonly unbind: (() => void)[] = []
  /** Reel held from a button (see setReel): -1 reels in, 1 lets out, 0 does neither. */
  reel: -1 | 0 | 1 = 0
  /** Counts for automated checks. */
  stats = { launched: 0, attachedGround: 0, attachedVehicle: 0, released: 0, unhooked: 0, severed: 0, snapped: 0, timedOut: 0 }

  constructor(private readonly game: Game, private readonly hooks: BungeeHooks, target: Window = window) {
    this.shared = sharedLook(game, 'bungee', () => new TetherLook(game))
    this.look = this.shared.look
    this.marker = hooks.control ? -1 : this.look.takeMarker()
    if (hooks.control) return
    const isEditable = (el: EventTarget | null): boolean =>
      typeof HTMLElement !== 'undefined' && el instanceof HTMLElement
      && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      if (game.input.suspended || game.input.typing) return
      if (isEditable(e.target)) return
      if (e.code === 'KeyX' && this.hooks.inHand() && this.attached) this.keys.add(e.code)
      if (e.code === 'KeyG') this.letGo('released')
    }
    const onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code)
    const onBlur = () => this.keys.clear()
    target.addEventListener('keydown', onKeyDown)
    target.addEventListener('keyup', onKeyUp)
    target.addEventListener('blur', onBlur)
    this.unbind.push(
      () => target.removeEventListener?.('keydown', onKeyDown),
      () => target.removeEventListener?.('keyup', onKeyUp),
      () => target.removeEventListener?.('blur', onBlur),
    )
    const unsubClear = game.input?.onClear?.(() => { this.keys.clear(); this.reel = 0 })
    if (unsubClear) this.unbind.push(unsubClear)
  }

  /** The local player's cord, if any. */
  get mine(): Cord | undefined {
    return this.cords.get(this.hooks.self())
  }

  /** Anyone's cord as this client sees it: hook in the air, tied to vehicle `to`, or null. */
  cordOf(owner: number): { flying: boolean; to: number | null } | null {
    const c = this.cords.get(owner)
    return c ? { flying: Boolean(c.hook), to: c.hook ? null : c.to } : null
  }

  /** True while the local player's cord is attached. For the HUD. */
  get attached(): boolean {
    const c = this.mine
    return Boolean(c && !c.hook)
  }

  /** Metres of cord out on the local player's cord, or 0. */
  get cordLength(): number {
    return this.attached ? this.mine!.rest : 0
  }

  /** Active grapple reach in metres: hook travel in flight or actual anchor span while attached. */
  get activeLength(): number {
    const c = this.mine
    if (!c) return 0
    if (c.hook) return c.hook.travelled
    return this.attachedLength(c)
  }

  /** 0 to 1: active grapple length divided by bungee.length, for the gear selector ring gauge. */
  get lengthRatio(): number {
    return Math.min(1, Math.max(0, this.activeLength / Math.max(1, bungeeLength.value)))
  }

  /** 0 to 1: how hard the local player's attached cord pulls. For sound and the HUD. */
  get tension(): number {
    const c = this.mine
    return c && !c.hook ? cordGlow(c.pull, c.mass, this.tuning()) : 0
  }

  /**
   * Hold the reel from a button: -1 reels in, 1 lets out, 0 stops. Never touches the tag
   * control, so a touch button can never launch a new hook. Cleared when the cord goes.
   */
  setReel(direction: -1 | 0 | 1): void {
    this.reel = direction
  }

  /** Hold attached vehicle cords with gentle positive slack (zero pull, e.g. solar campfire charging). */
  setSlack(on: boolean): void {
    this.keepSlack = on
  }

  private readonly tuningScratch: CordTuning = { omega: 0, zeta: 0, maxAccel: 0 }
  private readonly maglevTuningScratch: ZorbMaglevTuning = { kp: 10, kd: 4.5, bankGain: 0.45, maxBankRad: 22 * Math.PI / 180, groundScale: 0.22 }
  private readonly maglevDelta = { x: 0, y: 0, z: 0 }
  private readonly maglevAngvel = { x: 0, y: 0, z: 0 }
  private readonly impulseScratch = { x: 0, y: 0, z: 0 }

  private readonly shortScratch: CordTuning = { omega: 0, zeta: 0, maxAccel: 0 }
  private readonly sharkTuningScratch: CordTuning = { omega: 0, zeta: 0, maxAccel: 0 }
  /** A cord tied to a whale shark (#717): stiffer and stronger than the cord's own, so a breach yanks. */
  private sharkTuning(): CordTuning {
    const t = this.tuning()
    this.sharkTuningScratch.omega = Math.max(t.omega, whaleSharkTowStiffness.value)
    this.sharkTuningScratch.zeta = t.zeta
    this.sharkTuningScratch.maxAccel = Math.max(t.maxAccel, whaleSharkTowPull.value * EARTH_G)
    return this.sharkTuningScratch
  }

  private tuning(): CordTuning {
    this.tuningScratch.omega = bungeeStiffness.value
    this.tuningScratch.zeta = bungeeDamping.value
    this.tuningScratch.maxAccel = bungeeMaxPull.value * EARTH_G
    return this.tuningScratch
  }

  /**
   * Launch the local player's hook where they aim, or along `direction` (world, any length)
   * for automated checks.
   */
  launch(direction?: [number, number, number]): boolean {
    const me = this.hooks.vehicleOf(this.hooks.self())
    if (!me || !bungeeAllowed.value || this.mine || this.game.time < this.readyAt) return false
    // From the nose tip (issue 452), or the outer Zorb shell facing the aim direction (#515).
    const aim = this.shotAim(me)
    if (direction) {
      const dx = direction[0], dy = direction[1], dz = direction[2]
      const lenSq = dx * dx + dy * dy + dz * dz
      if (Number.isFinite(lenSq) && lenSq > 1e-8) {
        const inv = 1 / Math.sqrt(lenSq)
        aim.d.set(dx * inv, dy * inv, dz * inv)
      }
    }
    if (aim.d.lengthSq() < 1e-8 || !Number.isFinite(aim.d.lengthSq())) aim.d.set(0, 0, -1)
    const lock = !direction && !this.daydreaming() ? this.lockVehicle(me, aim) : undefined
    if (me.zorbed && me.zorb && me.zorb.radius > 0) {
      me.zorb.centre(aim.o).addScaledVector(aim.d, me.zorb.radius)
    }
    if (me.kind === 'rey' && me.rig && !me.zorbed) {
      if (!direction) this.assist(me, aim)
      const at = this.launchTarget.copy(aim.o).addScaledVector(aim.d, bungeeLength.value)
      // A scripted shot, like a cursor shot, names a ray at the nose.
      // Aim from the offset wrist through that ray's first target.
      const hit = direction ? castAim(this.game, aim.o, aim.d, bungeeLength.value, me.body)?.point : aim.point
      if (hit) at.copy(hit)
      me.rig.getGrappleMuzzleWorld(aim.o, at)
      if (hit && at.distanceToSquared(aim.o) > .01) aim.d.subVectors(at, aim.o).normalize()
    }
    const vel = this.launchVelocity(aim.o, aim.d, me.body, new THREE.Vector3())
    this.startHook(this.hooks.self(), aim.o, vel)
    this.stats.launched++
    if (lock) this.cords.get(this.hooks.self())!.guide = { target: lock, seq: lock.teleportSeq ?? 0 }
    this.hooks.cue?.('bungeeLaunch', aim.o)
    this.hooks.send?.({ s: 'hook', o: this.canonical(aim.o), d: [vel.x, vel.y, vel.z], t: this.hooks.now() })
    return true
  }

  /**
   * Let go of this Bungee's own cord. The one place a cord is let go, whatever the reason:
   * the release effect and any rule about why it went hook in here.
   */
  letGo(why: CordRelease = 'released'): void {
    const c = this.mine
    if (!c) return
    this.stats[why]++
    const me = this.hooks.vehicleOf(c.owner)
    const move = me?.traversal
    if (why === 'released' && me && move?.attached && !move.cliff.mode && !me.zorbed &&
      !me.isHoverboarding && me.body.isValid()) {
      const boost = move.swing.release(me.body.linvel(), this.launchTarget)
      if (boost.lengthSq()) me.body.applyImpulse(boost.multiplyScalar(massOf(me.body)), true)
    }
    // A loaded board release adds a little lift to clear the lip.
    if (why === 'released' && me?.kind === 'rey' && me.isHoverboarding && !me.zorbed &&
      me.wheelsGrounded && !c.hook && c.pull > 0 && me.body.isValid()) {
      const v = me.body.linvel()
      if (v.y < 1 && Math.hypot(v.x, v.z) > 2) {
        me.body.applyImpulse({ x: 0, y: .85 * massOf(me.body), z: 0 }, true)
      }
    }
    if (me) this.hooks.cue?.('bungeeRelease', me.object.position)
    // A hook still in flight sails away with its cord; an attached cord whips back. The effect
    // takes a free slot if there is one, and the cord is let go whether or not there was.
    this.loosen(c, c.hook ? 'sail' : why)
    this.remove(c.owner)
    this.readyAt = this.game.time + bungeeCooldown.value
    this.hooks.send?.({ s: 'off' })
  }

  /**
   * The sever rule on this side (the owner's rule: hitting a player who is grappling you with
   * other gear severs their cord). Let go of this Bungee's own cord if it is attached to
   * vehicle `by`. The room drops the cord too; this gives the owner the reason and its effect.
   */
  severIfTiedTo(by: number): boolean {
    const c = this.mine
    if (!c || c.hook || c.to !== by) return false
    this.letGo('severed')
    return true
  }

  /** How a cord let go by a relayed 'off' should look: severed if a hit from its far end came just before. */
  private relayedKind(c: Cord): LooseKind {
    if (c.hook) return 'sail'
    return c.to !== null && this.hooks.severedBy?.(c.owner, c.to) ? 'severed' : 'released'
  }

  /** Start a let-go cord's effect from where it was last drawn, in a free slot if there is one. */
  private loosen(c: Cord, kind: LooseKind): void {
    const life = kind === 'sail' ? grappleSailTime.value : grappleReleaseTime.value
    if (!(life > 0) || !c.drawn || c.drawn.length !== this.look.segments + 1) return
    const slot = this.look.takeCord()
    if (slot < 0) return
    const n = c.drawn.length - 1
    const anchor = kind === 'severed' && c.to === null ? c.drawn[n].clone() : null
    this.loose.push({
      cord: new LooseCord(c.drawn, kind, life, c.drawnRgb.slice(), c.phase, c.hook?.vel),
      slot, owner: c.owner, to: kind === 'severed' ? c.to : null, toEnd: c.toEnd,
      fromVehicle: !c.hook && c.to !== null, fromEnd: c.fromEnd, anchor,
    })
  }

  /** Let-go cords fading, and how each was let go, for automated checks. */
  get fading(): LooseKind[] { return this.loose.map(l => l.cord.kind) }

  private dropLoose(): void {
    for (const l of this.loose) this.look.freeCord(l.slot)
    this.loose.length = 0
  }

  /** Drop the cord and clear the input edge when a controller is interrupted. */
  cancel(): void {
    this.letGo()
    this.keys.clear()
    this.reel = 0
    this.keepSlack = false
    this.fireWas = false; this.trigger.clear(); this.waiting = false
    this.lastPress = -Infinity
  }

  /**
   * Drop every live cord and hook, the player's and everyone else's, and forget held input.
   * For a world change, leaving the world or the room, or the vehicle being replaced: a
   * ground anchor is a point in the old world and means nothing in the next one. The
   * player's own cord is reported off so the room and the others drop it too. No cooldown:
   * this is not a release the player chose. Shared materials are kept (see warm.ts).
   */
  reset(): void {
    const had = this.mine !== undefined
    for (const id of [...this.cords.keys()]) this.remove(id)
    this.dropLoose()
    if (had) this.hooks.send?.({ s: 'off' })
    this.keepSlack = false
    this.fireWas = false; this.trigger.clear(); this.waiting = false
    this.lastPress = -Infinity
    this.readyAt = 0
    this.keys.clear()
    this.padWas.release = false
    this.sentAt = -Infinity
    this.sentRest = 0
    this.look.showMarker(this.marker, false)
    this.look.flush()
  }

  /** Live cords and hooks, by owner, for automated checks. */
  get count(): number {
    let parts = this.cords.size
    // A hook in flight, and a ground anchor, each count once more, as their meshes used to.
    for (const c of this.cords.values()) if (c.hook || c.at) parts++
    return parts
  }

  /** Another player's cord, as relayed. `age` is seconds since it was sent. */
  applyRemote(from: number, wire: CordWire, age = 0): void {
    if (from === this.hooks.self()) {
      // The room dropped our cord (it severed it, or the far end left) before we let go ourselves.
      if (wire.s === 'off') {
        const c = this.cords.get(from)
        if (c) this.loosen(c, this.relayedKind(c))
        this.remove(from); this.readyAt = this.game.time + bungeeCooldown.value
      }
      return
    }
    if (wire.s === 'off') {
      const c = this.cords.get(from)
      if (c) this.loosen(c, this.relayedKind(c))
      this.remove(from)
      return
    }
    if (wire.s === 'hook') {
      this.remove(from)
      if (!wire.o.every(Number.isFinite) || !wire.d.every(Number.isFinite)) return
      const dLenSq = wire.d[0] * wire.d[0] + wire.d[1] * wire.d[1] + wire.d[2] * wire.d[2]
      if (!(dLenSq > 1e-6) || !Number.isFinite(dLenSq)) return
      const o = this.nearest(new THREE.Vector3(...wire.o))
      const c = this.startHook(from, o, new THREE.Vector3(...wire.d))
      // Replay the flight it missed, but never let a remote hook decide what it caught: the
      // owner does, and says so with an 'on'.
      const hook = c.hook!
      const dt = Number.isFinite(age) ? THREE.MathUtils.clamp(age, 0, 1) : 0
      hook.travelled = this.advanceHook(hook, dt)
      return
    }
    if (!this.plausible(from, wire)) { this.remove(from); return }
    let c = this.cords.get(from)
    if (!c) c = this.makeCord(from)
    c.hook = null
    c.heardAt = this.game.time
    c.to = wire.to ?? null
    c.toEnd = wire.e === 'nose' ? 'nose' : 'hitch'
    c.fromEnd = wire.to !== undefined ? (wire.oe === 'nose' ? 'nose' : 'hitch') : 'nose'
    c.at = wire.at ? new THREE.Vector3(...wire.at) : null
    const wasMover = c.mover?.key
    c.mover = wire.to === undefined && wire.sh !== undefined && wire.sn ? { key: wire.sh, local: [wire.sn[0], wire.sn[1], wire.sn[2]] } : undefined
    if (c.mover && wasMover !== c.mover.key) this.hooks.movers?.()?.held?.(c.mover.key, true)
    c.floraHandle = undefined
    c.floraLocal = undefined
    if (wire.n) c.normal.set(...wire.n)
    if (c.rest === 0 || Math.abs(c.rest - wire.r) > 0.01) {
      if (c.rest === 0) { c.twang = 1; c.since = this.game.time }
      c.rest = wire.r
    }
  }

  /**
   * A relayed attached cord we are willing to draw and pull on. The room checks reach
   * against where it last saw the sender, but a cord can still arrive from before a world
   * change, or from a client on a stale world. Anything non-finite, longer than the longest
   * cord the sliders allow, or anchored further from its owner than that cord could stretch
   * before snapping, is dropped. The bound is deliberately generous: it rejects nonsense,
   * not a cord that is merely taut.
   */
  private plausible(from: number, wire: Extract<CordWire, { s: 'on' }>): boolean {
    const longest = bungeeLength.def.max ?? bungeeLength.value
    if (!Number.isFinite(wire.r) || wire.r < 0 || wire.r > longest + 1) return false
    if (wire.n && !wire.n.every(Number.isFinite)) return false
    if (wire.to !== undefined) return Number.isFinite(wire.to)
    if (wire.sh !== undefined && (!Number.isInteger(wire.sh) || !wire.sn || !wire.sn.every(v => Number.isFinite(v) && Math.abs(v) < 40))) return false
    if (!wire.at || !wire.at.every(Number.isFinite)) return false
    const owner = this.hooks.vehicleOf(from)
    // Not here yet: nothing to measure from, and nothing is pulled or drawn until it is.
    if (!owner) return true
    const a = this.ownerEnd(owner, new THREE.Vector3())
    return this.nearestTo(new THREE.Vector3(...wire.at), a).distanceTo(a) <= longest * bungeeSnap.value
  }

  /** Owners of attached cords tied to the local player's vehicle (someone else's Grapple on us). */
  hookedBy(): number[] {
    const self = this.hooks.self(), out: number[] = []
    for (const c of this.cords.values()) if (c.owner !== self && !c.hook && c.to === self) out.push(c.owner)
    return out
  }

  /** A player left: drop their cord, and any cord tied to them. */
  forget(id: number): void {
    this.remove(id)
    for (const c of [...this.cords.values()]) if (c.to === id) {
      if (c.owner === this.hooks.self()) this.letGo('released')
      else this.remove(c.owner)
    }
  }

  private readonly cordScratch: Cord[] = []
  private looseBaseSurface: CordSurface | undefined
  private looseCeilingY = Infinity
  private looseCavernFloor = -Infinity
  private readonly looseGround = (x: number, z: number): number => {
    const ext = this.looseBaseSurface!.heightAt(x, z)
    return ext <= this.looseCeilingY ? ext : this.looseCavernFloor
  }
  private cavernBaseSurface: CordSurface | undefined
  private cavernCeilingY = Infinity
  private cavernFloorY = -Infinity
  private readonly cavernSurface: CordSurface = {
    heightAt: (x: number, z: number): number => {
      const ext = this.cavernBaseSurface!.heightAt(x, z)
      return ext <= this.cavernCeilingY ? ext : this.cavernFloorY
    },
    cellSize: () => this.cavernBaseSurface!.cellSize(),
    origin: () => this.cavernBaseSurface!.origin(),
  }
  private readonly floorRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })
  private wasDrawing = true

  /** Cast straight down in 3D Rapier to locate a cavern or bridge floor beneath an under-roof point. */
  private floorBelow(x: number, y: number, z: number, maxDist = 24): number {
    const world = this.game.world
    if (!world || typeof world.castRay !== 'function') return -Infinity
    this.floorRay.origin.x = x
    this.floorRay.origin.y = y + 0.35
    this.floorRay.origin.z = z
    const hit = world.castRay(
      this.floorRay, maxDist, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      groups(GROUP_ALL, GROUP_TERRAIN),
    )
    return hit ? y + 0.35 - hit.timeOfImpact : -Infinity
  }

  /**
   * Return the visual drape surface for cord endpoints `a` and `b`. Outside caverns this is the
   * exterior heightfield unchanged; when either endpoint sits beneath an exterior hill roof or
   * stacked crossing (#705), keep exterior draping outside the mouth while substituting the real
   * 3D Rapier cavern floor wherever the exterior heightfield lies overhead.
   */
  private drapeSurfaceFor(a: THREE.Vector3, b: THREE.Vector3): CordSurface | undefined {
    const base = this.hooks.surface
    if (!base) return undefined
    const extA = base.heightAt(a.x, a.z)
    const extB = base.heightAt(b.x, b.z)
    if (a.y >= extA - 1.25 && b.y >= extB - 1.25) return base
    const low = a.y <= b.y ? a : b
    const highY = a.y >= b.y ? a.y : b.y
    const floor = this.floorBelow(low.x, low.y, low.z)
    this.cavernBaseSurface = base
    this.cavernCeilingY = highY + 1.25
    this.cavernFloorY = Number.isFinite(floor) ? Math.min(floor, low.y) : -Infinity
    return this.cavernSurface
  }

  fixedUpdate(dt: number): void {
    if (!bungeeAllowed.value) {
      if (this.cords.size) for (const id of [...this.cords.keys()]) this.remove(id)
      return
    }
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    this.controls(safeDt)
    if (this.cords.size && safeDt > 0) {
      const snap = this.cordScratch
      snap.length = 0
      for (const c of this.cords.values()) snap.push(c)
      for (let i = 0; i < snap.length; i++) {
        const c = snap[i]
        if (c.hook) this.flyHook(c, safeDt)
        else this.pullCord(c, safeDt)
      }
      snap.length = 0
    }
    this.report()
  }

  /** Blend between physics steps for this frame, for drawing from vehicles not yet updated. */
  private alpha = 1
  private readonly launchTarget = new THREE.Vector3()
  private readonly vehicleAim = new VehicleAim()
  private readonly receiver = new THREE.Vector3()
  private readonly bearing = new THREE.Vector3()
  private pointing = false

  private shotAim(me: BungeeVehicle) {
    return aimFrom(this.game, me.body, bungeeLength.value, BUNGEE_MUZZLE_UP, BUNGEE_MUZZLE_AHEAD, LIFT, !this.hooks.control, noseWorld(me, this.noseAim))
  }

  private track(me: BungeeVehicle, aim: ReturnType<typeof aimFrom>) {
    this.pointing = !!me.rig && !!this.lockVehicle(me, aim)
    if (this.pointing) me.rig!.getGrappleMuzzleWorld(aim.o, this.vehicleAim.hitch)
  }

  private lockVehicle(me: BungeeVehicle, aim: ReturnType<typeof aimFrom>) {
    return this.vehicleAim.pick(this.hooks, me, aim, (dir, distance, handle) => {
      const first = this.castHook(aim.o, dir, distance, me.body)
      return !first || first.handle === handle
    })
  }

  private equipped?: BungeeVehicle['rig']

  update(dt: number, alpha = 1): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    this.alpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
    const aiming = this.marker >= 0 && !this.hooks.control && bungeeAllowed.value && this.hooks.inHand() && !this.mine && !this.daydreaming()
    // The landing ring shares its mesh with live tether sparks. Keep the
    // equipment and cord in the shot and clear only the marker slot.
    const needReticle = aiming && !this.game.capturing
    if (!this.hooks.control) {
      const me = this.hooks.vehicleOf(this.hooks.self())
      const rig = me?.kind === 'rey' && !me.zorbed && (aiming || this.mine) ? me.rig : undefined
      if (this.equipped !== rig) this.equipped?.setGrappleEquipped(false)
      this.equipped = rig
      rig?.setGrappleEquipped(true)
      this.pointing = false
      if (aiming && rig && me && this.game.capturing) this.track(me, this.shotAim(me))
    }
    if (this.cords.size === 0 && this.loose.length === 0 && !needReticle) {
      if (this.wasDrawing) {
        this.wasDrawing = false
        if (this.marker >= 0) this.look.showMarker(this.marker, false)
        this.look.flush()
      }
      this.look.hideIdle()
      return
    }
    this.wasDrawing = true
    const camPos = this.look.begin(this.game.camera, this.game.time)
    if (this.cords.size) {
      const t = this.tuning()
      for (const c of this.cords.values()) this.drawCord(c, safeDt, camPos, t)
    }
    if (this.loose.length) this.drawLoose(safeDt)
    this.drawReticle(camPos, needReticle)
    this.look.flush()
  }

  dispose(): void {
    this.equipped?.setGrappleEquipped(false)
    for (const off of this.unbind.splice(0)) off()
    this.keys.clear()
    this.reel = 0
    for (const id of [...this.cords.keys()]) this.remove(id)
    this.dropLoose()
    this.look.freeMarker(this.marker)
    this.look.flush()
    this.shared.release()
  }

  // ---------------------------------------------------------------------------------------

  private controls(dt: number): void {
    const input = this.game.input.state
    const inHand = this.hooks.inHand()
    const control = this.hooks.control?.()
    const inputBlocked = !control && (this.game.input.suspended || this.game.input.typing)
    let fire: boolean, pressed: boolean
    if (control) {
      // A bot: as always.
      fire = inHand && control.fire
      pressed = fire && !this.fireWas
      this.fireWas = fire
    } else {
      pressed = this.trigger.step(!inputBlocked && input.fire, inHand).pressed
      fire = this.trigger.held
      if (!fire) this.waiting = false
    }
    let pad: Gamepad | null = null
    if (!this.hooks.control && !inputBlocked) {
      const pads = readGamepads()
      for (let i = 0; i < pads.length; i++) { const p = pads[i]; if (p && p.connected) { pad = p; break } }
    }
    const padOut = Boolean(pad?.buttons[4]?.pressed)
    const padRelease = Boolean(pad?.buttons[5]?.pressed)
    if (padRelease && !this.padWas.release) this.letGo('released')
    this.padWas.release = padRelease

    // Tied to by someone else's cord: the grabbed player's ways out (the Foreman, 19 November
    // 2026). A double tap of brake asks every such cord's owner to let go, and so does the first
    // press of their own Grapple, instead of launching it. Never for a bot's Bungee (controlled).
    if (!this.hooks.control && !inputBlocked && this.hooks.mayUnhook?.()) {
      const on = this.hookedBy()
      const brake = input.brakes
      if (on.length && brake && !this.brakeWas) {
        if (this.game.time - this.lastBrake < DOUBLE_TAP) { for (const owner of on) this.hooks.unhook?.(owner); this.lastBrake = -Infinity }
        else this.lastBrake = this.game.time
      }
      this.brakeWas = brake
      // That press is spent on asking: holding on after it launches nothing, even once the cord
      // on us has gone (heldFire.ts); a new press does.
      if (on.length && pressed && !this.mine) { for (const owner of on) this.hooks.unhook?.(owner); this.lastPress = this.game.time; this.trigger.clear(); this.waiting = false; return }
    }

    const c = this.mine
    if (!c) {
      this.reel = 0
      if (pressed) { this.waiting = !this.launch(control?.direction) && !control; this.lastPress = this.game.time }
      else if (this.waiting && fire) this.waiting = !this.launch()
      return
    }
    if (c.hook) return
    if (this.teleported(c)) { this.letGo('snapped'); return }
    if (pressed && !control) {
      if (this.game.time - this.lastPress < DOUBLE_TAP) { this.letGo('released'); this.lastPress = -Infinity; return }
      this.lastPress = this.game.time
    }
    const length = this.attachedLength(c)
    const t = this.tuning()
    // Reeling in never winds the stretch past where the pull saturates: holding the reel
    // against a stuck load waits instead of storing an ever larger spring.
    const deepest = Math.max(bungeeMinLength.value, length - (t.maxAccel / (t.omega * t.omega)) * 1.1)
    c.reelRate = 0
    let rest = c.rest
    // The winch slows over the last few metres of a short cord (issue 530), so it brings a vehicle up to its anchor gently.
    if (fire || (!inputBlocked && inHand && this.reel < 0)) {
      const mult = grappleReelMultiplier(this.hooks.vehicleOf(c.owner)?.kind)
      c.reelRate = mult * bungeeReelSpeed.value
      rest = Math.max(deepest, rest - reelSpeedAt(rest, bungeeReelSpeed.value, bungeeMinLength.value) * mult * dt)
    }
    if (this.keepSlack && !fire) rest = Math.max(rest, length + 0.25)
    if (!inputBlocked && inHand && (this.keys.has('KeyX') || padOut || this.reel > 0)) {
      rest += bungeeReelSpeed.value * dt
      c.reelRate = -bungeeReelSpeed.value
    }
    c.rest = Math.min(bungeeLength.value, Math.max(bungeeMinLength.value, rest))

    const timeout = bungeeTimeout.value
    if (timeout > 0 && this.game.time - c.since > timeout) this.letGo('timedOut')
    // A cord tied to a whale shark never snaps (#717): a breach launch is the point of it, and
    // the player lets go when they choose (owner, 15 December 2026).
    else if (!c.mover && length > bungeeLength.value * bungeeSnap.value) this.letGo('snapped')
  }

  private startHook(owner: number, o: THREE.Vector3, vel: THREE.Vector3): Cord {
    const c = this.makeCord(owner)
    c.hook = { pos: o.clone(), vel: vel.clone(), age: 0, travelled: 0, skipped: new Set() }
    return c
  }

  private makeCord(owner: number): Cord {
    this.remove(owner)
    const ownerVehicle = this.hooks.vehicleOf(owner)
    const c: Cord = {
      owner, hook: null, to: null, toEnd: 'hitch', fromEnd: 'hitch', at: null, normal: new THREE.Vector3(0, 1, 0), rest: 0, since: this.game.time, heardAt: this.game.time,
      pull: 0, mass: 1, drop: 0, dropSpeed: 0, twang: 0, flow: 1, phase: 0, paint: { body: '', accent: '', rgb: [...TAUT_RGB] }, slot: this.look.takeCord(),
      drawn: null, drawnRgb: [...SLACK_RGB],
      maglevA: createZorbMaglevState(),
      maglevB: createZorbMaglevState(),
      ownerVehicle,
      ownerTeleportSeq: ownerVehicle?.teleportSeq ?? 0,
      targetVehicle: undefined,
      targetTeleportSeq: 0,
    }
    this.cords.set(owner, c)
    return c
  }

  private teleported(c: Cord): boolean {
    const owner = this.hooks.vehicleOf(c.owner)
    if (owner) {
      if (c.ownerVehicle !== owner) {
        c.ownerVehicle = owner
        c.ownerTeleportSeq = owner.teleportSeq ?? 0
      } else if ((owner.teleportSeq ?? 0) !== c.ownerTeleportSeq) {
        return true
      }
    }
    if (c.to !== null) {
      const other = this.hooks.vehicleOf(c.to)
      if (other) {
        if (c.targetVehicle !== other) {
          c.targetVehicle = other
          c.targetTeleportSeq = other.teleportSeq ?? 0
        } else if ((other.teleportSeq ?? 0) !== c.targetTeleportSeq) {
          return true
        }
      }
    }
    return false
  }

  private remove(owner: number): void {
    const c = this.cords.get(owner)
    if (!c) return
    if (c.owner === this.hooks.self()) c.ownerVehicle?.traversal?.detach()
    if (c.mover) this.hooks.movers?.()?.held?.(c.mover.key, false)
    this.look.freeCord(c.slot)
    this.cords.delete(owner)
  }

  private flyHook(c: Cord, dt: number): void {
    const h = c.hook!
    const owner = this.hooks.vehicleOf(c.owner)
    if (!owner) { this.remove(c.owner); return }
    if (c.guide) {
      const { target, seq } = c.guide
      if (!reyVehicleAimAssist.value || !bungeeVehicles.value || !target.body.isValid() ||
          (target.teleportSeq ?? 0) !== seq || this.hooks.idOfBody(target.body.handle) === null) {
        c.guide = undefined
      } else {
        // Follow the live receiver at hook speed. The ordinary sweep still
        // decides first contact, so an intervening wall catches the hook.
        hitchNear(target, h.pos, this.hooks.wrapSize(), this.receiver)
        this.bearing.subVectors(this.receiver, h.pos)
        const gravity = Math.max(0, -(this.game.world.gravity?.y ?? -worldGravity.value))
        if (!guideHook(this.bearing, bungeeHookSpeed.value, gravity, h.vel)) c.guide = undefined
      }
    }
    const ref = this.ownerEnd(owner, this.ctrlCom)
    const size = this.hooks.wrapSize()
    if (size > 0) {
      h.pos.x = nearestImage(h.pos.x, ref.x, size)
      h.pos.z = nearestImage(h.pos.z, ref.z, size)
    }
    const from = this.flyFrom.copy(h.pos)
    const dist = this.advanceHook(h, dt)
    const mine = c.owner === this.hooks.self()
    // Only the owner decides what its hook catches; a relayed hook just flies for show until
    // the owner's 'on' or 'off' arrives.
    const hit = mine ? this.castHook(from, this.flyDir, dist, owner.body, h.skipped) : null
    h.travelled += dist
    if (!hit) {
      if (h.travelled > bungeeLength.value * (mine ? 1 : 1.5)) {
        // A miss: the hook sails on with its cord (letGo makes the effect for our own).
        if (mine) this.letGo('released')
        else { this.loosen(c, 'sail'); this.remove(c.owner) }
      }
      return
    }
    h.pos.copy(hit.point)
    // A whale shark (#717): tie to the animal itself, which carries on with its own course.
    const mover = this.hooks.movers?.()?.catch(hit.collider, h.pos) ?? null
    const required = this.hooks.requiredMover?.()
    if (required !== undefined && mover?.key !== required) { this.letGo('released'); return }
    if (mover) { this.tieToMover(c, mover, hit.normal); return }
    const victim = hit.handle !== null ? this.hooks.idOfBody(hit.handle) : null
    // A loose physics body that is not a vehicle anchors where it was touched, like ground.
    if (victim !== null && !bungeeVehicles.value) { this.letGo('released'); return }
    c.hook = null
    const targetVehicle = victim !== null ? this.hooks.vehicleOf(victim) : undefined
    c.to = victim
    c.targetVehicle = targetVehicle
    c.targetTeleportSeq = targetVehicle?.teleportSeq ?? 0
    const tow = owner.kind === 'rey' && victim !== null && (isBotId(victim) || c.guide?.target === targetVehicle)
    c.toEnd = targetVehicle && !tow ? this.endFacing(targetVehicle, owner) : 'hitch'
    c.guide = undefined
    c.fromEnd = targetVehicle ? this.endFacing(owner, targetVehicle) : 'nose'
    c.at = victim === null ? this.canonical3(h.pos) : null
    c.mover = undefined
    c.floraHandle = undefined
    c.floraLocal = undefined
    if (victim === null && hit.handle !== null) {
      const local = { x: 0, y: 0, z: 0 }
      if (this.hooks.terrain?.()?.floraLocalOffset?.(hit.handle, h.pos, local)) {
        c.floraHandle = hit.handle
        c.floraLocal = local
      }
    }
    c.normal.copy(hit.normal)
    // The rope's length from the same body-local anchors the pull uses (#579: a vehicle's tow
    // receiver). The campfire's held cord keeps its slack on a vehicle, as before #579.
    const slack = this.keepSlack && victim !== null ? 0.25 : 0
    c.rest = Math.min(bungeeLength.value, Math.max(bungeeMinLength.value, this.attachedLength(c) + slack))
    c.since = this.game.time
    c.twang = 1
    if (victim === null) this.stats.attachedGround++
    else {
      this.stats.attachedVehicle++
      if (owner.onVehicleGrapple && !this.hooks.control) {
        const ends = this.ends(c, true)
        if (ends) owner.onVehicleGrapple(ends.b, ends.vb)
      }
    }
    this.hooks.cue?.('bungeeAttach', victim === null ? h.pos : this.spanB)
    this.send(c, true)
  }

  /** Tie an attached cord to a moving creature (#717), as an attach to the ground but following it. */
  private tieToMover(c: Cord, mover: { key: number; local: Vec3 }, normal: THREE.Vector3): void {
    const h = c.hook!
    c.hook = null
    c.to = null
    c.toEnd = 'hitch'
    c.fromEnd = 'nose'
    c.at = this.canonical3(h.pos)
    c.floraHandle = undefined
    c.floraLocal = undefined
    c.mover = { key: mover.key, local: [mover.local[0], mover.local[1], mover.local[2]] }
    c.normal.copy(normal)
    c.rest = Math.min(bungeeLength.value, Math.max(bungeeMinLength.value, this.attachedLength(c)))
    c.since = this.game.time
    c.twang = 1
    this.stats.attachedGround++
    this.hooks.movers?.()?.held?.(mover.key, true)
    this.hooks.cue?.('bungeeAttach', h.pos)
    this.send(c, true)
  }

  private readonly ctrlCom = new THREE.Vector3()
  private readonly flyFrom = new THREE.Vector3()
  private readonly flyDir = new THREE.Vector3()

  private gravity(): number {
    const y = this.game.world.gravity?.y
    return Number.isFinite(y) ? Math.max(0, -y) : worldGravity.value
  }

  /** Keep the crosshair and scripted shots on their target. Solve the lower arc
   * at the configured muzzle speed. Open sky or out of reach keeps the raw aim. */
  private launchVelocity(o: THREE.Vector3, d: THREE.Vector3, body: RAPIER.RigidBody, out: THREE.Vector3) {
    const speed = bungeeHookSpeed.value, g = this.gravity()
    out.copy(d).multiplyScalar(speed)
    if (!g) return out
    const hit = this.castHook(o, d, bungeeLength.value, body)
    if (!hit) return out
    const r2 = hit.point.distanceToSquared(o)
    const k = speed * speed - g * (hit.point.y - o.y)
    const disc = k * k - g * g * r2
    if (r2 > 1e-8 && k > 0 && disc >= 0) {
      const t = Math.sqrt(2 * r2 / (k + Math.sqrt(disc)))
      out.subVectors(hit.point, o).divideScalar(t)
      out.y += g * t / 2
    }
    return out
  }

  /** The midpoint velocity gives the exact displacement for constant gravity.
   * Sweep the segment between the two positions, including the first drop. */
  private advanceHook(h: Pick<Hook, 'pos' | 'vel' | 'age'>, dt: number): number {
    const dv = this.gravity() * dt
    const dir = this.flyDir.copy(h.vel)
    dir.y -= dv / 2
    const dist = dir.length() * dt
    h.pos.addScaledVector(dir, dt)
    dir.normalize()
    h.vel.y -= dv
    h.age += dt
    return dist
  }

  private readonly preview = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), age: 0 }

  private previewHit(o: THREE.Vector3, d: THREE.Vector3, body: RAPIER.RigidBody) {
    const h = this.preview
    h.pos.copy(o)
    h.age = 0
    this.launchVelocity(o, d, body, h.vel)
    // Limit the marker's chord error to 5 cm, without a physics tick per ray.
    const dt = Math.sqrt(0.4 / Math.max(this.gravity(), 0.01))
    let remaining = bungeeLength.value
    this.castSkipped.clear()
    for (let step = 0; step < 64 && remaining > 0; step++) {
      const from = this.flyFrom.copy(h.pos)
      const dist = this.advanceHook(h, dt)
      const hit = this.castHook(from, this.flyDir, Math.min(remaining, dist), body, this.castSkipped)
      if (hit) return hit
      remaining -= dist
    }
    return null
  }
  private readonly castOrigin = new THREE.Vector3()
  private readonly castSkipped = new Set<number>()
  private readonly castHit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), handle: null as number | null, collider: -1 }
  private castSelf = 0
  private castActiveSkipped: Set<number> = this.castSkipped
  private readonly castFilter = (col: RAPIER.Collider): boolean => {
    // A young whale shark (#717): the hook passes through as if it were water.
    if (this.hooks.movers?.()?.refuses(col.handle)) return false
    const p = col.parent()
    if (col.isSensor()) return Boolean(p && this.hooks.terrain?.()?.hasFloraBody?.(p.handle))
    if (!p) return true
    if (this.hooks.idOfBody(p.handle) === this.castSelf) return false
    return !this.castActiveSkipped.has(p.handle)
  }

  private castHook(from: THREE.Vector3, dir: THREE.Vector3, dist: number, skip: RAPIER.RigidBody, skipped?: Set<number>) {
    this.castSelf = this.hooks.self()
    let activeSkipped = skipped
    if (!activeSkipped) {
      this.castSkipped.clear()
      activeSkipped = this.castSkipped
    }
    this.castActiveSkipped = activeSkipped
    let remaining = dist
    const origin = this.castOrigin.copy(from)
    const ro = this.ray.origin
    const rd = this.ray.dir
    rd.x = dir.x; rd.y = dir.y; rd.z = dir.z
    for (let attempt = 0; attempt < 4 && remaining > 0.01; attempt++) {
      ro.x = origin.x; ro.y = origin.y; ro.z = origin.z
      const hit = this.game.world.castRayAndGetNormal(
        this.ray, remaining, true, undefined, groups(GROUP_PROJECTILE, GROUP_ALL & ~GROUP_LIQUID),
        undefined, skip, this.castFilter,
      )
      // The hitch can sit outside the collision hull. Give only the fired,
      // guided hook a receiver there, never a preview ray or a remote hook.
      const cord = skipped ? this.mine : undefined
      if (cord?.guide && cord.hook && cord.hook.skipped === skipped) {
        const distance = from.distanceTo(this.receiver)
        if (distance <= dist && distance + cord.hook.travelled <= bungeeLength.value &&
            (!hit || distance < hit.timeOfImpact)) {
          const receiver = this.castHit
          receiver.point.copy(this.receiver)
          receiver.normal.copy(dir).negate()
          receiver.handle = cord.guide.target.body.handle
          receiver.collider = -1
          return receiver
        }
      }
      if (!hit) return null
      const parent = hit.collider.parent()
      const handle = parent && !parent.isFixed() ? parent.handle : null
      const victim = handle !== null ? this.hooks.idOfBody(handle) : null
      if (victim !== null) {
        const target = this.hooks.vehicleOf(victim)
        if (target && isTransparentOnlyHit(target.object, origin, dir, hit.timeOfImpact)) {
          activeSkipped.add(handle!)
          const advance = Math.min(remaining, hit.timeOfImpact + 0.02)
          origin.addScaledVector(dir, advance)
          remaining -= advance
          continue
        }
      }
      const res = this.castHit
      res.point.copy(origin).addScaledVector(dir, hit.timeOfImpact)
      res.normal.set(hit.normal.x, hit.normal.y, hit.normal.z)
      res.handle = handle
      res.collider = hit.collider.handle
      return res
    }
    return null
  }

  private readonly pullA = new THREE.Vector3()
  private readonly pullVa = new THREE.Vector3()
  private readonly pullB = new THREE.Vector3()
  private readonly pullVb = new THREE.Vector3()
  private readonly pullDir = new THREE.Vector3()
  private readonly pullEnds = { a: this.pullA, va: this.pullVa, b: this.pullB, vb: this.pullVb, ma: 0, mb: 0 }
  private readonly spanB = new THREE.Vector3()

  /** The two ends of a cord, near each other in the wrapping world, from this client's view. */
  private ends(c: Cord, predicted: boolean): { a: THREE.Vector3; va: THREE.Vector3; b: THREE.Vector3; vb: THREE.Vector3; ma: number; mb: number } | null {
    const owner = this.hooks.vehicleOf(c.owner)
    if (!owner) return null
    const la = owner.body.linvel()
    const toVehicle = c.to !== null
    const jetTow = toVehicle && owner.kind === 'jet'
    const shell = owner.zorbed && !jetTow
    const a = this.ownerEnd(owner, this.pullA, toVehicle, undefined, c.fromEnd)
    const va = this.pullVa.set(la.x, la.y, la.z)
    if (!shell && !jetTow) pointVelocity(la, owner.body.angvel(), bodyCom(owner.body, this.pullCom), a, va)
    if (predicted) predictInto(a, va, this.hooks.lagOf(c.owner))
    const ma = massOf(owner.body)
    const out = this.pullEnds
    out.ma = ma
    if (c.to === null) {
      if (c.mover) {
        // A whale shark (#717): its own place and true velocity, and infinite mass.
        if (!this.hooks.movers?.()?.anchor(c.mover.key, c.mover.local, this.pullB, this.pullVb)) return null
        const size = this.hooks.wrapSize()
        if (size > 0) {
          this.pullB.x = nearestImage(this.pullB.x, a.x, size)
          this.pullB.z = nearestImage(this.pullB.z, a.z, size)
        }
        c.at = this.canonical3(this.pullB)
        out.mb = Infinity
        if (shell && owner.zorb && owner.zorb.radius > 0) zorbShellPoint(a, this.pullB, owner.zorb.radius, a)
        return out
      }
      if (c.floraHandle !== undefined && c.floraLocal && this.hooks.terrain?.()?.floraAnchorWorld?.(c.floraHandle, c.floraLocal, this.pullB)) {
        const size = this.hooks.wrapSize()
        if (size > 0) {
          this.pullB.x = nearestImage(this.pullB.x, a.x, size)
          this.pullB.z = nearestImage(this.pullB.z, a.z, size)
        }
        if (c.at) c.at.copy(this.canonical3(this.pullB))
        this.pullVb.set(0, 0, 0)
        out.mb = Infinity
        if (shell && owner.zorb && owner.zorb.radius > 0) zorbShellPoint(a, this.pullB, owner.zorb.radius, a)
        return out
      }
      if (!c.at) return null
      this.nearestTo(c.at, a, this.pullB)
      this.pullVb.set(0, 0, 0)
      out.mb = Infinity
      if (shell && owner.zorb && owner.zorb.radius > 0) zorbShellPoint(a, this.pullB, owner.zorb.radius, a)
      return out
    }
    const other = this.hooks.vehicleOf(c.to)
    if (!other) return null
    const lb = other.body.linvel()
    const b = this.targetEnd(other, c.toEnd, this.pullB)
    const vb = this.pullVb
    pointVelocity(lb, other.body.angvel(), bodyCom(other.body, this.pullCom), b, vb)
    if (predicted) predictInto(b, vb, this.hooks.lagOf(c.to))
    const size = this.hooks.wrapSize()
    if (size > 0) { b.x = a.x + wrapDelta(a.x, b.x, size); b.z = a.z + wrapDelta(a.z, b.z, size) }
    if (shell && owner.zorb && owner.zorb.radius > 0) zorbShellPoint(a, b, owner.zorb.radius, a)
    out.mb = massOf(other.body)
    return out
  }

  private pullCord(c: Cord, dt: number): void {
    if (this.teleported(c)) {
      if (c.owner === this.hooks.self()) this.letGo('snapped')
      else { this.loosen(c, 'snapped'); this.remove(c.owner) }
      return
    }
    if (c.to !== null && !this.hooks.vehicleOf(c.to)) {
      if (c.owner === this.hooks.self()) this.letGo('released')
      return
    }
    // A creature that is gone from this world (a new world, or none drawn): the cord lets go.
    if (c.mover && !this.hooks.movers?.()?.anchor(c.mover.key, c.mover.local, this.pullB, this.pullVb)) {
      if (c.owner === this.hooks.self()) this.letGo('released')
      return
    }
    const ownsA = this.hooks.owns(c.owner)
    const ownsB = c.to !== null && this.hooks.owns(c.to)
    if (ownsB && c.owner !== this.hooks.self() && this.game.time - c.heardAt > UNHEARD) {
      this.loosen(c, 'released')
      this.remove(c.owner)
      return
    }
    const e = this.ends(c, true)
    if (!e) return
    const owner = this.hooks.vehicleOf(c.owner)!
    // Apply smooth maglev leveling & centrifugal turn banking whenever Zorbed + tethered (#515),
    // even across brief slack moments so aerial tours feel poised like a hot-air balloon meets F1.
    const jetTow = c.to !== null && owner.kind === 'jet'
    if (ownsA && owner.zorbed && !jetTow) this.applyZorbMaglev(owner, c.maglevA, dt)
    else c.maglevA.valid = false
    const other = c.to !== null ? this.hooks.vehicleOf(c.to) : undefined
    if (ownsB && other?.zorbed) this.applyZorbMaglev(other, c.maglevB, dt)
    else c.maglevB.valid = false

    const move = owner.traversal
    if (move && ownsA && c.owner === this.hooks.self() && !this.hooks.control && c.to === null &&
      !c.mover && c.floraHandle === undefined && !owner.zorbed && !owner.isHoverboarding && !owner.gliderDeployed) {
      move.hook(owner.body.translation(), e.b, c.reelRate ?? 0, bungeeMinLength.value, bungeeLength.value, this.leaveAnchor)
      c.rest = THREE.MathUtils.clamp(move.swing.length, bungeeMinLength.value, bungeeLength.value)
      c.mass = e.ma
      c.pull = e.ma * move.swing.tension
      return
    }
    if (c.owner === this.hooks.self()) move?.detach()
    const dir = this.pullDir.subVectors(e.b, e.a)
    const lengthSq = dir.lengthSq()
    if (!Number.isFinite(lengthSq) || lengthSq < 1e-8) return
    const length = Math.sqrt(lengthSq)
    dir.multiplyScalar(1 / length)
    const rate = dir.x * (e.vb.x - e.va.x) + dir.y * (e.vb.y - e.va.y) + dir.z * (e.vb.z - e.va.z)
    if (!Number.isFinite(rate)) return
    const mu = reducedMass(e.ma, e.mb)
    // A short cord (issue 530) is damped past critical and pulls more gently: no bounce against the anchor.
    const tuning = shortCordTuning(c.rest, c.mover ? this.sharkTuning() : this.tuning(), this.shortScratch)
    const f = cordPull(length, c.rest, rate, mu, tuning)
    c.pull = f
    c.mass = mu
    // Notify wakeboarding craft (e.g. Rey on hoverboard behind a Hovercraft, #459) of live tow craft pose & velocity.
    // Remote riders also need the tow pose, even with the jump button still held.
    if ((ownsA || c.to !== null) && owner.onWakeboardTow) {
      owner.onWakeboardTow(e.b.x, e.b.y, e.b.z, e.vb.x, e.vb.y, e.vb.z, f, c.to !== null)
    }
    if (ownsB && other?.onWakeboardTow) {
      other.onWakeboardTow(e.a.x, e.a.y, e.a.z, e.va.x, e.va.y, e.va.z, f, true)
    }
    // Drawing only: the beads run the way the lighter end is dragged, toward the heavier
    // end. A ground anchor is the heaviest of all, so they run to it. Slack charging cords flow from target to owner.
    c.flow = this.keepSlack && c.to !== null ? -1 : (e.ma <= e.mb ? 1 : -1)
    if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(dt) || !(dt > 0)) return
    const j = f * dt
    if (!Number.isFinite(j) || j <= 0) return
    if (ownsA && (typeof owner.body.isValid !== 'function' || owner.body.isValid())) {
      this.impulseScratch.x = dir.x * j; this.impulseScratch.y = dir.y * j; this.impulseScratch.z = dir.z * j
      if (Number.isFinite(this.impulseScratch.x + this.impulseScratch.y + this.impulseScratch.z)) {
        // A winch on the bumper (static/flora or vehicle ahead #657), rear hitch receiver (vehicle
        // behind), or outer Zorb sphere surface (#515): on the Zorb shell, acting at e.a applies the
        // physical pull at the outer shell (whose line of action through the ball centre also gives
        // natural keel pendulum feel).
        // Rate above is the radial projection. A central impulse along that
        // same axis leaves all tangential speed intact, even in a hard carve.
        if (jetTow || (owner.kind === 'rey' && !owner.zorbed)) owner.body.applyImpulse(this.impulseScratch, true)
        else if (owner.zorbed) owner.body.applyImpulseAtPoint(this.impulseScratch, e.a, true)
        else {
          const pt = pullPoint(bodyCom(owner.body, this.pullCom), this.ownerEnd(owner, this.pullNose, c.to !== null, undefined, c.fromEnd), NOSE_LEVER, this.pullAt)
          if (Number.isFinite(pt.x + pt.y + pt.z)) owner.body.applyImpulseAtPoint(this.impulseScratch, pt, true)
        }
        if (c.mover && dir.y > 0 && e.vb.y > 0 && this.hooks.movers?.()?.breaching?.(c.mover.key)) {
          this.breachLift(owner.body, e.vb.y, f, mu, tuning, dt)
        }
      }
    }
    if (ownsB && other && (typeof other.body.isValid !== 'function' || other.body.isValid())) {
      this.impulseScratch.x = -dir.x * j; this.impulseScratch.y = -dir.y * j; this.impulseScratch.z = -dir.z * j
      // The spring solves in a shared wrap image. Rapier needs the point on the actual body.
      const pt = this.targetEnd(other, c.toEnd, this.pullNose)
      if (Number.isFinite(this.impulseScratch.x + this.impulseScratch.y + this.impulseScratch.z + pt.x + pt.y + pt.z)) {
        other.body.applyImpulseAtPoint(this.impulseScratch, pt, true)
      }
    } else if (c.to === null && c.floraHandle !== undefined) {
      // Continuously bend a grappled mushroom or shrub along the cord's tension vector.
      const floraPush = Math.min(4.5, (j / Math.max(10, e.ma)) * 2.4)
      this.hooks.terrain?.()?.impulseFloraByBody?.(
        c.floraHandle, -dir.x * floraPush, -dir.y * floraPush, -dir.z * floraPush, e.b.y,
      )
    }
  }

  /**
   * On a shallow tow the radial spring misses most of the shark's upstroke.
   * Model the upward whip of the loaded energy cord as an elastic rebound.
   * A ratio of one follows the shark, two is a perfectly elastic bounce from
   * a moving anchor. Tension below one body weight weakens the coupling.
   */
  private breachLift(body: RAPIER.RigidBody, rise: number, pull: number, mass: number, tuning: CordTuning, dt: number): void {
    // Measure after the radial impulse. Falling faster must never amplify the launch.
    const gap = whaleSharkBreachLift.value * rise - Math.max(0, body.linvel().y)
    if (!(gap > 0)) return
    const load = Math.min(1, pull / (mass * EARTH_G))
    const accel = Math.min(tuning.maxAccel, 2 * tuning.omega * load * gap)
    const impulse = mass * Math.min(gap, accel * dt)
    if (!(impulse > 0) || !Number.isFinite(impulse)) return
    // Spread the lift through the body. Only the ordinary nose pull pitches it.
    this.impulseScratch.x = 0
    this.impulseScratch.y = impulse
    this.impulseScratch.z = 0
    body.applyImpulse(this.impulseScratch, true)
  }

  /** Apply smooth maglev leveling + centrifugal turn banking to a Zorbed vehicle on a tether (#515). */
  private applyZorbMaglev(vehicle: BungeeVehicle, state: ZorbMaglevState, dt: number): void {
    const body = vehicle.body
    if (!body.isValid() || body.isKinematic()) { state.valid = false; return }
    const kp = zorbMaglevLevel.value
    if (!(kp > 0)) return
    const mt = this.maglevTuningScratch
    mt.kp = kp
    mt.kd = Math.sqrt(kp) * 1.45
    mt.bankGain = zorbMaglevBank.value
    mt.maxBankRad = 22 * Math.PI / 180
    mt.groundScale = 0.22
    const w = body.angvel()
    if (!Number.isFinite(w.x + w.y + w.z)) { state.valid = false; return }
    const contact = vehicle.zorb?.contact ?? 0
    const g = Math.max(0.5, worldGravity.value)
    if (!stepZorbMaglev(body.rotation(), body.linvel(), w, dt, g, contact, state, mt, this.maglevDelta)) return
    let wx = w.x + this.maglevDelta.x
    let wy = w.y + this.maglevDelta.y
    let wz = w.z + this.maglevDelta.z
    const cap = 7
    const magSq = wx * wx + wy * wy + wz * wz
    if (!Number.isFinite(magSq)) return
    if (magSq > cap * cap) {
      const s = cap / Math.sqrt(magSq)
      wx *= s; wy *= s; wz *= s
    }
    this.maglevAngvel.x = wx; this.maglevAngvel.y = wy; this.maglevAngvel.z = wz
    body.setAngvel(this.maglevAngvel, true)
  }

  private cordTargetPhysics(c: Cord, ref: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 | null {
    const size = this.hooks.wrapSize()
    if (c.to !== null) {
      const other = this.hooks.vehicleOf(c.to)
      if (!other) return null
      this.targetEnd(other, c.toEnd, out)
      if (size > 0) { out.x = ref.x + wrapDelta(ref.x, out.x, size); out.z = ref.z + wrapDelta(ref.z, out.z, size) }
      return out
    }
    if (c.mover && this.hooks.movers?.()?.anchor(c.mover.key, c.mover.local, out, this.moverVel)) {
      if (size > 0) { out.x = nearestImage(out.x, ref.x, size); out.z = nearestImage(out.z, ref.z, size) }
      return out
    }
    if (c.floraHandle !== undefined && c.floraLocal && this.hooks.terrain?.()?.floraAnchorWorld?.(c.floraHandle, c.floraLocal, out)) {
      if (size > 0) { out.x = nearestImage(out.x, ref.x, size); out.z = nearestImage(out.z, ref.z, size) }
      return out
    }
    if (c.at) return this.nearestTo(c.at, ref, out)
    return null
  }

  private readonly moverVel = new THREE.Vector3()

  private attachedLength(c: Cord): number {
    const owner = this.hooks.vehicleOf(c.owner)
    if (!owner) return c.rest
    const toVehicle = c.to !== null
    const from = this.ownerEnd(owner, this.ctrlCom, toVehicle, undefined, c.fromEnd)
    const target = this.cordTargetPhysics(c, from, this.spanB)
    if (!target) return c.rest
    this.ownerEnd(owner, from, toVehicle, target, c.fromEnd)
    return from.distanceTo(target)
  }

  /** Send the local cord when it changes, a little at most, and now and then while attached. */
  private report(): void {
    const c = this.mine
    if (!c || c.hook) return
    const now = this.game.time
    if (Math.abs(c.rest - this.sentRest) > 0.05 && now - this.sentAt > (this.hooks.reportInterval ?? SEND_GAP)) this.send(c, false)
    else if (now - this.sentAt > RESEND) this.send(c, false)
  }

  private send(c: Cord, force: boolean): void {
    if (!this.hooks.send) return
    const now = this.game.time
    if (!force && now - this.sentAt < SEND_GAP) return
    this.sentAt = now
    this.sentRest = c.rest
    const wire: CordWire = c.to !== null
      ? {
          s: 'on',
          to: c.to,
          ...(c.toEnd === 'nose' ? { e: 'nose' as const } : {}),
          ...(c.fromEnd === 'nose' ? { oe: 'nose' as const } : {}),
          r: round(c.rest),
        }
      : {
          s: 'on', at: c.at ? [round(c.at.x), round(c.at.y), round(c.at.z)] : [0, 0, 0], n: [round(c.normal.x), round(c.normal.y), round(c.normal.z)],
          ...(c.mover ? { sh: c.mover.key, sn: [round(c.mover.local[0]), round(c.mover.local[1]), round(c.mover.local[2])] as Vec3 } : {}),
          r: round(c.rest),
        }
    this.hooks.send(wire)
  }

  // ---------------------------------------------------------------------------------------

  /**
   * The owner's end in the simulation: Jet center of mass for a vehicle tow, outer Zorb sphere
   * surface facing `toward` while Zorbed (#515), rear tow hitch when towing a vehicle behind
   * (`toVehicle && end === 'hitch'`), or front nose tip for static/flora (#452) and vehicles
   * ahead (#657).
   */
  private ownerEnd(vehicle: BungeeVehicle, out: THREE.Vector3, toVehicle = false, toward?: THREE.Vector3, end: 'hitch' | 'nose' = 'hitch'): THREE.Vector3 {
    if (toVehicle && vehicle.kind === 'jet') return bodyCom(vehicle.body, out)
    if (vehicle.zorbed) {
      if (vehicle.zorb && vehicle.zorb.radius > 0) {
        vehicle.zorb.centre(out)
        if (toward) zorbShellPoint(out, toward, vehicle.zorb.radius, out)
        return out
      }
      return bodyCom(vehicle.body, out)
    }
    return toVehicle && end === 'hitch' ? towHitchWorld(vehicle, out) : noseWorld(vehicle, out)
  }
  private readonly noseAim = new THREE.Vector3()
  private readonly pullCom = new THREE.Vector3()
  private readonly pullNose = new THREE.Vector3()
  private readonly pullAt = { x: 0, y: 0, z: 0 }
  private readonly drawZorbCentreA = new THREE.Vector3()
  private readonly drawShellNormal = new THREE.Vector3()
  private readonly drawShellRing = new THREE.Vector3()

  /** Rendered world centre of a vehicle's Zorb sphere this frame, into `out`. */
  private drawnZorbCentre(vehicle: BungeeVehicle, out: THREE.Vector3): THREE.Vector3 {
    const object = vehicle.object
    const centre = vehicle.drawnCentre ? vehicle.drawnCentre(this.alpha, this.drawC) : object.position
    if (vehicle.zorb) return out.copy(vehicle.zorb.offset).applyQuaternion(object.quaternion).add(centre)
    return out.copy(centre)
  }

  /** The interpolated version of the owner's physics endpoint. */
  private hitchOwner(vehicle: BungeeVehicle, out: THREE.Vector3, toVehicle = false, toward?: THREE.Vector3, end: 'hitch' | 'nose' = 'hitch'): THREE.Vector3 {
    if (toVehicle && vehicle.kind === 'jet') return this.drawnCom(vehicle, out)
    if (vehicle.zorbed && vehicle.zorb && vehicle.zorb.radius > 0) {
      this.drawnZorbCentre(vehicle, out)
      if (toward) zorbShellPoint(out, toward, vehicle.zorb.radius, out)
      return out
    }
    if (toVehicle && end === 'hitch') return this.drawnTowHitch(vehicle, out)
    if (vehicle.drawnNose) return vehicle.drawnNose(this.alpha, out)
    const object = vehicle.object
    const centre = vehicle.drawnCentre ? vehicle.drawnCentre(this.alpha, this.drawC) : object.position
    if (vehicle.noseLocal) vehicle.noseLocal(out); else out.set(NOSE_FALLBACK[0], NOSE_FALLBACK[1], NOSE_FALLBACK[2])
    return out.applyQuaternion(object.quaternion).add(centre)
  }
  /**
   * Which end of `from` faces `toward` (#579, #657): its front grapple point when `toward` is
   * ahead of `from` (in `from`'s own frame, forward is -Z), else its rear tow receiver. The cord
   * then runs from the facing side and never through the vehicle's body.
   */
  private endFacing(from: BungeeVehicle, toward: BungeeVehicle): 'hitch' | 'nose' {
    const fp = from.body.translation(), tp = toward.body.translation(), q = from.body.rotation()
    const size = this.hooks.wrapSize()
    let dx = tp.x - fp.x, dz = tp.z - fp.z
    if (size > 0) { dx = wrapDelta(fp.x, tp.x, size); dz = wrapDelta(fp.z, tp.z, size) }
    const dy = tp.y - fp.y
    // `toward`'s offset in `from`'s frame: its z is the third row of the inverse rotation.
    const z = 2 * (q.x * q.z + q.w * q.y) * dx + 2 * (q.y * q.z - q.w * q.x) * dy + (1 - 2 * (q.x * q.x + q.y * q.y)) * dz
    return z < 0 ? 'nose' : 'hitch'
  }
  /** That end of a vehicle in the simulation, into `out`. */
  private targetEnd(vehicle: BungeeVehicle, end: 'hitch' | 'nose', out: THREE.Vector3): THREE.Vector3 {
    return end === 'nose' ? noseWorld(vehicle, out) : towHitchWorld(vehicle, out)
  }
  /** That end as drawn this frame, into `out`. */
  private drawnTargetEnd(vehicle: BungeeVehicle, end: 'hitch' | 'nose', out: THREE.Vector3): THREE.Vector3 {
    if (end === 'hitch') return this.drawnTowHitch(vehicle, out)
    if (vehicle.drawnNose) return vehicle.drawnNose(this.alpha, out)
    const object = vehicle.object
    const centre = vehicle.drawnCentre ? vehicle.drawnCentre(this.alpha, this.drawC) : object.position
    if (vehicle.noseLocal) vehicle.noseLocal(out); else out.set(NOSE_FALLBACK[0], NOSE_FALLBACK[1], NOSE_FALLBACK[2])
    return out.applyQuaternion(object.quaternion).add(centre)
  }
  private drawnTowHitch(vehicle: BungeeVehicle, out: THREE.Vector3): THREE.Vector3 {
    if (vehicle.drawnTowHitch) return vehicle.drawnTowHitch(this.alpha, out)
    const object = vehicle.object
    const centre = vehicle.drawnCentre ? vehicle.drawnCentre(this.alpha, this.drawC) : object.position
    if (vehicle.towHitchLocal) vehicle.towHitchLocal(out)
    else out.set(HITCH_FALLBACK[0], HITCH_FALLBACK[1], HITCH_FALLBACK[2])
    return out.applyQuaternion(object.quaternion).add(centre)
  }

  private drawnCom(vehicle: BungeeVehicle, out: THREE.Vector3): THREE.Vector3 {
    if (vehicle.drawnCom) return vehicle.drawnCom(this.alpha, out)
    const object = vehicle.object
    const centre = vehicle.drawnCentre ? vehicle.drawnCentre(this.alpha, this.drawC) : object.position
    const com = (vehicle.body as { localCom?: () => { x: number; y: number; z: number } }).localCom?.()
    if (!com) return out.copy(centre)
    return out.set(com.x, com.y, com.z).applyQuaternion(object.quaternion).add(centre)
  }
  private readonly drawC = new THREE.Vector3()
  private readonly chordA = new THREE.Vector3()
  private readonly chordB = new THREE.Vector3()

  /** A straight line in the flat simulation bows up when the planet shader
   * bends it. Join the projected anchors instead, then invert the sphere
   * for the interior points so terrain draping and water sorting still
   * receive world coordinates. Neither physical attachment moves. */
  private shapeCord(c: Cord, a: THREE.Vector3, b: THREE.Vector3, sag: number, dt: number): void {
    const n = this.look.segments, g = this.gravity()
    const { x, z, R } = horizonState()
    const curved = !c.hook && R > 0
    if (curved) {
      curveOffset(a.x, a.y, a.z, this.chordA)
      curveOffset(b.x, b.y, b.z, this.chordB)
      this.chordA.add(a)
      this.chordB.add(b)
    }
    // Limit free fall by the length of cord paid out. Taking up slack
    // arrests the fall immediately, including a taut web swing.
    c.drop = Math.min(sag, c.drop + (c.dropSpeed + g * dt / 2) * dt)
    c.dropSpeed = c.drop < sag ? c.dropSpeed + g * dt : 0
    // Relative to its endpoint chord, a ballistic path rises by
    // g T² u (1-u) / 2. That term goes away on the very first attached draw.
    const bend = c.hook ? g * c.hook.age ** 2 / 2 : -4 * c.drop
    this.points[0].copy(a)
    this.points[n].copy(b)
    for (let i = 1; i < n; i++) {
      const u = i / n, p = this.points[i]
      if (curved) p.lerpVectors(this.chordA, this.chordB, u)
      else p.lerpVectors(a, b, u)
      p.y += bend * u * (1 - u)
      if (curved) {
        const dx = p.x - x, dz = p.z - z, radial = p.y + R
        const horizontal = Math.sqrt(dx * dx + dz * dz)
        const scale = horizontal > 0 ? R * Math.atan2(horizontal, radial) / horizontal : 0
        p.set(x + dx * scale, Math.sqrt(horizontal * horizontal + radial * radial) - R, z + dz * scale)
      }
    }
  }

  private drawCord(c: Cord, dt: number, camPos: THREE.Vector3, t: CordTuning): void {
    const look = this.look
    const owner = this.hooks.vehicleOf(c.owner)
    if (!owner || c.slot < 0) { look.hideCord(c.slot); return }
    if (owner.kind === 'rey' && !owner.zorbed) {
      owner.rig?.setGrappleLoad?.(!c.hook && c.mass > 0 ? c.pull / (c.mass * EARTH_G) : 0)
    }
    // Drawn between the rendered (interpolated) vehicles, not the physics bodies, so the cord
    // stays anchored at any frame rate (outer Zorb shell when Zorbed #515, Jet COM or facing
    // nose/hitch for vehicle tows #475/#657, front nose for static/flora #452).
    const ownerZorbed = Boolean(owner.zorbed && owner.zorb && owner.zorb.radius > 0 && !(c.to !== null && owner.kind === 'jet'))
    const refA = ownerZorbed ? this.drawnZorbCentre(owner, this.drawZorbCentreA) : this.hitchOwner(owner, this.drawA, c.to !== null, undefined, c.fromEnd)
    const b = this.drawB
    const size = this.hooks.wrapSize()
    let other: BungeeVehicle | undefined
    if (c.hook) b.copy(c.hook.pos)
    else if (c.to !== null) {
      other = this.hooks.vehicleOf(c.to)
      if (!other) { look.hideCord(c.slot); return }
      this.drawnTargetEnd(other, c.toEnd, b)
      if (size > 0) { b.x = refA.x + wrapDelta(refA.x, b.x, size); b.z = refA.z + wrapDelta(refA.z, b.z, size) }
    } else if (c.mover && this.hooks.movers?.()?.anchor(c.mover.key, c.mover.local, b, this.moverVel)) {
      if (size > 0) { b.x = nearestImage(b.x, refA.x, size); b.z = nearestImage(b.z, refA.z, size) }
    } else if (c.floraHandle !== undefined && c.floraLocal && this.hooks.terrain?.()?.floraAnchorWorld?.(c.floraHandle, c.floraLocal, b)) {
      if (size > 0) { b.x = nearestImage(b.x, refA.x, size); b.z = nearestImage(b.z, refA.z, size) }
    } else if (c.at) {
      b.copy(c.at)
      if (size > 0) { b.x = nearestImage(b.x, refA.x, size); b.z = nearestImage(b.z, refA.z, size) }
    } else { look.hideCord(c.slot); return }

    const a = ownerZorbed ? this.hitchOwner(owner, this.drawA, c.to !== null, b, c.fromEnd) : refA
    // Measure slack in the same flat space as the winch. Projecting the
    // two rigid hitches first can swallow a short payout on a long tow.
    const span = a.distanceTo(b)
    // Rey's rope length runs to the centre of the capsule. When the
    // line is loaded his raised wrist takes up the last arm's length.
    const sag = c.hook || owner.traversal?.attached && owner.traversal.swing.taut ? 0 : cordSag(span, c.rest)
    c.twang = Math.max(0, c.twang - dt * 2.5)
    if (other) curveAttachment(other.object.position, b)
    if (!ownerZorbed && owner.kind === 'rey' && owner.rig) owner.rig.getGrappleMuzzleWorld(a, b)
    else curveAttachment(owner.object.position, a)
    const glow = c.hook ? 0.2 : cordGlow(c.pull, c.mass, t)
    const time = this.game.time
    // Beads run the way the pull goes, a stroll when slack and a rush when taut. Reduced
    // motion holds them, and the taut pulse that shares their phase, still.
    const still = reducedMotion()
    const flow = c.hook ? 1 : c.flow
    // Carry the impact pulse on the beads without bending a loaded line.
    const phase = still ? c.phase : c.phase - flow * (1.2 + 15 * glow + c.twang) * dt
    c.phase = ((phase % PHASE_WRAP) + PHASE_WRAP) % PHASE_WRAP
    const n = look.segments
    this.shapeCord(c, a, b, sag, dt)
    const surface = this.drapeSurfaceFor(a, b)
    if (surface) drapeCord(this.points, n + 1, surface)
    // Taut, the cord takes its owner's paint; worked out again only when the paint changes.
    const paint = owner.colors
    if (paint && (paint.body !== c.paint.body || paint.accent !== c.paint.accent)) {
      c.paint.body = paint.body; c.paint.accent = paint.accent
      paintGlow(paint.body, paint.accent, c.paint.rgb)
    }
    // A working tow pulls at a third to a half of the cord's strength: drawn, that already
    // reads as taut, while a slack cord (glow near 0) stays exactly as quiet.
    const invGlow = 1 - glow
    const taut = c.hook ? glow : 1 - invGlow * invGlow * invGlow
    const rgb = tetherColor(taut, this.rgb, c.paint.rgb)
    look.writeCord(c.slot, this.points, taut, c.phase, rgb, surface)
    if (!c.drawn || c.drawn.length !== n + 1) c.drawn = Array.from({ length: n + 1 }, () => new THREE.Vector3())
    for (let i = 0; i <= n; i++) c.drawn[i].copy(this.points[i])
    c.drawnRgb[0] = rgb[0]; c.drawnRgb[1] = rgb[1]; c.drawnRgb[2] = rgb[2]

    const star = look.cordSpark(c.slot, 0), tail = look.cordSpark(c.slot, 1), anchor = look.cordSpark(c.slot, 2)
    if (c.hook) {
      // In flight: a small bright star with a short comet tail behind it.
      look.star(star, b, 0.45, rgb, 1.7, 0.6)
      const dir = this.drawSide.copy(c.hook.vel)
      const speed = dir.length()
      if (speed > 1e-3) look.tail(tail, b, dir.divideScalar(speed), Math.min(2.8, c.hook.travelled), 0.34, rgb, 1.1)
      else look.hideSpark(tail)
      look.hideSpark(anchor)
      return
    }
    look.hideSpark(tail)
    // Attached: one bright pulse and an outward wave, then a slow soft breath.
    const age = time - c.since
    const flash = Math.max(0, 1 - age / 0.45) * 1.6
    const breath = 0.55 + 0.18 * Math.sin(time * 1.7 + c.owner)
    const wave = age < 0.8 ? Math.max(0.002, age / 0.8) : 0
    // Outer-shell contact ring and plasma patch when the shooter uses the Zorb shell (#515).
    if (ownerZorbed && owner.zorb) {
      const shellN = this.drawShellNormal.subVectors(b, this.drawZorbCentreA)
      if (shellN.lengthSq() > 1e-8) {
        shellN.normalize()
        owner.zorb.setTetherContact?.(shellN, 0.45 + 0.55 * taut)
        this.drawShellRing.copy(a).addScaledVector(shellN, 0.05)
        look.ring(star, this.drawShellRing, shellN, 0.85 + 0.35 * taut, rgb, (breath + flash) * 0.9, wave)
      } else {
        look.hideSpark(star)
      }
    } else {
      look.hideSpark(star)
    }
    if (c.to === null) {
      look.ring(anchor, this.drawSide.copy(b).addScaledVector(c.normal, 0.06), c.normal, 0.7, rgb, breath + flash, wave)
    } else {
      look.star(anchor, b, 0.32 + flash * 0.15, rgb, breath + 0.3 + flash, 0.5)
    }
  }

  /** Let-go cords: step each loose rope, reel it to its ends, draw it fading, and free it when done. */
  private drawLoose(dt: number): void {
    if (this.loose.length === 0) return
    const look = this.look, size = this.hooks.wrapSize(), baseSurface = this.hooks.surface
    this.looseBaseSurface = baseSurface
    const ground = baseSurface ? this.looseGround : undefined
    for (let k = this.loose.length - 1; k >= 0; k--) {
      const l = this.loose[k], rope = l.cord
      // A graphics level change alters the segment count: that cord's effect simply ends.
      if (rope.done || rope.pos.length !== look.segments + 1) { look.freeCord(l.slot); this.loose.splice(k, 1); continue }
      const owner = this.hooks.vehicleOf(l.owner)
      let b: THREE.Vector3 | null = null
      if (l.to !== null) { const v = this.hooks.vehicleOf(l.to); if (v) b = this.drawnTargetEnd(v, l.toEnd ?? 'hitch', this.drawB) } else if (l.anchor) b = this.drawB.copy(l.anchor)
      const a = owner ? this.hitchOwner(owner, this.drawA, Boolean(l.fromVehicle), b ?? rope.pos[1], l.fromEnd ?? 'hitch') : null
      // Both ends in the same image of the wrapping world as the rope itself.
      const ref = rope.pos[0]
      if (size > 0) {
        if (a) { a.x = nearestImage(a.x, ref.x, size); a.z = nearestImage(a.z, ref.z, size) }
        if (b) { b.x = nearestImage(b.x, ref.x, size); b.z = nearestImage(b.z, ref.z, size) }
      }
      if (baseSurface) {
        const end = rope.pos[rope.pos.length - 1]
        const ext0 = baseSurface.heightAt(ref.x, ref.z)
        const ext1 = baseSurface.heightAt(end.x, end.z)
        if (ref.y < ext0 - 1.25 || end.y < ext1 - 1.25) {
          const low = ref.y <= end.y ? ref : end
          const highY = ref.y >= end.y ? ref.y : end.y
          this.looseCeilingY = highY + 1.25
          this.looseCavernFloor = this.floorBelow(low.x, low.y, low.z)
        } else {
          this.looseCeilingY = Infinity
          this.looseCavernFloor = -Infinity
        }
      }
      const step = Math.min(dt, 1 / 30) / 2
      rope.step(step, a, b, ground); rope.step(step, a, b, ground)
      // Drawn as a cord still half under tension as it goes (wider and brighter than slack),
      // easing to slack as it fades, so the whip reads at a distance.
      const sail = rope.kind === 'sail', n = rope.pos.length - 1
      // A missed hook sails off as a taut, bright line easing slack as it goes, its star at the
      // head with a comet tail: drawn like a let-go cord it was too faint to see at play distance
      // (the sail strip, 19 November 2026).
      let rgb = rope.rgb
      if (sail) { for (let i = 0; i < 3; i++) this.sailRgb[i] = rope.rgb[i] * SAIL_BRIGHT; rgb = this.sailRgb }
      look.writeCord(l.slot, rope.pos, (sail ? 1 : 0.6) * rope.fade, rope.phase, rgb, undefined, rope.fade)
      const star = look.cordSpark(l.slot, 0), tail = look.cordSpark(l.slot, 1)
      if (rope.flash && rope.flashLevel > 0) {
        const f = rope.flashLevel
        look.star(star, rope.flash, 0.8 + 1.6 * f, FLASH_RGB, 4 * f, 0.3)
      } else if (sail) {
        const head = rope.pos[n], dir = this.drawSide.subVectors(head, rope.pos[n - 1])
        look.star(star, head, 0.75, rgb, 2.6 * rope.fade, 0.6)
        const length = dir.length()
        if (length > 1e-4) look.tail(tail, head, dir.divideScalar(length), 3.2 * rope.fade, 0.4, rgb, 1.6 * rope.fade)
        else look.hideSpark(tail)
      } else look.hideSpark(star)
    }
  }

  /**
   * The game is driving this player's vehicle (Daydream sets `autopilot` on it, src/bots/Daydream.ts):
   * nobody is aiming, so no aim mark is drawn, here as in the HUD (#1084).
   */
  private daydreaming(): boolean { return this.hooks.vehicleOf(this.hooks.self())?.object?.userData?.autopilot === true }

  private readonly leaveAnchor = () => this.letGo('unhooked')
  private readonly candidate = new THREE.Vector3()
  private readonly best = new THREE.Vector3()

  // Keep explicit targets, vehicles and downward shots. For a low shot or
  // a miss, search a narrow fan above the heading for real first hits.
  // The marker and the fired hook still check the path from the wrist.
  private assist(me: BungeeVehicle, aim: ReturnType<typeof aimFrom>) {
    if (!me.traversal || this.hooks.control || aim.handle !== null || aim.d.y < -.12 ||
      (aim.point && aim.point.y > aim.o.y + 4)) return
    const { x, y, z } = aim.d
    const v = me.body.linvel()
    const side = THREE.MathUtils.clamp((v.z * x - v.x * z) * .012, -.16, .16)
    let score = 0
    for (let i = 0; i < 5; i++) {
      const offset = i < 3 ? 0 : side + (i === 3 ? -.12 : .12)
      const lift = i < 3 ? .12 + .18 * i : .27
      const dir = this.candidate.set(x - z * offset, y + lift, z + x * offset).normalize()
      const hit = this.castHook(aim.o, dir, bungeeLength.value, me.body)
      if (!hit || hit.point.y < aim.o.y + 1.5 || (hit.handle !== null && this.hooks.idOfBody(hit.handle) !== null)) continue
      const value = Math.min(24, hit.point.y - aim.o.y) / (1 + lift + Math.abs(offset) + .009 * hit.point.distanceTo(aim.o))
      if (value > score) {
        this.best.copy(hit.point)
        score = value
      }
    }
    if (score > 0) {
      aim.point = this.best
      aim.d.subVectors(this.best, aim.o).normalize()
    }
  }

  /** The landing marker: where the hook would catch, shown while the Bungee is in hand. */
  private drawReticle(camPos: THREE.Vector3, show: boolean): void {
    if (this.marker < 0) return
    const me = show && this.hooks.vehicleOf(this.hooks.self())
    if (!me) { this.look.showMarker(this.marker, false); return }
    const aim = aimFrom(this.game, me.body, bungeeLength.value, BUNGEE_MUZZLE_UP, BUNGEE_MUZZLE_AHEAD, LIFT, !this.hooks.control, noseWorld(me, this.noseAim))
    if (me.kind === 'rey' && !me.zorbed) this.track(me, aim)
    if (flashSwitches.capture) { this.look.showMarker(this.marker, false); return }
    if (this.pointing) {
      const at = this.vehicleAim.hitch
      const normal = this.bearing.subVectors(camPos, at).normalize()
      this.look.showMarker(this.marker, true)
      this.look.ring(this.marker, at, normal, Math.max(.6, camPos.distanceTo(at) * .018), TAUT_RGB, 1, 0, true)
      return
    }
    if (me.zorbed && me.zorb && me.zorb.radius > 0) {
      me.zorb.centre(aim.o).addScaledVector(aim.d, me.zorb.radius)
    }
    if (me.kind === 'rey' && me.rig && !me.zorbed) {
      this.assist(me, aim)
      me.rig.getGrappleMuzzleWorld(aim.o)
      if (aim.point && aim.o.distanceToSquared(aim.point) > .01) aim.d.subVectors(aim.point, aim.o).normalize()
    }
    // The aim may pass the camera's target; check what the hook itself would meet first.
    const path = this.previewHit(aim.o, aim.d, me.body)
    if (!path) { this.look.showMarker(this.marker, false); return }
    const vehicle = path.handle !== null && this.hooks.idOfBody(path.handle) !== null
    const ok = !vehicle || bungeeVehicles.value
    this.look.showMarker(this.marker, true)
    const at = this.drawA.copy(path.point).addScaledVector(path.normal, 0.1)
    const radius = Math.max(0.6, camPos.distanceTo(path.point) * 0.018)
    this.look.ring(this.marker, at, path.normal, radius, vehicle ? TAUT_RGB : SLACK_RGB, ok ? 1 : 0.25, 0, true)
  }

  // ---------------------------------------------------------------------------------------

  private canonical(p: THREE.Vector3): Vec3 {
    const c = this.canonical3(p)
    return [round(c.x), round(c.y), round(c.z)]
  }

  private canonical3(p: THREE.Vector3): THREE.Vector3 {
    const size = this.hooks.wrapSize()
    if (!(size > 0)) return p.clone()
    return new THREE.Vector3(nearestImage(p.x, 0, size), p.y, nearestImage(p.z, 0, size))
  }

  private nearestTo(p: THREE.Vector3, ref: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    const size = this.hooks.wrapSize()
    if (!(size > 0)) return out.copy(p)
    return out.set(nearestImage(p.x, ref.x, size), p.y, nearestImage(p.z, ref.z, size))
  }

  private nearest(p: THREE.Vector3): THREE.Vector3 {
    const me = this.hooks.vehicleOf(this.hooks.self())
    if (!me) return p
    const t = me.body.translation()
    return this.nearestTo(p, this.ctrlCom.set(t.x, t.y, t.z))
  }
}

function predictInto(p: THREE.Vector3, v: THREE.Vector3, lag: number): void {
  if (!(lag > 0)) return
  p.set(predict(p.x, v.x, lag), predict(p.y, v.y, lag), predict(p.z, v.z, lag))
}

function massOf(body: RAPIER.RigidBody): number {
  const m = body.mass()
  return m > 0 && Number.isFinite(m) ? m : 600
}

function round(v: number): number {
  return Math.round(v * 100) / 100
}

