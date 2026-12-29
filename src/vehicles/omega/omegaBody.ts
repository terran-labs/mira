/**
 * The Omega (issue 451): a large, squared-off electric SUV in satin blue with blacked-out trim,
 * built from plain shapes at run time. Upright flat screen, bold squared wheel arches, steel
 * skid plates front and rear, a full-size spare on the rear gate, recovery hooks, a lit bar
 * across the nose that spells O M E G A (five bays between six bars), and an open cabin with a dashboard, wheel, seats and
 * roll bars, so it reads from above with its sky roof off (omegaRoof.ts). The gecko drives
 * (drivers/ReyDriver.ts).
 *
 * No model, no texture, no shader of its own: plain materials tagged with showroom roles.
 * The sculpted body batches the opaque shell, cabin details and glass separately. The steering
 * and roof panels move on their own. `is6x6` stretches the cargo bay and adds a third axle.
 *
 * Frame: +X right, +Y up, -Z forward, metres. The origin is the middle of the body between the
 * first and last axles, 0.95 m above the ground. This module is the body only: the road wheels
 * are drawn by omegaWheels.ts and sprung, steered and driven by Omega.ts. The spare on the gate is the body's.
 */
import * as T from 'three/webgpu'
import { DEFAULT_SKIN } from '../../../shared/protocol'
import { retire } from '../../core/retire'
import { ReyDriver } from '../drivers/ReyDriver'
import { GeckoDriver, addGeckoSilhouette } from '../drivers/GeckoDriver'
import { headlightDrl } from '../effects/headlights'
import { markRideInterior } from '../effects/rideVisibility'
import { Batch, craftMaterial, disposeCraft, triangleCount } from './craftKit'
import { distantRoofMotion, OmegaRoof, type RoofOpening } from './omegaRoof'
import { cutDriverDoor, mountDriverDoor } from './driverDoor'
import { stockDraws } from '../skins/stockDraws'
import { mergeStatic } from '../skins/mergeStatic'
import { markReducedShowroomDetail } from '../skins/showroom'
import {
  OMEGA_6X6_REAR_SHIFT_Z, ROOF_BOW_Z, STEERING_AXIS, STEERING_PIVOT, bakeGlbNode, omegaGlassPose, omegaGlbNodes, omegaRoofPanelPose, pivotAt, roofSealRetraction, splitByTriangle,
  type GlassPose, type OmegaGlbMaterial, type RoofPanelPose,
} from './omegaGlb'
import { createOmegaGlassBatches } from './omegaGlassBatch'
import { TRACK_POD_HALF_WIDTH } from '../trackPod'
import { trimTint } from '../skins/trimTint'
import { addOmegaInstrumentGeometry, OmegaInstruments } from './omegaInstruments'

/** Neptune Blue, the Omega's own paint until a player chooses theirs; and the trim. */
export const OMEGA_COLOURS = { paint: 0x1f4b8e, trim: 0x0c0e11, steel: 0x8a9099, seat: 0x23262b, lamp: 0xeaf4ff, tail: 0xff2a1a } as const
const INSTRUMENT_DARK_GLOW = 0x2f8fc8
const instrumentDarkGlow = new T.Color(INSTRUMENT_DARK_GLOW)
const instrumentDayGlow = new T.Color(0xb6d7ec)

/** The body's size, metres: length, width and height of the 4x4, how much longer the 6x6 is, and the ground under the origin. */
export const OMEGA = { length: 5, width: 2.2, height: 2, stretch: 1.3, groundY: -0.95, wheelRadius: 0.47, wheelWidth: 0.34, track: 0.93 } as const

/** The driver's seat (hips) and the steering wheel's centre: left-hand drive. */
export const OMEGA_SEAT: readonly [number, number, number] = [-0.45, -0.12, 0.22]
export const OMEGA_WHEEL: readonly [number, number, number] = [-0.45, 0.36, -0.16]
/**
 * The first-person eye: at the driver's own head, as a person's is in the truck. From here the dash's top and the
 * screens sit under a clear view out over the bonnet. The ride camera hides the driver (hideInRide).
 * 9 December 2026: 10 cm forward and 3.5 cm up from where it was, clear of the roof's bow (0.26 m from the nearest
 * surface), so the screen frames the road and the bonnet instead of the roof's header and the dash (compared in
 * Blender renders of the ride camera's own view). It was 0.78 m further forward still once, over the dash, where
 * the view was mostly bonnet.
 */
export const OMEGA_EYE: readonly [number, number, number] = [-0.45, 0.755, 0.06]

