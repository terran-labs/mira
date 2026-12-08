/**
 * The Omega (issue 451): a large, squared-off electric SUV in satin blue with blacked-out trim,
 * built from plain shapes at run time. Upright flat screen, bold squared wheel arches, steel
 * skid plates front and rear, a full-size spare on the rear gate, recovery hooks, a lit bar
 * across the nose that spells O M E G A (five bays between six bars), and an open cabin with a dashboard, wheel, seats and
 * roll bars, so it reads from above with its sky roof off (omegaRoof.ts). The gecko drives
 * (drivers/GeckoDriver.ts).
 *
 * No model, no texture, no shader of its own: plain materials tagged with showroom roles. Twelve
 * draws with its driver and its roof on: the body's opaque surfaces merged to one and its glass to
 * another (skins/mergeStatic.ts, which keeps every surface's own colour and light), the letters, the
 * steering wheel, the driver's four parts and the four roof panels. `is6x6` stretches the cargo bay and adds a third axle.
 *
 * Frame: +X right, +Y up, -Z forward, metres. The origin is the middle of the body between the
 * first and last axles, 0.95 m above the ground. This module is geometry only: wheels here are
 * drawn where they belong but nothing turns or springs them (the vehicle that wears this body does).
 */
import * as T from 'three/webgpu'
import { GeckoDriver } from '../drivers/GeckoDriver'
import { Batch, craftMaterial, disposeCraft, triangleCount } from './craftKit'
import { OmegaRoof, type RoofOpening } from './omegaRoof'
import { mergeStatic } from '../skins/mergeStatic'

/** Satin deep blue paint, and the trim. */
export const OMEGA_COLOURS = { paint: 0x1d3f73, trim: 0x0c0e11, steel: 0x8a9099, seat: 0x23262b, lamp: 0xeaf4ff, tail: 0xff2a1a } as const

/** The body's size, metres: length, width and height of the 4x4, how much longer the 6x6 is, and the ground under the origin. */
export const OMEGA = { length: 5, width: 2.2, height: 2, stretch: 1.3, groundY: -0.95, wheelRadius: 0.47, wheelWidth: 0.34, track: 0.93 } as const

/** The driver's seat (hips) and the steering wheel's centre: left-hand drive. */
export const OMEGA_SEAT: readonly [number, number, number] = [-0.45, -0.12, 0.22]
export const OMEGA_WHEEL: readonly [number, number, number] = [-0.45, 0.2, -0.2]
/** The first-person eye: ahead of the driver's snout, behind the screen. */
export const OMEGA_EYE: readonly [number, number, number] = [-0.45, 0.62, -0.5]