/** The lightbar's letters, as rows of lit cells, top row first. */
export const OMEGA_LETTERS: Readonly<Record<string, readonly string[]>> = {
  O: ['###', '#.#', '#.#', '#.#', '###'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  E: ['###', '#..', '###', '#..', '###'],
  G: ['####', '#...', '#.##', '#..#', '####'],
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
}
export const OMEGA_WORD = 'OMEGA'

/** The wheels as the distant detail levels draw them, standing at rest: plain cylinders, or blocks for track pods. */
export interface OmegaLodWheels { radius: number; width: number; hubX: number; hubY: number; pods?: boolean }
export interface OmegaOptions { is6x6?: boolean; paint?: number; wheels?: OmegaLodWheels }
/**
 * Headlamp, tail lamp, and roof clearance marker light (#537).
 * HEAD_DRL (~13.5) clears the HDR bloom threshold in daylight; TAIL_IDLE (8.5) and AMBER_MARKER
 * (6.5) cast tasteful ruby/amber halos at dusk, night, and dark underwater depths through the
 * chroma-aware soft knee; TAIL_BRAKE (18.0) flares noticeably brighter and wider when braking.
 */
export const OMEGA_LAMP_EMISSIVE = {
  headDrl: 13.5,
  headGlow: 16.5,
  tailIdle: 8.5,
  tailBrake: 18.0,
  amberMarker: 6.5,
} as const
const HEAD_DRL = OMEGA_LAMP_EMISSIVE.headDrl
const HEAD_GLOW = OMEGA_LAMP_EMISSIVE.headGlow
const TAIL_IDLE = OMEGA_LAMP_EMISSIVE.tailIdle
const TAIL_BRAKE = OMEGA_LAMP_EMISSIVE.tailBrake
const AMBER_MARKER = OMEGA_LAMP_EMISSIVE.amberMarker
const TAIL_GUIDE_GLOW = 0xff160f
const TAIL_GUIDE_IDLE = 3.2
const TAIL_GUIDE_BRAKE = 7.2
/**
 * The two distant bodies draw their lamps as wide plain faces, so that a phone still hits them, and
 * dimmer. Each number is the share of the near lamp's live light, so the brake brightens them too.
 * Set by the redness on the screen beside the full truck at the first change (#1015, 27 December
 * 2026). It is far below the ratio of the areas, because a bright lamp's light is clipped on screen.
 */
export const FAR_LAMPS = { lens: 0.06, bar: 0.07, amber: 0.08 } as const

/** Where the axles are along the body, metres (-Z forward): two for the 4x4, three for the 6x6 (synced to omega-*.glb v4). */
export function omegaAxles(is6x6 = false): number[] {
  return is6x6 ? [-1.6, 1.694, 2.784] : [-1.6, 1.694]
}

/** The sculpted meshes' moving parts (attachGlb). */
export interface OmegaSculptedParts {
  /** The Sky Panels' group, and each panel (front left, front right, rear left, rear right) with its closed place. */
  roof: T.Group
  panels: T.Group[]
  panelHomes: T.Vector3[]
  retractSeals: (amount: number) => void
  frontRoofBar?: T.Group
  frontRoofBarHome?: T.Vector3
  /** The drop glass: the group that drops, and each pane's pivot at its foot. */
  drop: T.Group
  glass: { left: T.Group; right: T.Group; back: T.Group }
  glassBackHome: T.Vector3
  /** Single glass draw sorted by the camera in the closed pose (`open <= 1e-4`). */
  closedGlass: T.Mesh | null
  closedGlassGate: T.Group
  movingGlass: ReturnType<typeof createOmegaGlassBatches>['movingGlass']
  movingGlassGate: T.Group
  fixedGlass: T.Group
  steer: T.Group
}

export class OmegaBody {
  readonly object = new T.Group()
  driver: GeckoDriver | ReyDriver
  private driverSkin = DEFAULT_SKIN
  private distantSkin?: T.Color
  private transferDriverHidden = false
  readonly roof: OmegaRoof
  readonly is6x6: boolean
  /** The lit letters, one mesh, for tests and for a lamp switch. */
  readonly lightbar: T.Mesh
  /** Front and rear ends of the body along z, metres. */
  readonly front = -OMEGA.length / 2
  readonly rear: number
  private readonly steering = new T.Group()
  /** The surfaces that change while it is driven: the paint, the recovery hooks, the headlamps and the tail lamps. */
  private readonly paint: T.MeshStandardMaterial
  private readonly hook: T.MeshStandardMaterial
  private readonly head: T.MeshStandardMaterial
  private readonly tail: T.MeshStandardMaterial
  private tailGuideLevel = 0
  /** The close build's parts, and the two distant builds (PATTERN.md rule 4). The sculpted meshes replace both (attachGlb). */
  private near: T.Object3D[]
  private far: readonly [T.Group, T.Group]
  private readonly trim: T.MeshStandardMaterial
  private readonly cabin: T.MeshStandardMaterial
  private readonly steel: T.MeshStandardMaterial
  private readonly seat: T.MeshStandardMaterial
  private readonly glass: T.MeshStandardMaterial
  private readonly tyre: T.MeshStandardMaterial
  private readonly lodTyre: T.MeshStandardMaterial
  /** The sculpted meshes' moving parts once mounted, and the materials only they use. */
  private glb: OmegaSculptedParts | null = null
  private palette: (Record<OmegaGlbMaterial, T.MeshStandardMaterial> & { lodTyre: T.MeshStandardMaterial }) | null = null
  private trackBeltMat: T.MeshStandardMaterial | null = null
  private readonly panelPose: RoofPanelPose = { dy: 0, dz: 0, tilt: 0 }
  private readonly glassPose: GlassPose = { drop: 0, side: 0, rearDz: 0 }
  private posedSculptedRoof: number | undefined
  private readonly farRoof = new T.Group()
  private poseDistantRoof: readonly [(open: number) => void, (open: number) => void] | null = null
  private current: 0 | 1 | 2 = 0
  private instruments?: OmegaInstruments
  private instrumentScreen?: T.MeshStandardMaterial
  private instrumentDarkness = 1

  constructor(options: OmegaOptions = {}) {
    this.is6x6 = Boolean(options.is6x6)
    const extra = this.is6x6 ? OMEGA.stretch : 0
    const rear = this.rear = OMEGA.length / 2 + extra
    const front = this.front, half = OMEGA.width / 2
    this.object.name = this.is6x6 ? 'omega-6x6' : 'omega'

    const paint = this.paint = craftMaterial('paint', options.paint ?? OMEGA_COLOURS.paint, { roughness: 0.72, metalness: 0.25 }); paint.name = 'paint'
    paint.userData.satinPaint = true
    const trim = this.trim = craftMaterial('trim', OMEGA_COLOURS.trim, { roughness: 0.6, metalness: 0.2 }); trim.name = 'trim'
    // Interior cabin surfaces (dashboard, console) share trim's colour without sharing its surfaceId
    // in the merged box body, so markRideInterior excludes only the cabin and never exterior trim (#653).
    const cabin = this.cabin = craftMaterial('trim', OMEGA_COLOURS.trim, { roughness: 0.6, metalness: 0.2 }); cabin.name = 'cabin'
    const steel = this.steel = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.35, metalness: 0.9 }); steel.name = 'steel'
    const seat = this.seat = craftMaterial('trim', OMEGA_COLOURS.seat, { roughness: 0.85 }); seat.name = 'seat'
    // Dark automotive glass, as the Cyber's is (the owner's standard for these trucks: real reflective glass, no
    // force-field honeycomb). The 'glass' role is the canopy's honeycomb shader, so this is plain trim marked as glass.
    const glass = this.glass = craftMaterial('trim', 0x030508, { roughness: 0.04, metalness: 0.16, opacity: 0.86, doubleSided: true }); glass.name = 'glass'
    glass.depthWrite = false; glass.forceSinglePass = true; glass.userData.glass = true; glass.userData.leanFog = 'fx'
    const lamp = craftMaterial('lamp', OMEGA_COLOURS.lamp, { glow: OMEGA_COLOURS.lamp, glowStrength: HEAD_DRL }); lamp.name = 'lamp'
    // Headlamps and the lit letters share one light, the tail lamps another: `setLights` sets each (their emissive
    // colour carries the strength, which a merged draw follows live; skins/mergeStatic.ts).
    const head = this.head = craftMaterial('lamp', OMEGA_COLOURS.lamp, { glow: OMEGA_COLOURS.lamp, glowStrength: 1 }); head.name = 'head'
    const tail = this.tail = craftMaterial('lamp', OMEGA_COLOURS.tail, { glow: OMEGA_COLOURS.tail, glowStrength: 1 }); tail.name = 'tail'
    const tyre = this.tyre = craftMaterial('tyre', 0x121212, { roughness: 0.95 }); tyre.name = 'tyre'
    // Distant LOD1/LOD2 tyres (> 30 m away) where procedural tread bump is sub-pixel: tag as matte
    // trim with noScales so distant Omega LODs reuse the pooled merged16|p showroom pipeline (#151).
    const lodTyre = this.lodTyre = craftMaterial('trim', 0x121212, { roughness: 0.95 }); lodTyre.name = 'lod-tyre'
    lodTyre.userData.noScales = true
    const hook = this.hook = craftMaterial('accent', 0xd8581c, { roughness: 0.45, metalness: 0.5 }); hook.name = 'hook'

    const b = new Batch()
    const mid = (front + rear) / 2, long = rear - front
    const belt = 0.38, sill = -0.42, roofY = OMEGA.height + OMEGA.groundY - 0.06
    // The lower body, slightly narrower than the arches that stand off it: a solid nose ahead of the screen,
    // then two flanks either side of an open tub, so the cabin and the cargo bay are real spaces seen from above.
    const noseLong = 1.52
    b.box(paint, [OMEGA.width - 0.16, belt - sill, noseLong], [0, (belt + sill) / 2, front + noseLong / 2 + 0.05])
    for (const side of [-1, 1]) b.box(paint, [0.13, belt - sill, long - noseLong - 0.1], [side * (half - 0.145), (belt + sill) / 2, front + noseLong + (long - noseLong) / 2])
    // The bonnet, flat and square, a step below the belt line's top, with a raised centre.
    b.box(paint, [OMEGA.width - 0.22, 0.09, 1.42], [0, belt + 0.02, front + 0.78])
    b.box(paint, [0.9, 0.035, 1.2], [0, belt + 0.075, front + 0.82])
    // The nose: an upright black face with the lightbar across it.
    b.box(trim, [OMEGA.width - 0.2, 0.46, 0.06], [0, 0.1, front + 0.03])
    // Rocker panels and the dark lower cladding all round.
    for (const side of [-1, 1]) b.box(trim, [0.07, 0.2, long - 1.1], [side * (half - 0.06), sill + 0.05, mid])
    // The floor pan.
    b.box(trim, [OMEGA.width - 0.3, 0.06, long - 0.3], [0, sill - 0.02, mid])

    // Wheel arches: squared trapezoids standing proud of the body. The wheels under them are not part of
    // the body: they spin, steer and ride the suspension, and are drawn by omegaWheels.ts.
    const axles = omegaAxles(this.is6x6)
    for (const z of axles) for (const side of [-1, 1]) {
      // The arch: a flat top and two raked legs.
      b.box(trim, [0.3, 0.07, 1.16], [side * (half - 0.02), 0.13, z])
      b.box(trim, [0.3, 0.07, 0.5], [side * (half - 0.02), -0.07, z - 0.7], [0.72, 0, 0])
      b.box(trim, [0.3, 0.07, 0.5], [side * (half - 0.02), -0.07, z + 0.7], [-0.72, 0, 0])
    }

    // Skid plates, front and rear: heavy steel, raked up to the bumpers.
    b.box(steel, [1.5, 0.05, 0.62], [0, sill - 0.02, front + 0.26], [-0.42, 0, 0])
    b.box(steel, [1.5, 0.05, 0.5], [0, sill - 0.02, rear - 0.2], [0.42, 0, 0])
    b.box(trim, [OMEGA.width - 0.1, 0.16, 0.14], [0, sill + 0.14, front + 0.02])
    b.box(trim, [OMEGA.width - 0.1, 0.16, 0.14], [0, sill + 0.14, rear - 0.02])
    // Recovery hooks: two at the front, two on each flank's sill ends.
    for (const side of [-1, 1]) {
      b.add(hook, new T.TorusGeometry(0.06, 0.018, 6, 12, Math.PI), [side * 0.55, sill + 0.12, front - 0.05], [Math.PI / 2, 0, 0])
      b.add(hook, new T.TorusGeometry(0.05, 0.016, 6, 12, Math.PI), [side * 0.5, sill + 0.12, rear + 0.05], [-Math.PI / 2, 0, 0])
    }

    // The cabin. The screen is upright and flat; pillars, rails and two cross bars make the roll cage.
    const screenZ = front + 1.52, cabinRear = rear - 0.55, cabinMid = (screenZ + cabinRear) / 2, cabinLong = cabinRear - screenZ
    const pillar = (x: number, z: number, lean = 0) => b.box(trim, [0.09, roofY - belt, 0.11], [x, (roofY + belt) / 2, z], [lean, 0, 0])
    for (const side of [-1, 1]) {
      const x = side * (half - 0.17)
      pillar(x, screenZ + 0.06, -0.1); pillar(x, cabinMid - 0.1); pillar(x, cabinRear - 0.06)
      // Frameless side windows between the pillars.
      b.box(glass, [0.02, roofY - belt - 0.12, cabinLong / 2 - 0.24], [side * (half - 0.15), (roofY + belt) / 2, (screenZ + cabinMid) / 2 + 0.02])
      b.box(glass, [0.02, roofY - belt - 0.12, cabinLong / 2 - 0.24], [side * (half - 0.15), (roofY + belt) / 2, (cabinRear + cabinMid) / 2 - 0.05])
      // Door skins up to the belt line, in paint, with a black handle.
      b.box(paint, [0.03, 0.04, cabinLong - 0.2], [side * (half - 0.07), belt - 0.02, cabinMid])
      b.box(trim, [0.02, 0.03, 0.16], [side * (half - 0.065), belt - 0.1, cabinMid - 0.55])
      b.box(trim, [0.02, 0.03, 0.16], [side * (half - 0.065), belt - 0.1, cabinMid + 0.55])
      // Door mirrors.
      b.box(trim, [0.2, 0.14, 0.07], [side * (half + 0.05), belt + 0.16, screenZ + 0.12])
    }
    // The screen header, rear spine and transverse bridge stay with the body.
    b.box(trim, [OMEGA.width - 0.34, 0.07, 0.11], [0, roofY, screenZ + 0.02])
    b.box(trim, [OMEGA.width - 0.34, 0.07, 0.11], [0, roofY, cabinRear - 0.06])
    b.box(trim, [0.09, 0.06, cabinLong / 2], [0, roofY, cabinMid + cabinLong / 4])
    b.box(trim, [OMEGA.width - 0.34, 0.06, 0.09], [0, roofY, cabinMid - 0.1])
    // The screen and the rear window.
    b.box(glass, [OMEGA.width - 0.5, roofY - belt - 0.1, 0.02], [0, (roofY + belt) / 2, screenZ + 0.03], [-0.1, 0, 0])
    b.box(glass, [OMEGA.width - 0.5, roofY - belt - 0.14, 0.02], [0, (roofY + belt) / 2, cabinRear - 0.03])
    // Wipers, small and black, at the screen's foot.
    for (const side of [-1, 1]) b.box(trim, [0.5, 0.012, 0.02], [side * 0.36, belt + 0.1, screenZ - 0.03], [0, 0, side * 0.25])

    // Inside: dashboard, a screen on it, four seats, a console between the front pair.
    b.box(cabin, [OMEGA.width - 0.42, 0.26, 0.34], [0, belt - 0.08, screenZ + 0.22])
    b.box(lamp, [0.34, 0.16, 0.012], [0.06, belt + 0.02, screenZ + 0.395], [-0.25, 0, 0])
    b.box(cabin, [0.26, 0.24, 0.9], [0, -0.14, 0.1])
    for (const [x, z] of [[-0.45, OMEGA_SEAT[2]], [0.45, OMEGA_SEAT[2]], [-0.45, OMEGA_SEAT[2] + 0.95], [0.45, OMEGA_SEAT[2] + 0.95]] as const) {
      b.box(seat, [0.5, 0.12, 0.5], [x, OMEGA_SEAT[1] - 0.08, z - 0.05])
      b.box(seat, [0.48, 0.6, 0.11], [x, OMEGA_SEAT[1] + 0.25, z + 0.24], [-0.12, 0, 0])
      b.box(seat, [0.24, 0.17, 0.09], [x, OMEGA_SEAT[1] + 0.66, z + 0.29], [-0.12, 0, 0])
    }
    // The cargo floor behind the cabin, where the roof panels are stowed, and the gate.
    b.box(paint, [OMEGA.width - 0.2, 0.5, 0.07], [0, belt - 0.2, rear - 0.04])
    b.box(paint, [OMEGA.width - 0.24, belt + 0.02 - sill, 0.06], [0, (belt + sill) / 2, cabinRear + 0.02])
    // The spare: a full-size wheel on the gate (uses lodTyre so the static merged body stays on merged16|p, #151).
    this.wheel(b, lodTyre, steel, trim, 0, 0.12, rear + OMEGA.wheelWidth / 2 + 0.02, true)
    // Tail lamps: an upright bar each side with a short return at its top and its foot.
    for (const side of [-1, 1]) {
      const x = side * (half - 0.2)
      b.box(tail, [0.05, 0.4, 0.02], [x, 0.14, rear + 0.005])
      b.box(tail, [0.14, 0.045, 0.02], [x - side * 0.05, 0.32, rear + 0.005])
      b.box(tail, [0.14, 0.045, 0.02], [x - side * 0.05, -0.04, rear + 0.005])
    }
    // Headlamps: a squared lamp each side of the bar.
    for (const side of [-1, 1]) b.box(head, [0.2, 0.16, 0.03], [side * (half - 0.26), 0.06, front - 0.005])
    // The lightbar's housing: six bars across the nose, a letter in each of the five bays between them.
    for (let bar = 0; bar < 6; bar++) b.box(trim, [0.025, 0.2, 0.03], [-0.6 + bar * 0.24, 0.24, front - 0.01])
    b.box(trim, [1.5, 0.02, 0.03], [0, 0.345, front - 0.01]); b.box(trim, [1.5, 0.02, 0.03], [0, 0.135, front - 0.01])
    b.build(this.object, this.object.name)

    // The letters, their own mesh: O M E G A in lit blocks, one letter to a slot, read from the front.
    const letters = new Batch()
    const cell = 0.03
    for (const [index, letter] of [...OMEGA_WORD].entries()) {
      const rows = OMEGA_LETTERS[letter], cols = rows[0].length
      // Slots run right to left in x, because the nose faces -z: seen from the front the word reads left to right.
      const centre = 0.6 - (index + 0.5) * 0.24
      for (const [r, row] of rows.entries()) for (let c = 0; c < cols; c++) {
        if (row[c] !== '#') continue
        letters.box(head, [cell, cell, 0.016], [centre + ((cols - 1) / 2 - c) * cell, 0.24 + (2 - r) * cell, front - 0.022])
      }
    }
    // In a group of their own, so they stay one draw of their own: a lamp switch can then dim them alone.
    const bar = new T.Group()
    bar.name = 'omega-lightbar-group'
    this.lightbar = letters.build(bar, 'omega-lightbar')[0]
    this.lightbar.name = 'omega-lightbar'
    this.object.add(bar)

    // The steering wheel, its own group so it turns.
    const wheel = new Batch()
    wheel.add(trim, new T.TorusGeometry(0.17, 0.018, 6, 20), [0, 0, 0])
    wheel.box(trim, [0.3, 0.03, 0.02], [0, 0, 0]); wheel.box(trim, [0.03, 0.15, 0.02], [0, -0.08, 0])
    wheel.build(this.steering, 'omega-steering-wheel')
    this.steering.name = 'omega-steering-wheel'
    const column = new T.Group()
    column.position.set(...OMEGA_WHEEL)
    column.rotation.set(0.42, 0, 0)
    column.add(this.steering)
    this.object.add(column)

    // The inexpensive box stand-in has no sculpted cabin yet.
    this.driver = new GeckoDriver({ wheel: [OMEGA_WHEEL[0] - OMEGA_SEAT[0], OMEGA_WHEEL[1] - OMEGA_SEAT[1], OMEGA_WHEEL[2] - OMEGA_SEAT[2]], wheelRake: 0.42 })
    this.driver.object.position.set(...OMEGA_SEAT)
    this.object.add(this.driver.object)

    // The roof: four panels in the frame over the cabin, stowed on the cargo floor when off.
    const opening: RoofOpening = { centre: [0, roofY + 0.03, cabinMid], halfWidth: half - 0.2, halfLength: cabinLong / 2 - 0.07, stow: [0, belt - 0.36, cabinRear + (rear - cabinRear) / 2] }
    this.roof = new OmegaRoof(opening)
    this.object.add(this.roof.object)
    // The two distant builds, from the same materials, so paint and lamps reach them too.
    const mats = { paint, trim, steel, seat, glass, head, tail, tyre: lodTyre }
    const wheels = options.wheels ?? { radius: OMEGA.wheelRadius, width: OMEGA.wheelWidth, hubX: OMEGA.track, hubY: OMEGA.groundY + OMEGA.wheelRadius }
    this.far = [this.distant(1, mats, wheels, roofY, belt, sill), this.distant(2, mats, wheels, roofY, belt, sill)]
    this.object.add(...this.far)
    // Every static surface that can share a draw does (the driver's and the roof's parts are already theirs).
    mergeStatic(this.object)
    // Cabin surfaces fade in ride view without depth or wire: the outline is the shell's (#653).
    markRideInterior(this.object, m => m === cabin || m === seat || m === lamp)
    markRideInterior(this.steering, () => true)
    this.near = this.object.children.filter(child => !this.far.includes(child as T.Group))
    for (const build of this.far) build.visible = false
    this.setLights(false, true, 1, 1)
    // The cabin is a real one: a tub, a dashboard and seats. The ride camera hides none of it.
    this.object.userData.cockpit = true
  }

  /**
   * A distant build (PATTERN.md rule 4), its own shapes and not the close one thinned. Level 1,
   * from the full-detail distance to four times it: the body's masses, the glasshouse, the
   * wheels as cylinders and the driver as a silhouette, in three draws (the opaque surfaces,
   * the glass, the roof). Level 2, beyond that: a silhouette in one draw.
   */
  private distant(level: 1 | 2, m: Record<'paint' | 'trim' | 'steel' | 'seat' | 'glass' | 'head' | 'tail' | 'tyre', T.Material>, wheels: OmegaLodWheels, roofY: number, belt: number, sill: number): T.Group {
    const group = new T.Group()
    group.name = `${this.object.name}-lod${level}`
    const front = this.front, rear = this.rear, half = OMEGA.width / 2, mid = (front + rear) / 2, long = rear - front
    const screenZ = front + 1.52, cabinRear = rear - 0.55, cabinMid = (screenZ + cabinRear) / 2, cabinLong = cabinRear - screenZ
    const b = new Batch()
    b.box(m.paint, [OMEGA.width - 0.16, belt - sill, long], [0, (belt + sill) / 2, mid])
    b.box(m.trim, [OMEGA.width - 0.2, 0.46, 0.06], [0, 0.1, front + 0.01])
    b.box(m.head, [OMEGA.width - 0.5, 0.14, 0.03], [0, 0.12, front - 0.03])
    for (const side of [-1, 1]) b.box(m.tail, [0.1, 0.4, 0.03], [side * (half - 0.2), 0.14, rear + 0.02])
    const segments = level === 1 ? 12 : 8
    for (const z of omegaAxles(this.is6x6)) for (const side of [-1, 1]) {
      if (wheels.pods) b.box(m.tyre, [wheels.width, wheels.radius * 1.1, wheels.radius * 2.1], [side * wheels.hubX, wheels.hubY - wheels.radius * 0.45, z])
      else b.add(m.tyre, new T.CylinderGeometry(wheels.radius, wheels.radius, wheels.width, segments), [side * wheels.hubX, wheels.hubY, z], [0, 0, Math.PI / 2])
      if (level === 1) b.box(m.trim, [0.3, 0.07, 1.16], [side * (half - 0.02), 0.13, z])
    }
    if (level === 2) {
      // The glasshouse as one dark block.
      b.box(m.trim, [OMEGA.width - 0.34, roofY - belt, cabinLong], [0, (roofY + belt) / 2, cabinMid])
      b.build(group, group.name)
      return group
    }
    b.box(m.trim, [OMEGA.width - 0.1, 0.16, 0.14], [0, sill + 0.14, front + 0.02])
    b.box(m.trim, [OMEGA.width - 0.1, 0.16, 0.14], [0, sill + 0.14, rear - 0.02])
    b.box(m.steel, [1.5, 0.05, 0.62], [0, sill - 0.02, front + 0.26], [-0.42, 0, 0])
    // Four corner posts and the roof's frame.
    for (const side of [-1, 1]) for (const z of [screenZ + 0.06, cabinRear - 0.06]) b.box(m.trim, [0.1, roofY - belt, 0.12], [side * (half - 0.17), (roofY + belt) / 2, z])
    for (const z of [screenZ + 0.02, cabinRear - 0.06]) b.box(m.trim, [OMEGA.width - 0.34, 0.07, 0.11], [0, roofY, z])
    b.box(m.trim, [OMEGA.width - 0.34, 0.06, 0.09], [0, roofY, cabinMid - 0.1])
    b.box(m.trim, [OMEGA.width - 0.42, 0.26, 0.34], [0, belt - 0.08, screenZ + 0.22])
    for (const x of [-0.45, 0.45]) b.box(m.seat, [0.48, 0.7, 0.16], [x, OMEGA_SEAT[1] + 0.2, OMEGA_SEAT[2] + 0.24])
    b.add(m.tyre, new T.CylinderGeometry(OMEGA.wheelRadius, OMEGA.wheelRadius, OMEGA.wheelWidth, 12), [0, 0.12, rear + OMEGA.wheelWidth / 2 + 0.02], [Math.PI / 2, 0, 0])
    this.distantSkin = addGeckoSilhouette(b, OMEGA_SEAT)
    // The glass: the screen, the rear window and one pane a side.
    b.box(m.glass, [OMEGA.width - 0.5, roofY - belt - 0.1, 0.02], [0, (roofY + belt) / 2, screenZ + 0.03], [-0.1, 0, 0])
    b.box(m.glass, [OMEGA.width - 0.5, roofY - belt - 0.14, 0.02], [0, (roofY + belt) / 2, cabinRear - 0.03])
    for (const side of [-1, 1]) b.box(m.glass, [0.02, roofY - belt - 0.12, cabinLong - 0.3], [side * (half - 0.15), (roofY + belt) / 2, cabinMid])
    b.build(group, group.name)
    // The roof, a draw of its own so it can be off: one pane where the four panels sit.
    const roof = new Batch()
    roof.box(m.glass, [OMEGA.width - 0.44, 0.03, cabinLong - 0.14], [0, roofY + 0.03, cabinMid])
    roof.build(this.farRoof, `${group.name}-roof`)
    this.farRoof.name = `${group.name}-roof`
    group.add(this.farRoof)
    return group
  }

  /**
   * Show one detail level: 0 the close build, 1 and 2 the distant ones. The vehicle that wears the
   * body chooses by distance (skins/mergeStatic.ts detailLevel) and hides its own drawn wheels past 0.
   */
  setLevel(level: 0 | 1 | 2): void {
    this.current = level
    for (const part of this.near) part.visible = level === 0 && part.userData.rideSuppressed !== true
    if (this.transferDriverHidden) this.driver.object.visible = false
    this.far[0].visible = level === 1
    this.far[1].visible = level === 2
    if (level !== 0) this.poseDistantRoof?.[level - 1](this.roof.open)
    this.farRoof.visible = this.roof.open < 0.5
  }
  get level(): 0 | 1 | 2 { return this.current }

  /** Replace the invisible loading proxy even if the shell could not be
   * generated. Call while the showroom is detached, as for a body mount. */
  mountDriver(): void {
    if (this.driver instanceof ReyDriver) return
    const proxy = this.driver
    this.driver = new ReyDriver(OMEGA_SEAT)
    this.driver.rig.setCollarLight(this.instrumentDarkness * .55)
    this.syncDriverColors()
    this.driver.object.userData.rideSuppressed = proxy.object.userData.rideSuppressed
    this.near = this.near.map(part => part === proxy.object ? this.driver.object : part)
    proxy.object.removeFromParent()
    proxy.dispose()
    this.object.add(this.driver.object)
    this.setTransferDriverHidden(this.transferDriverHidden)
  }

  setTransferDriverHidden(hidden: boolean): void {
    this.transferDriverHidden = hidden
    const driver = this.driver.object
    driver.visible = !hidden && this.current === 0 && driver.userData.rideSuppressed !== true
  }

  /**
   * The showroom material a sculpted mesh's material name is drawn in. The player's paint and
   * accent (the cladding: arch lips, bumpers, steps, mirror housings), the lamps, the steel, the
   * seats, the glass and the tyres are the box build's own materials, so setColors and setLights
   * reach them unchanged; the trim, plastics, interior, amber lamps and wheel faces are the file's
   * own colours. Undefined for a name the files do not use.
   */
  glbMaterial(name: string): T.MeshStandardMaterial | undefined {
    if (!this.palette) {
      const gloss = craftMaterial('trim', 0x111214, { roughness: 0.16, metalness: 0.1 }); gloss.name = 'gloss'
      const matte = craftMaterial('frame', 0x18191b, { roughness: 0.85 }); matte.name = 'matte'
      const cabin = craftMaterial('trim', 0x232528, { roughness: 0.75 }); cabin.name = 'cabin'
      // The cabin's second grey (seat middles, door cards), its bronze (vents, plaques) and a display's lit face:
      // dim, so a screen reads as on without being a lamp in the driver's eyes.
      const trimlight = craftMaterial('trim', 0x53575e, { roughness: 0.82 }); trimlight.name = 'trimlight'
      const bronze = craftMaterial('frame', 0x8a6644, { roughness: 0.4, metalness: 0.8 }); bronze.name = 'bronze'
      const screen = craftMaterial('lamp', 0x07141d, { glow: INSTRUMENT_DARK_GLOW, glowStrength: 0.38 }); screen.name = 'screen'
      const wheel = craftMaterial('frame', 0x2a2b2e, { roughness: 0.42, metalness: 0.7 }); wheel.name = 'wheel'
      const amber = craftMaterial('lamp', 0x562204, { glow: 0xff7808, glowStrength: AMBER_MARKER }); amber.name = 'amber'
      // The returns and reflectors only catch scene light. The guide has a
      // dark lens colour even when its red emitter is off.
      const ruby = craftMaterial('trim', 0x580b15, { roughness: 0.25, metalness: 0.12 }); ruby.name = 'ruby'
      const tailguide = craftMaterial('lamp', 0x33090e, { roughness: 0.24, glow: TAIL_GUIDE_GLOW, glowStrength: 1 }); tailguide.name = 'tailguide'
      tailguide.emissive.multiplyScalar(this.tailGuideLevel)
      const farlens = craftMaterial('lamp', 0x3f0a11, { glow: OMEGA_COLOURS.tail, glowStrength: 1 }); farlens.name = 'farlens'
      farlens.emissive.copy(this.tail.emissive).multiplyScalar(FAR_LAMPS.lens)
      const farbar = craftMaterial('lamp', 0x3f0a11, { glow: OMEGA_COLOURS.tail, glowStrength: 1 }); farbar.name = 'farbar'
      farbar.emissive.copy(this.tail.emissive).multiplyScalar(FAR_LAMPS.bar)
      const faramber = craftMaterial('lamp', 0x562204, { glow: 0xff7808, glowStrength: AMBER_MARKER * FAR_LAMPS.amber }); faramber.name = 'faramber'
      // A door mirror's face: bright, reflective metal.
      const mirror = craftMaterial('frame', 0xc8d0d8, { roughness: 0.05, metalness: 1 }); mirror.name = 'mirror'
      this.palette = {
        paint: this.paint, accent: this.hook, gloss, matte, silver: this.steel, glass: this.glass,
        head: this.head, fog: this.head, amber, tail: this.tail, cabin, seat: this.seat, tyre: this.tyre, lodTyre: this.lodTyre, wheel,
        trimlight, bronze, screen, mirror, ruby, tailguide, farlens, farbar, faramber,
      }
      this.applyTrim()
    }
    return (this.palette as Record<string, T.MeshStandardMaterial | undefined>)[name]
  }

  /** Map shared track pod material names onto Omega's procedural showroom materials. */
  trackPodMaterial(name: string): T.MeshStandardMaterial {
    if (!this.trackBeltMat) {
      const m = craftMaterial('track', 0x17191d, { roughness: 0.90, metalness: 0.02 })
      m.name = 'omega-track-belt'
      m.userData.trackWidth = TRACK_POD_HALF_WIDTH * 2
      this.trackBeltMat = m
    }
    const low = name.toLowerCase()
    if (name === 'CyberTrack' || low.includes('belt') || low.includes('track')) return this.trackBeltMat
    if (name === 'CyberRotor' || low.includes('rotor') || low.includes('sprocket') || low.includes('steel') || low.includes('pin') || low.includes('clevis')) return this.glbMaterial('silver') ?? this.steel
    if (name === 'CyberAccent' || low.includes('accent') || low.includes('strut')) {
      return this.near.some(part => part.userData.omegaHybrid)
        ? this.glbMaterial('matte')!
        : this.glbMaterial('accent') ?? this.hook
    }
    return this.glbMaterial('wheel') ?? this.trim
  }

  /** True when `mat` is Omega's scrolling Kevlar track belt material. */
  isTrackBeltMaterial(mat: T.Material): boolean { return mat === this.trackBeltMat }

  /** Whether the sculpted meshes are showing in place of the box build. */
  get sculpted(): boolean { return this.glb !== null }
  /** The sculpted roof, door glass and steering wheel, for tests. */
  get sculptedParts(): OmegaSculptedParts | null { return this.glb }

  /**
   * Draw the sculpted meshes (generated base and optional configuration delta) in place of
   * the box build: the close build (composed Class-A exterior shell + shared cabin/hardware,
   * drop glass, roof, steering wheel) and the two distant ones. The box build's
   * shapes are disposed; its materials the sculpted ones share are kept. Call with the showroom detached.
   */
  attachGlb(baseScene: T.Object3D, deltaScene?: T.Object3D | null): void {
    if (this.glb) return
    const nodes = omegaGlbNodes(baseScene, deltaScene)
    const hybrid = baseScene.name === 'omega-hybrid-source'
    const rearShiftZ = this.is6x6 ? OMEGA_6X6_REAR_SHIFT_Z : 0
    const gloss = this.glbMaterial('gloss')!
    const map = (name: string) => this.glbMaterial(name) ?? gloss
    // Static tailgate spare tyre uses lodTyre so Omega's merged body reuses pooled merged16|p while
    // rolling wheels keep full procedural tyre bump via glbMaterial('tyre') (#151).
    const bodyMap = (name: string) => {
      if (name === 'tyre') return this.lodTyre
      if (hybrid && name === 'receiver-lip') return this.hook
      if (hybrid && name === 'accent') return this.glbMaterial('matte')!
      return map(name)
    }
    const unlit = new Set<T.Material>([this.glass, this.head, this.tail, this.palette!.amber, this.palette!.tailguide,
      this.palette!.farlens, this.palette!.farbar, this.palette!.faramber])
    const shade = (root: T.Object3D, on: boolean) => root.traverse(o => {
      if (o instanceof T.Mesh) {
        const lit = !unlit.has(o.material as T.Material)
        o.castShadow = on && lit
        o.receiveShadow = lit
      }
    })
    const detachGlass = (root: T.Group): T.Mesh[] => {
      const panes: T.Mesh[] = []
      root.traverse(o => {
        if (o instanceof T.Mesh && o.material === this.glass) panes.push(o)
      })
      for (const pane of panes) pane.removeFromParent()
      return panes
    }

    const palette = this.palette!
    const cabinMaterials = new Set<T.Material>([palette.cabin, palette.seat, palette.trimlight, palette.bronze, palette.screen])
    const cabinBatchName = 'omega-cabin-details'
    const body = stockDraws(baseScene, nodes.body, `body:${rearShiftZ}`, palette, () => {
      const tub = baseScene.getObjectByName('omega-cabin-tub')
      const parts = bakeGlbNode(nodes.body, bodyMap, 'omega-body')
      if (nodes.sharedFront) parts.add(bakeGlbNode(nodes.sharedFront, bodyMap, 'omega-shared-front'))
      if (nodes.sharedRear) parts.add(bakeGlbNode(nodes.sharedRear, bodyMap, 'omega-shared-rear', rearShiftZ))
      // Ride fades the structural shell as a whole and hides cabin details.
      // Keep each in its own packed draw so the fade can classify the meshes.
      const cabin = new T.Group(), details: T.Mesh[] = []
      parts.traverse(o => {
        // The generated body node contains the structural shell and trim.
        // Its cabin tint is also used on the floor and inner shell walls.
        if (tub && o.parent === parts && o instanceof T.Mesh && o.material === palette.cabin) return
        if (o instanceof T.Mesh && !Array.isArray(o.material) && cabinMaterials.has(o.material)) details.push(o)
      })
      for (const detail of details) cabin.add(detail)
      // Authored cabin details keep the Ride hide rule regardless of their material.
      const sculptCabin = baseScene.getObjectByName('omega-cabin-detail-source')
      if (sculptCabin) cabin.add(bakeGlbNode(sculptCabin, bodyMap, sculptCabin.name))
      // The dashboard fascia follows the hull fade. Its materials also occur
      // on cabin details that Ride hides, so mount it after the material split.
      const fascia = baseScene.getObjectByName('omega-dashboard-fascia')
      let finishInstruments: ReturnType<typeof addOmegaInstrumentGeometry> = undefined
      if (fascia) {
        const dashboard = bakeGlbNode(fascia, bodyMap, fascia.name)
        finishInstruments = addOmegaInstrumentGeometry(dashboard, palette.screen, palette.matte)
        parts.add(dashboard)
      }
      if (tub) parts.add(bakeGlbNode(tub, bodyMap, tub.name))
      shade(parts, true)
      shade(cabin, false)
      // Cached draws must retain the original fixed pane sources for sorting.
      const fixedPanes = [...detachGlass(parts), ...detachGlass(cabin)]
      mergeStatic(parts, true)
      cutDriverDoor(parts, 'shell')
      finishInstruments?.(parts)
      mergeStatic(cabin, true)
      cutDriverDoor(cabin, 'lining')
      for (const part of [...cabin.children]) {
        part.name = cabinBatchName
        parts.add(part)
      }
      if (fixedPanes.length) parts.add(...fixedPanes)
      return parts
    })
    body.name = 'omega-body'
    this.instruments = OmegaInstruments.mount(body)
    this.driverDoor = mountDriverDoor(body)
    // Cached stock draws restore mesh names and materials, so set the Ride flag
    // on both fresh and cached mounts.
    body.traverse(o => { if (o instanceof T.Mesh && o.name === cabinBatchName) o.userData.rideInterior = true })

    // The side glass pivots at the foot. The rear pane translates in the same
    // dropping group, with its pitch fixed and its aft travel set in body space.
    const dropBaked = new T.Group()
    dropBaked.name = 'omega-drop-glass-parts'
    if (nodes.dropGlass) {
      dropBaked.add(bakeGlbNode(nodes.dropGlass, map, 'omega-drop-glass-all'))
    } else {
      if (nodes.dropGlassSide) dropBaked.add(bakeGlbNode(nodes.dropGlassSide, map, 'omega-drop-glass-side'))
      if (nodes.dropGlassBack) dropBaked.add(bakeGlbNode(nodes.dropGlassBack, map, 'omega-drop-glass-back', rearShiftZ))
    }
    const backFrom = this.rear - 0.7 - (nodes.dropGlass ? rearShiftZ : 0)
    const [left, right, back] = splitByTriangle(dropBaked, 3, (x, _y, z) => z > backFrom ? 2 : x < 0 ? 0 : 1)
    if (nodes.dropGlass && rearShiftZ) back.traverse(o => {
      if (o instanceof T.Mesh) o.geometry.translate(0, 0, rearShiftZ)
    })
    const footOf = (g: T.Group, which: 'left' | 'right' | 'back') => {
      const box = new T.Box3().setFromObject(g), c = box.getCenter(new T.Vector3())
      if (box.isEmpty()) return new T.Vector3()
      return which === 'back' ? new T.Vector3(c.x, box.min.y, box.max.z) : new T.Vector3(which === 'left' ? box.min.x : box.max.x, box.min.y, c.z)
    }
    const glass = { left: pivotAt(left, footOf(left, 'left'), 'omega-glass-left'), right: pivotAt(right, footOf(right, 'right'), 'omega-glass-right'), back: pivotAt(back, footOf(back, 'back'), 'omega-glass-back') }
    const glassBackHome = glass.back.position.clone()
    const drop = new T.Group(); drop.name = 'omega-drop-glass'
    drop.add(glass.left, glass.right, glass.back)
    // The four Sky Panels, each its own piece that slides back under the rear roof (omegaGlb.ts
    // omegaRoofPanelPose): split from the file's one roof mesh by side and by the bow, the front
    // spine going with the front pair, each hung from its own middle so it can tilt to the roof's curve.
    const roofBaked = bakeGlbNode(nodes.roof, map, 'omega-roof-parts')
    let allMovingGlass = true
    for (const group of [left, right, back, roofBaked]) group.traverse(o => {
      if (o instanceof T.Mesh && o.material !== this.glass) allMovingGlass = false
    })
    const fixedGlass = new T.Group()
    fixedGlass.name = 'omega-fixed-glass-gate'
    const fixedPanes = detachGlass(body)
    if (fixedPanes.length) fixedGlass.add(...fixedPanes)
    body.add(fixedGlass)
    const panelParts = splitByTriangle(roofBaked, 4, (x, _y, z) => (z > ROOF_BOW_Z ? 2 : 0) + (x > 0 ? 1 : 0))
    const sealEdits: ((amount: number) => void)[] = []
    const panels = panelParts.map((part, index) => {
      shade(part, false)
      const panes = detachGlass(part)
      mergeStatic(part, true)
      if (panes.length) part.add(...panes)
      const rigid = new T.Box3(), point = new T.Vector3()
      part.traverse(o => {
        if (!(o instanceof T.Mesh)) return
        const { position, uv } = o.geometry.attributes
        const seal: { i: number; x: number; y: number; dx: number; dy: number }[] = []
        for (let i = 0; i < position.count; i++) {
          point.fromBufferAttribute(position, i)
          if (uv?.getX(i) !== 2) rigid.expandByPoint(point)
          else seal.push({ i, x: point.x, y: point.y, dx: Math.sign(point.x) * 0.727 - point.x, dy: uv.getY(i) - point.y })
        }
        if (seal.length) sealEdits.push(amount => {
          for (const { i, x, y, dx, dy } of seal) {
            position.setX(i, x + dx * amount)
            position.setY(i, y + dy * amount)
          }
          position.needsUpdate = true
        })
      })
      const home = rigid.getCenter(new T.Vector3())
      return pivotAt(part, home, `omega-roof-panel-${index}`)
    })
    let sealRetraction = 0
    const retractSeals = (amount: number) => {
      if (amount === sealRetraction) return
      sealRetraction = amount
      for (const edit of sealEdits) edit(amount)
    }
    const panelHomes = panels.map(panel => panel.position.clone())
    const roof = new T.Group(); roof.name = 'omega-roof'
    roof.add(...panels)
    let frontRoofBar: T.Group | undefined
    if (nodes.frontRoofBar) {
      const part = bakeGlbNode(nodes.frontRoofBar, map, 'omega-front-roof-bar-parts')
      shade(part, true)
      mergeStatic(part, true)
      const home = new T.Box3().setFromObject(part).getCenter(new T.Vector3())
      frontRoofBar = pivotAt(part, home, 'omega-front-roof-bar')
    }
    // The steering wheel turns about its column: a pivot at the wheel's centre, the parts offset back.
    // Interior cabin steering wheel does not need to cast exterior sun shadows (#445).
    const steerParts = bakeGlbNode(nodes.steering, map, 'omega-steering-parts')
    shade(steerParts, false)
    mergeStatic(steerParts, true)
    steerParts.position.set(-STEERING_PIVOT[0], -STEERING_PIVOT[1], -STEERING_PIVOT[2])
    const steer = new T.Group(); steer.name = 'omega-steering'; steer.position.set(...STEERING_PIVOT); steer.add(steerParts)

    const close = new T.Group(); close.name = `${this.object.name}-sculpted`
    close.userData.omegaHybrid = hybrid
    close.add(body, drop, roof, steer)
    if (frontRoofBar) close.add(frontRoofBar)
    const { closedGlass, movingGlass } = createOmegaGlassBatches(
      close, [glass.left, glass.right, glass.back, ...panels, fixedGlass], glass.back, this.glass, allMovingGlass,
    )
    const closedGlassGate = new T.Group()
    closedGlassGate.name = 'omega-closed-glass-gate'
    if (closedGlass) {
      closedGlassGate.add(closedGlass)
      close.add(closedGlassGate)
    }
    const movingGlassGate = new T.Group()
    movingGlassGate.name = 'omega-moving-glass-gate'
    if (movingGlass) {
      movingGlassGate.add(movingGlass.mesh)
      close.add(movingGlassGate)
    }
    markRideInterior(steer, () => true)
    // From the seat the ride camera hides the glass as well as the driver, so the view out is clear (ChaseCamera hideInRide).
    close.traverse(o => { if (o instanceof T.Mesh && o.material === this.glass) o.userData.hideInRide = true })

    const distant = (node: T.Object3D, level: 1 | 2) => {
      const part = stockDraws(baseScene, node, `lod${level}`, this.palette!, () => {
        const group = bakeGlbNode(node, bodyMap, 'omega-lod')
        shade(group, level === 1)
        mergeStatic(group, true)
        return group
      })
      part.name = `${this.object.name}-lod${level}`
      return part
    }
    const lod1 = distant(nodes.lod1, 1), lod2 = distant(nodes.lod2, 2)
    markReducedShowroomDetail(lod1); markReducedShowroomDetail(lod2)

    // The stand-in is retired under cover, before the showroom binds the playable rig.
    const keep = new Set<T.Material>(Object.values(this.palette!))
    this.mountDriver()
    const retired = [...this.near.filter(part => part !== this.driver.object), ...this.far]
    const geometries = new Set<T.BufferGeometry>(), materials = new Set<T.Material>()
    for (const part of retired) {
      part.removeFromParent()
      part.traverse(o => {
        if (!(o instanceof T.Mesh)) return
        geometries.add(o.geometry)
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (!keep.has(m)) materials.add(m)
      })
    }
    for (const g of geometries) g.dispose()
    for (const m of materials) m.dispose()
    if (retired.length) retire(...retired)

    this.object.add(close, lod1, lod2)
    this.near = [close, this.driver.object]
    this.far = [lod1, lod2]
    this.poseDistantRoof = [distantRoofMotion(lod1, this.is6x6), distantRoofMotion(lod2, this.is6x6)]
    this.glb = { roof, panels, panelHomes, retractSeals, frontRoofBar, frontRoofBarHome: frontRoofBar?.position.clone(), drop, glass, glassBackHome, closedGlass, closedGlassGate, movingGlass, movingGlassGate, fixedGlass, steer }
    this.posedSculptedRoof = undefined
    this.setLevel(this.current)
    this.setRoofOpen(this.roof.open)
    if (hybrid && this.instruments) {
      this.instrumentScreen = palette.screen
      this.updateInstrumentLight()
    }
  }

  private driverDoor?: ReturnType<typeof mountDriverDoor>
  private doorAmount = 0
  get driverDoorOffset(): Readonly<T.Vector3> | undefined { return this.driverDoor?.offset }

  setDriverDoor(amount: number): void {
    if (!this.driverDoor || amount === this.doorAmount) return
    this.doorAmount = amount
    this.driverDoor.slide(amount)
    this.posedSculptedRoof = NaN
    this.poseGlbRoof(this.roof.open)
  }

  /** The sculpted Sky Panels and door glass for an opening amount (omegaGlb.ts omegaRoofPanelPose, omegaGlassPose). */
  private poseGlbRoof(open: number): void {
    const glb = this.glb
    if (!glb || this.posedSculptedRoof === open) return
    this.posedSculptedRoof = open
    glb.retractSeals(roofSealRetraction(open))
    for (let i = 0; i < glb.panels.length; i++) {
      const pose = omegaRoofPanelPose(i, open, this.is6x6, this.panelPose), home = glb.panelHomes[i], panel = glb.panels[i]
      panel.position.set(home.x, home.y + pose.dy, home.z + pose.dz)
      panel.rotation.set(pose.tilt, 0, 0)
    }
    if (glb.frontRoofBar && glb.frontRoofBarHome) {
      const bar = glb.frontRoofBar, home = glb.frontRoofBarHome
      const left = glb.panels[0], leftHome = glb.panelHomes[0]
      bar.position.copy(home).sub(leftHome).applyEuler(left.rotation).add(left.position)
      bar.rotation.copy(left.rotation)
    }
    const glass = omegaGlassPose(open, this.glassPose)
    glb.drop.position.y = 0 - glass.drop
    // Upright is outward at the top: the left pane turns about +Z, the right the other way.
    glb.glass.left.rotation.z = glass.side
    glb.glass.right.rotation.z = -glass.side
    glb.glass.back.position.z = glb.glassBackHome.z + glass.rearDz
    const closed = glb.closedGlass !== null && open <= 1e-4 && !this.doorAmount
    glb.movingGlassGate.visible = !closed
    if (!closed) glb.movingGlass?.update(this.driverDoor?.offset)
    if (glb.closedGlass) {
      // Ride snapshots the glass leaves. Keep roof state on the parents so
      // restoring those leaves in Chase cannot select an old roof assembly.
      glb.closedGlassGate.visible = closed
      glb.fixedGlass.visible = !closed
      glb.roof.visible = !closed
      glb.drop.visible = !closed
    }
  }

  /**
   * The player's paint on the body, their accent on the recovery hooks (on the sculpted meshes, the
   * cladding), and their trim (issue 529) on everything drawn gloss black: the greenhouse and the
   * top of the doors, the trim, and the spare's black outer rim. Inside, the trim's hue tints the
   * cabin, seats and the lighter trim, much more faintly (trimTint.ts).
   */
  setColors(body: T.ColorRepresentation, accent: T.ColorRepresentation, trim?: T.ColorRepresentation, skin = this.driverSkin): void {
    this.driverSkin = skin
    this.paint.color.set(body)
    this.hook.color.set(accent)
    if (trim !== undefined) { this.trimColour.set(trim); this.applyTrim() }
    this.syncDriverColors()
  }

  private syncDriverColors(): void {
    this.distantSkin?.set(this.driverSkin)
    if (this.driver instanceof ReyDriver) {
      this.driver.rig.setColors('#' + this.paint.color.getHexString(), '#' + this.hook.color.getHexString(),
        '#' + this.trimColour.getHexString(), this.driverSkin)
    } else this.driver.skinColor.set(this.driverSkin)
  }

  /** The trim colour last given (gloss black until then), and the interior's own colours it tints. */
  private readonly trimColour = new T.Color(OMEGA_COLOURS.trim)
  private readonly interiorBase = new Map<T.MeshStandardMaterial, T.Color>()
  private applyTrim(): void {
    const c = this.trimColour
    this.trim.color.copy(c)
    this.cabin.color.copy(c)
    if (!this.palette) return
    const p = this.palette as Record<string, T.MeshStandardMaterial | undefined>
    p.gloss?.color.copy(c)
    for (const key of ['cabin', 'seat', 'trimlight']) {
      const m = p[key]
      if (!m) continue
      let base = this.interiorBase.get(m)
      if (!base) { base = m.color.clone(); this.interiorBase.set(m, base) }
      trimTint(m.color, base, c)
    }
  }

  /**
   * The lamps. Tail lamps and roof clearance markers glow at dusk, night, and dark underwater
   * depths (`Math.max(night, headLevel)`) and flare strongly under braking; headlamps and the lit
   * letters stay lit as always-on HDR DRLs in daylight, brighten further with `headLevel`, and
   * turn dark when `headlights` is false (Zorb).
   */
  setLights(braking: boolean, headlights = true, night = 1, headLevel = night): void {
    const safeNight = Number.isFinite(night) ? Math.max(0, Math.min(1, night)) : 1
    const safeHead = Number.isFinite(headLevel) ? Math.max(0, Math.min(1, headLevel)) : safeNight
    const drl = HEAD_DRL * Math.max(0, headlightDrl.value)
    const k = headlights ? drl + (HEAD_GLOW - drl) * safeHead : 0
    this.head.emissive.setHex(OMEGA_COLOURS.lamp).multiplyScalar(k)
    const dark = Math.max(safeNight, safeHead)
    this.instrumentDarkness = dark
    if (this.driver instanceof ReyDriver) this.driver.rig.setCollarLight(dark * .55)
    this.updateInstrumentLight()
    const tailScale = braking ? TAIL_BRAKE : headlights ? TAIL_IDLE * (0.25 + 0.75 * dark) : 0
    this.tail.emissive.setHex(OMEGA_COLOURS.tail).multiplyScalar(tailScale)
    this.tailGuideLevel = braking ? TAIL_GUIDE_BRAKE : headlights ? TAIL_GUIDE_IDLE * dark : 0
    if (this.palette) {
      this.palette.amber.emissive.setHex(0xff7808).multiplyScalar(headlights ? AMBER_MARKER * (0.3 + 0.7 * dark) : 0)
      this.palette.tailguide.emissive.setHex(TAIL_GUIDE_GLOW).multiplyScalar(this.tailGuideLevel)
      this.palette.farlens.emissive.copy(this.tail.emissive).multiplyScalar(FAR_LAMPS.lens)
      this.palette.farbar.emissive.copy(this.tail.emissive).multiplyScalar(FAR_LAMPS.bar)
      this.palette.faramber.emissive.copy(this.palette.amber.emissive).multiplyScalar(FAR_LAMPS.amber)
    }
  }

  private updateInstrumentLight(): void {
    // Only the hybrid glyphs use this slot after mounting. Keep its live Color and
    // fixed multiplier so every packed tier and the normal Ride fade read the same emission.
    this.instrumentScreen?.emissive.copy(instrumentDarkGlow).lerp(
      instrumentDayGlow, 1 - T.MathUtils.smoothstep(this.instrumentDarkness, 0, 1),
    )
  }

  /** A wheel: a tyre with a squared shoulder, a dark rim and a steel hub. `flat` lays it against the gate. */
  private wheel(b: Batch, tyre: T.Material, steel: T.Material, trim: T.Material, x: number, y: number, z: number, flat = false): void {
    const turn: [number, number, number] = flat ? [Math.PI / 2, 0, 0] : [0, 0, Math.PI / 2]
    b.add(tyre, new T.CylinderGeometry(OMEGA.wheelRadius, OMEGA.wheelRadius, OMEGA.wheelWidth, 20, 1, true), [x, y, z], turn)
    for (const end of [-1, 1]) {
      const out: [number, number, number] = flat ? [x, y, z + end * OMEGA.wheelWidth / 2] : [x + end * OMEGA.wheelWidth / 2, y, z]
      b.add(tyre, new T.RingGeometry(OMEGA.wheelRadius * 0.62, OMEGA.wheelRadius, 20), out, flat ? [end > 0 ? 0 : Math.PI, 0, 0] : [0, end * Math.PI / 2, 0])
      b.add(trim, new T.CylinderGeometry(OMEGA.wheelRadius * 0.62, OMEGA.wheelRadius * 0.62, 0.02, 14), flat ? [x, y, z + end * (OMEGA.wheelWidth / 2 - 0.03)] : [x + end * (OMEGA.wheelWidth / 2 - 0.03), y, z], turn)
      b.add(steel, new T.CylinderGeometry(0.09, 0.09, 0.03, 8), flat ? [x, y, z + end * (OMEGA.wheelWidth / 2 - 0.012)] : [x + end * (OMEGA.wheelWidth / 2 - 0.012), y, z], turn)
    }
  }

  /** Once a frame: the wheel and the driver's hands turn with `steer` (-1 left to 1 right), the driver sways with the rest. */
  update(steer: number, accel: number, dt: number, bump = 0): void {
    this.driver.update(steer, accel, dt, bump)
    this.steering.rotation.z = this.driver.pose.wheel
    // The sculpted wheel turns the same way by the same angle, about its own column.
    this.glb?.steer.quaternion.setFromAxisAngle(STEERING_AXIS, this.driver.pose.wheel)
  }

  get instrumentsVisible(): boolean { return this.current === 0 && this.instruments !== undefined }

  updateInstruments(speed: number, drive: number): void {
    this.instruments?.update(speed, drive)
  }

  /** 0 a closed SUV, 1 the four roof panels off and stowed. */
  setRoofOpen(open: number): void {
    this.roof.setRoofOpen(open)
    this.farRoof.visible = this.roof.open < 0.5
    this.poseGlbRoof(this.roof.open)
    if (this.current !== 0) this.poseDistantRoof?.[this.current - 1](this.roof.open)
  }

  /** Show the close build whole (every roof panel in place, the driver) for a covered warm-up. Returns the undo. */
  exposeAllForWarm(): () => void {
    const restoreRoof = this.roof.exposeAllForWarm(), driverShown = this.driver.object.visible
    this.driver.object.visible = true
    for (const part of this.near) part.visible = true
    // Not the distant builds. They only ever wear plain paint (mergeStatic.ts: plain from
    // DETAIL_PAINT_RATIO of the near distance, distant builds from DETAIL_FAR_RATIO of it), and the
    // looks that show them (bots/BotRenderWarm.ts medium and silhouette) warm that. Shown in a
    // close draw they built a painted shader of their own (the far body carries the tyres, so the
    // tread relief; about 70 KB of WGSL) that nothing ever draws.
    // The far roof stays out over whichever distant build is shown, so the roof off compiles nothing.
    this.farRoof.visible = true
    this.poseGlbRoof(0)
    return () => { restoreRoof(); this.poseGlbRoof(this.roof.open); this.setLevel(this.current); this.driver.object.visible = driverShown }
  }

  /** Triangles of the close build, including only the selected glazing draw. */
  get triangles(): number {
    const glb = this.glb
    if (!glb) return this.near.reduce((count, part) => count + triangleCount(part), 0)
    let count = 0
    for (const part of this.near) part.traverseVisible(o => {
      if (!(o instanceof T.Mesh) || o.userData.omegaGlassProxy) return
      if (o === glb.closedGlass && !glb.closedGlassGate.visible) return
      if (o === glb.movingGlass?.mesh && !glb.movingGlassGate.visible) return
      const { index, attributes, drawRange } = o.geometry
      count += Math.min(drawRange.count, (index?.count ?? attributes.position.count) - drawRange.start) / 3
    })
    return count
  }
  dispose(): { geometries: number; materials: number } {
    if (this.driver instanceof ReyDriver) this.driver.rig.dispose()
    const counts = disposeCraft(this.object)
    // The sculpted meshes' own materials sit inside merged draws, which disposeCraft does not see.
    if (this.palette) for (const m of new Set(Object.values(this.palette))) m.dispose()
    this.cabin.dispose()
    this.trackBeltMat?.dispose()
    return counts
  }
}