/** The lightbar's letters, as rows of lit cells, top row first. */
export const OMEGA_LETTERS: Readonly<Record<string, readonly string[]>> = {
  O: ['###', '#.#', '#.#', '#.#', '###'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  E: ['###', '#..', '###', '#..', '###'],
  G: ['####', '#...', '#.##', '#..#', '####'],
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
}
export const OMEGA_WORD = 'OMEGA'

export interface OmegaOptions { is6x6?: boolean; paint?: number }

/** Where the axles are along the body, metres (-Z forward): two for the 4x4, three for the 6x6. */
export function omegaAxles(is6x6 = false): number[] {
  return is6x6 ? [-1.6, 1.55, 1.55 + OMEGA.stretch] : [-1.6, 1.55]
}

export class OmegaBody {
  readonly object = new T.Group()
  readonly driver: GeckoDriver
  readonly roof: OmegaRoof
  readonly is6x6: boolean
  /** The lit letters, one mesh, for tests and for a lamp switch. */
  readonly lightbar: T.Mesh
  /** Front and rear ends of the body along z, metres. */
  readonly front = -OMEGA.length / 2
  readonly rear: number
  private readonly steering = new T.Group()

  constructor(options: OmegaOptions = {}) {
    this.is6x6 = Boolean(options.is6x6)
    const extra = this.is6x6 ? OMEGA.stretch : 0
    const rear = this.rear = OMEGA.length / 2 + extra
    const front = this.front, half = OMEGA.width / 2
    this.object.name = this.is6x6 ? 'omega-6x6' : 'omega'

    const paint = craftMaterial('paint', options.paint ?? OMEGA_COLOURS.paint, { roughness: 0.72, metalness: 0.25 }); paint.name = 'paint'
    const trim = craftMaterial('trim', OMEGA_COLOURS.trim, { roughness: 0.6, metalness: 0.2 }); trim.name = 'trim'
    const steel = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.35, metalness: 0.9 }); steel.name = 'steel'
    const seat = craftMaterial('trim', OMEGA_COLOURS.seat, { roughness: 0.85 }); seat.name = 'seat'
    const glass = craftMaterial('glass', 0x16222e, { roughness: 0.08, metalness: 0.2, opacity: 0.4 }); glass.name = 'glass'
    const lamp = craftMaterial('lamp', OMEGA_COLOURS.lamp, { glow: OMEGA_COLOURS.lamp, glowStrength: 2.6 }); lamp.name = 'lamp'
    const tail = craftMaterial('lamp', OMEGA_COLOURS.tail, { glow: OMEGA_COLOURS.tail, glowStrength: 2 }); tail.name = 'tail'
    const tyre = craftMaterial('tyre', 0x121212, { roughness: 0.95 }); tyre.name = 'tyre'
    const hook = craftMaterial('accent', 0xd8581c, { roughness: 0.45, metalness: 0.5 }); hook.name = 'hook'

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

    // Wheel arches: squared trapezoids standing proud of the body, and the wheels under them.
    const axles = omegaAxles(this.is6x6)
    for (const z of axles) for (const side of [-1, 1]) {
      const x = side * OMEGA.track
      // The arch: a flat top and two raked legs.
      b.box(trim, [0.3, 0.07, 1.16], [side * (half - 0.02), 0.13, z])
      b.box(trim, [0.3, 0.07, 0.5], [side * (half - 0.02), -0.07, z - 0.7], [0.72, 0, 0])
      b.box(trim, [0.3, 0.07, 0.5], [side * (half - 0.02), -0.07, z + 0.7], [-0.72, 0, 0])
      this.wheel(b, tyre, steel, trim, x, OMEGA.groundY + OMEGA.wheelRadius, z)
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
      // Roof rails along each side, and the side windows between the pillars.
      b.box(trim, [0.11, 0.07, cabinLong], [x, roofY, cabinMid])
      b.box(glass, [0.02, roofY - belt - 0.12, cabinLong / 2 - 0.24], [side * (half - 0.15), (roofY + belt) / 2, (screenZ + cabinMid) / 2 + 0.02])
      b.box(glass, [0.02, roofY - belt - 0.12, cabinLong / 2 - 0.24], [side * (half - 0.15), (roofY + belt) / 2, (cabinRear + cabinMid) / 2 - 0.05])
      // Door skins up to the belt line, in paint, with a black handle.
      b.box(paint, [0.03, 0.04, cabinLong - 0.2], [side * (half - 0.07), belt - 0.02, cabinMid])
      b.box(trim, [0.02, 0.03, 0.16], [side * (half - 0.065), belt - 0.1, cabinMid - 0.55])
      b.box(trim, [0.02, 0.03, 0.16], [side * (half - 0.065), belt - 0.1, cabinMid + 0.55])
      // Door mirrors.
      b.box(trim, [0.2, 0.14, 0.07], [side * (half + 0.05), belt + 0.16, screenZ + 0.12])
    }
    // Screen header, centre spine and rear header: the frame the roof panels sit in.
    b.box(trim, [OMEGA.width - 0.34, 0.07, 0.11], [0, roofY, screenZ + 0.02])
    b.box(trim, [OMEGA.width - 0.34, 0.07, 0.11], [0, roofY, cabinRear - 0.06])
    b.box(trim, [0.09, 0.06, cabinLong], [0, roofY, cabinMid])
    b.box(trim, [OMEGA.width - 0.34, 0.06, 0.09], [0, roofY, cabinMid - 0.1])
    // The screen and the rear window.
    b.box(glass, [OMEGA.width - 0.5, roofY - belt - 0.1, 0.02], [0, (roofY + belt) / 2, screenZ + 0.03], [-0.1, 0, 0])
    b.box(glass, [OMEGA.width - 0.5, roofY - belt - 0.14, 0.02], [0, (roofY + belt) / 2, cabinRear - 0.03])
    // Wipers, small and black, at the screen's foot.
    for (const side of [-1, 1]) b.box(trim, [0.5, 0.012, 0.02], [side * 0.36, belt + 0.1, screenZ - 0.03], [0, 0, side * 0.25])

    // Inside: dashboard, a screen on it, four seats, a console between the front pair.
    b.box(trim, [OMEGA.width - 0.42, 0.26, 0.34], [0, belt - 0.08, screenZ + 0.22])
    b.box(lamp, [0.34, 0.16, 0.012], [0.06, belt + 0.02, screenZ + 0.395], [-0.25, 0, 0])
    b.box(trim, [0.26, 0.24, 0.9], [0, -0.14, 0.1])
    for (const [x, z] of [[-0.45, OMEGA_SEAT[2]], [0.45, OMEGA_SEAT[2]], [-0.45, OMEGA_SEAT[2] + 0.95], [0.45, OMEGA_SEAT[2] + 0.95]] as const) {
      b.box(seat, [0.5, 0.12, 0.5], [x, OMEGA_SEAT[1] - 0.08, z - 0.05])
      b.box(seat, [0.48, 0.6, 0.11], [x, OMEGA_SEAT[1] + 0.25, z + 0.24], [-0.12, 0, 0])
      b.box(seat, [0.24, 0.17, 0.09], [x, OMEGA_SEAT[1] + 0.66, z + 0.29], [-0.12, 0, 0])
    }
    // The cargo floor behind the cabin, where the roof panels are stowed, and the gate.
    b.box(paint, [OMEGA.width - 0.2, 0.5, 0.07], [0, belt - 0.2, rear - 0.04])
    b.box(paint, [OMEGA.width - 0.24, belt + 0.02 - sill, 0.06], [0, (belt + sill) / 2, cabinRear + 0.02])
    // The spare: a full-size wheel on the gate.
    this.wheel(b, tyre, steel, trim, 0, 0.12, rear + OMEGA.wheelWidth / 2 + 0.02, true)
    // Tail lamps: an upright bar each side with a short return at its top and its foot.
    for (const side of [-1, 1]) {
      const x = side * (half - 0.2)
      b.box(tail, [0.05, 0.4, 0.02], [x, 0.14, rear + 0.005])
      b.box(tail, [0.14, 0.045, 0.02], [x - side * 0.05, 0.32, rear + 0.005])
      b.box(tail, [0.14, 0.045, 0.02], [x - side * 0.05, -0.04, rear + 0.005])
    }
    // Headlamps: a squared lamp each side of the bar.
    for (const side of [-1, 1]) b.box(lamp, [0.2, 0.16, 0.03], [side * (half - 0.26), 0.06, front - 0.005])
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
        letters.box(lamp, [cell, cell, 0.016], [centre + ((cols - 1) / 2 - c) * cell, 0.24 + (2 - r) * cell, front - 0.022])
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

    // The driver, seated behind the wheel.
    this.driver = new GeckoDriver({ wheel: [OMEGA_WHEEL[0] - OMEGA_SEAT[0], OMEGA_WHEEL[1] - OMEGA_SEAT[1], OMEGA_WHEEL[2] - OMEGA_SEAT[2]], wheelRake: 0.42 })
    this.driver.object.position.set(...OMEGA_SEAT)
    this.object.add(this.driver.object)

    // The roof: four panels in the frame over the cabin, stowed on the cargo floor when off.
    const opening: RoofOpening = { centre: [0, roofY + 0.03, cabinMid], halfWidth: half - 0.2, halfLength: cabinLong / 2 - 0.07, stow: [0, belt - 0.36, cabinRear + (rear - cabinRear) / 2] }
    this.roof = new OmegaRoof(opening)
    this.object.add(this.roof.object)
    // Every static surface that can share a draw does (the driver's and the roof's parts are already theirs).
    mergeStatic(this.object)
    // The cabin is a real one: a tub, a dashboard and seats. The ride camera hides none of it.
    this.object.userData.cockpit = true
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
  }

  /** 0 a closed SUV, 1 the four roof panels off and stowed. */
  setRoofOpen(open: number): void { this.roof.setRoofOpen(open) }

  /** Show everything at once (every roof panel in place, the driver) for a covered warm-up. Returns the undo. */
  exposeAllForWarm(): () => void {
    const restoreRoof = this.roof.exposeAllForWarm(), driverShown = this.driver.object.visible
    this.driver.object.visible = true
    return () => { restoreRoof(); this.driver.object.visible = driverShown }
  }

  get triangles(): number { return triangleCount(this.object) }
  dispose(): { geometries: number; materials: number } { return disposeCraft(this.object) }
}
