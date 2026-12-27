/**
 * The gecko driver (issue 451): a small golden-orange alien gecko in a cream and gold spacesuit,
 * seated with its hands on a steering wheel. From the owner's reference art: a rounded snout
 * and brow ridges, large cobalt eyes with dark pupils and white catchlights, a smile, a glowing
 * hexagonal amber chest core, a band of cyan light round the top of its collar, and a cream
 * cape pinned at the shoulders.
 *
 * Built from plain shapes at run time: no model, no texture, no shader of its own. Every
 * material is a plain one tagged with a showroom role. Four draws (the body, the head, the hands and the
 * cape: each rigid part is merged to one by skins/mergeStatic.ts, which keeps every surface's own colour
 * and light), under 4,500 triangles in all.
 *
 * Frame: the vehicle's (+X right, +Y up, -Z forward). The origin is the seat: the driver's hips,
 * on the seat cushion. `wheel` is where the steering wheel's centre is, in the same frame.
 */
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import { Batch, craftMaterial, disposeCraft, triangleCount } from '../omega/craftKit'
import { DEFAULT_SKIN } from '../../../shared/protocol'
import { mergeStatic } from '../skins/mergeStatic'

/** Colours, from the reference art. */
export const GECKO_COLOURS = { skin: Number.parseInt(DEFAULT_SKIN.slice(1), 16), belly: 0xf7b85a, eye: 0x1f55d8, suit: 0xe9dcc4, seam: 0xc99a3c, core: 0xffa62b, halo: 0x6fe6ff, cape: 0xe6d6bc } as const

export interface GeckoOptions {
  skin?: string
  /** The steering wheel's centre from the seat, metres. Left out: 0.42 m ahead and 0.32 m up. */
  wheel?: readonly [number, number, number]
  /** How far the wheel leans back from upright, radians. */
  wheelRake?: number
}

/** Heights from the seat, metres: the collar, and the middle and top of the head. */
export const GECKO = { collar: 0.5, head: 0.74, top: 0.845, snout: 0.2, shoulder: 0.19 } as const

/** Triangles `addGeckoSilhouette` adds, at most. */
export const GECKO_SILHOUETTE_TRIANGLES = 200

/**
 * The driver at a distance, for a vehicle's middle detail level (PATTERN.md rule 4): a torso, a
 * head with its snout and a cape, as plain shapes in the caller's batch, seated at `at`. Its
 * own build, not the close driver thinned: nothing here turns or sways. Too far to be seen as
 * more than a shape, the furthest level leaves the driver out.
 */
export function addGeckoSilhouette(b: Batch, at: readonly [number, number, number]): T.Color {
  const suit = craftMaterial('trim', GECKO_COLOURS.suit, { roughness: 0.42, metalness: 0.15 }); suit.name = 'suit'
  const skin = craftMaterial('trim', GECKO_COLOURS.skin, { roughness: 0.55 }); skin.name = 'skin'
  const cloth = craftMaterial('trim', GECKO_COLOURS.cape, { roughness: 0.85 }); cloth.name = 'cape'
  const [x, y, z] = at
  b.add(suit, new T.SphereGeometry(0.2, 8, 5), [x, y + 0.25, z + 0.02], [0, 0, 0], [1.2, 1.35, 0.85])
  b.add(skin, new T.SphereGeometry(0.115, 8, 5), [x, y + GECKO.head, z], [0, 0, 0], [1.22, 0.9, 1.1])
  b.add(skin, new T.SphereGeometry(0.085, 6, 4), [x, y + GECKO.head - 0.025, z - 0.095], [0, 0, 0], [1.25, 0.72, 1.1])
  b.box(cloth, [0.5, 0.56, 0.03], [x, y + 0.2, z + 0.17], [0.12, 0, 0])
  return skin.color
}

export class GeckoDriver {
  readonly object = new T.Group()
  /** Turns into corners. */
  readonly head = new T.Group()
  /** Both forearms and hands, turning about the steering wheel's own axis. */
  readonly hands = new T.Group()
  /** Sways with the craft's motion. */
  readonly cape = new T.Group()
  private readonly shoulders = new T.Group()
  private headTurn = 0
  private wheelTurn = 0
  private sway = 0
  private swaySpeed = 0
  private lean = 0

  readonly skinColor: T.Color

  constructor(options: GeckoOptions = {}) {
    const wheel = options.wheel ?? [0, 0.32, -0.42], rake = options.wheelRake ?? 0.42
    this.object.name = 'gecko-driver'
    // Seated driver is always hidden in local Ride view at every opacity level (#679).
    this.object.userData.hideInRide = true
    this.object.userData.rideDriver = true
    const skin = craftMaterial('trim', GECKO_COLOURS.skin, { roughness: 0.55 }); skin.name = 'skin'
    this.skinColor = skin.color.set(options.skin ?? DEFAULT_SKIN)
    const belly = craftMaterial('trim', GECKO_COLOURS.belly, { roughness: 0.6 }); belly.name = 'belly'
    const suit = craftMaterial('trim', GECKO_COLOURS.suit, { roughness: 0.42, metalness: 0.15 }); suit.name = 'suit'
    const seam = craftMaterial('accent', GECKO_COLOURS.seam, { roughness: 0.3, metalness: 0.8 }); seam.name = 'seam'
    // Lit trim is a `lamp`: it keeps its own colour. (`glow` is the shared additive light in the vehicle's accent hue, for nozzles.)
    const core = craftMaterial('lamp', GECKO_COLOURS.core, { glow: GECKO_COLOURS.core, glowStrength: 2.4 }); core.name = 'core'
    const halo = craftMaterial('lamp', GECKO_COLOURS.halo, { glow: GECKO_COLOURS.halo, glowStrength: 2.2 }); halo.name = 'halo'
    const eye = craftMaterial('trim', GECKO_COLOURS.eye, { roughness: 0.08, metalness: 0.1 }); eye.name = 'eye'
    const dark = craftMaterial('trim', 0x0b0c10, { roughness: 0.25 }); dark.name = 'dark'
    const light = craftMaterial('lamp', 0xffffff, { glow: 0xffffff, glowStrength: 1.6 }); light.name = 'catchlight'
    const cloth = craftMaterial('trim', GECKO_COLOURS.cape, { roughness: 0.85 }); cloth.name = 'cape'

    // The body: an armoured torso, wider at the shoulders, with plates, gold seams and the chest core.
    const body = new Batch()
    body.add(suit, new T.SphereGeometry(0.2, 16, 12), [0, 0.25, 0.02], [0, 0, 0], [1.05, 1.3, 0.8])
    body.add(suit, new T.SphereGeometry(0.12, 12, 8), [-GECKO.shoulder, 0.4, 0.02], [0, 0, 0], [1, 0.8, 0.9])
    body.add(suit, new T.SphereGeometry(0.12, 12, 8), [GECKO.shoulder, 0.4, 0.02], [0, 0, 0], [1, 0.8, 0.9])
    // Hips and thighs, forward along the seat.
    body.add(suit, new T.SphereGeometry(0.17, 12, 8), [0, 0.03, 0], [0, 0, 0], [1.15, 0.7, 0.95])
    for (const side of [-1, 1]) body.add(suit, new T.CylinderGeometry(0.075, 0.065, 0.36, 10), [side * 0.1, 0.02, -0.2], [Math.PI / 2, 0, 0])
    // Chest plates: a breastplate and two ribs below it, each a shallow slab standing a little proud.
    body.box(suit, [0.24, 0.13, 0.04], [0, 0.36, -0.135], [-0.12, 0, 0])
    body.box(suit, [0.2, 0.09, 0.04], [0, 0.24, -0.15], [0.02, 0, 0])
    body.box(suit, [0.16, 0.07, 0.04], [0, 0.15, -0.14], [0.2, 0, 0])
    // Gold seams between the plates and down the flanks.
    body.box(seam, [0.25, 0.008, 0.012], [0, 0.295, -0.158])
    body.box(seam, [0.21, 0.008, 0.012], [0, 0.192, -0.163])
    for (const side of [-1, 1]) {
      body.box(seam, [0.008, 0.2, 0.012], [side * 0.125, 0.29, -0.14], [-0.05, 0, side * 0.1])
      // The collar's gold shoulder pins, where the cape is hung.
      body.add(seam, new T.SphereGeometry(0.022, 8, 6), [side * 0.17, 0.46, -0.06])
      // Amber accent slits either side of the core, and small cyan ones below them.
      body.box(core, [0.05, 0.01, 0.008], [side * 0.085, 0.4, -0.152], [0, 0, side * -0.5])
      body.box(halo, [0.022, 0.007, 0.008], [side * 0.075, 0.235, -0.172])
      body.box(halo, [0.018, 0.006, 0.008], [side * 0.06, 0.15, -0.168])
    }
    // The chest core: a glowing amber hexagon in a gold bezel.
    body.add(seam, new T.CylinderGeometry(0.058, 0.058, 0.014, 6), [0, 0.355, -0.158], [Math.PI / 2 - 0.12, 0, 0])
    body.add(core, new T.CylinderGeometry(0.044, 0.044, 0.018, 6), [0, 0.355, -0.162], [Math.PI / 2 - 0.12, 0, 0])
    // The collar: a cream ring the neck rises through, its upper band lit cyan, so the glow comes from the
    // collar itself (the owner, 9 December 2026: it was a ring hovering over the suit).
    body.add(suit, new T.CylinderGeometry(0.105, 0.125, 0.06, 20, 1, true), [0, GECKO.collar - 0.02, 0.01])
    body.add(halo, new T.CylinderGeometry(0.1065, 0.1105, 0.018, 20, 1, true), [0, GECKO.collar - 0.001, 0.01])
    // Upper arms, from the shoulders down and forward toward the wheel.
    for (const side of [-1, 1]) body.add(suit, new T.CylinderGeometry(0.05, 0.045, 0.24, 10), [side * 0.215, 0.31, -0.07], [0.75, 0, side * 0.12])
    body.build(this.object, 'gecko')

    // The neck and head: smooth, rounded, no flat faces.
    const head = new Batch()
    head.add(skin, new T.CylinderGeometry(0.058, 0.075, 0.24, 14), [0, GECKO.head - 0.16, 0.005])
    head.add(skin, new T.SphereGeometry(0.115, 16, 12), [0, GECKO.head, 0], [0, 0, 0], [1.22, 0.9, 1.1])
    // The snout, forward and a little down, and the paler jaw under it.
    head.add(skin, new T.SphereGeometry(0.085, 14, 10), [0, GECKO.head - 0.025, -0.095], [0, 0, 0], [1.25, 0.72, 1.1])
    head.add(belly, new T.SphereGeometry(0.075, 12, 8), [0, GECKO.head - 0.06, -0.075], [0, 0, 0], [1.2, 0.5, 1.05])
    for (const side of [-1, 1]) {
      // Brow ridges over the eyes, the eyes themselves, their pupils and their catchlights.
      head.add(skin, new T.SphereGeometry(0.052, 12, 8), [side * 0.078, GECKO.head + 0.062, -0.04], [0, 0, 0], [1.1, 0.75, 1])
      head.add(eye, new T.SphereGeometry(0.041, 12, 8), [side * 0.082, GECKO.head + 0.03, -0.072])
      head.add(dark, new T.SphereGeometry(0.022, 10, 8), [side * 0.086, GECKO.head + 0.03, -0.097], [0, 0, 0], [1, 1, 0.6])
      head.add(light, new T.SphereGeometry(0.008, 6, 4), [side * 0.086 + 0.01, GECKO.head + 0.042, -0.108])
      // Nostrils.
      head.add(dark, new T.SphereGeometry(0.006, 6, 4), [side * 0.02, GECKO.head - 0.005, -0.182])
    }
    // The smile: an arc round the front of the snout below the nostrils, laid on the snout's own surface (its
    // section there, 0.015 under the snout's middle) and turned up a little at its ends. It stood above the
    // nostrils and 1.5 cm proud of the snout, a mouth floating over the nose (the owner, 9 December 2026).
    head.add(dark, new T.TorusGeometry(0.09, 0.0045, 5, 14, Math.PI * 0.66), [0, GECKO.head - 0.04, -0.095], [Math.PI / 2 + 0.2, 0, Math.PI + (Math.PI - Math.PI * 0.66) / 2], [1.12, 0.985, 1])
    this.head.name = 'gecko-head'
    head.build(this.head, 'gecko-head')
    this.object.add(this.head)

    // Forearms and hands, built about the wheel's centre so they turn with it.
    const hands = new Batch()
    for (const side of [-1, 1]) {
      // From the elbow to the rim, in the wheel's own frame: the rim is 0.17 m out, the elbow back toward the body.
      hands.add(suit, new T.CylinderGeometry(0.045, 0.038, 0.22, 10), [side * 0.185, -0.02, 0.13], [Math.PI / 2 - 0.25, 0, side * -0.08])
      hands.add(skin, new T.SphereGeometry(0.043, 10, 8), [side * 0.17, 0.005, 0.01], [0, 0, 0], [1, 0.85, 1.15])
      // Three stubby fingers over the rim.
      for (const f of [-1, 0, 1]) hands.add(skin, new T.SphereGeometry(0.014, 6, 4), [side * 0.17 + f * 0.018, 0.03, -0.012])
    }
    this.hands.name = 'gecko-hands'
    this.hands.position.set(wheel[0], wheel[1], wheel[2])
    this.hands.rotation.set(rake, 0, 0)
    const turning = new T.Group()
    hands.build(turning, 'gecko-hands')
    this.hands.add(turning)
    this.object.add(this.hands)

    // The cape: a sheet hung from the shoulders, falling behind the seat back, with a few folds.
    const sheet = new T.PlaneGeometry(0.62, 0.62, 8, 6)
    const p = sheet.attributes.position
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) / 0.31, v = (p.getY(i) + 0.31) / 0.62
      // Wrapped a little round the shoulders at the top, flaring and rippling toward the hem.
      const wrap = u * u * 0.16 * v, fold = Math.sin(u * 5.2) * 0.022 * (1 - v)
      p.setXYZ(i, u * (0.24 + 0.08 * (1 - v)), (v - 1) * 0.58, 0.02 + (1 - v) * 0.1 - wrap + fold)
    }
    sheet.computeVertexNormals()
    // Build a thin two-sided FrontSide shell instead of DoubleSide so the cape shares the pooled
    // FrontSide showroom, ride-depth, and ride-fade pipelines (-3 WebGPU pipelines, #151).
    const back = sheet.clone()
    const bp = back.attributes.position, bn = back.attributes.normal
    for (let i = 0; i < bp.count; i++) {
      bp.setXYZ(i, bp.getX(i) - bn.getX(i) * 0.004, bp.getY(i) - bn.getY(i) * 0.004, bp.getZ(i) - bn.getZ(i) * 0.004)
    }
    const idx = back.index!
    for (let i = 0; i < idx.count; i += 3) {
      const b1 = idx.getX(i + 1)
      idx.setX(i + 1, idx.getX(i + 2))
      idx.setX(i + 2, b1)
    }
    back.computeVertexNormals()
    const cape = new Batch()
    cape.add(cloth, sheet)
    cape.add(cloth, back)
    cape.build(this.cape, 'gecko-cape')
    this.cape.name = 'gecko-cape'
    this.cape.position.set(0, 0.47, 0.1)
    this.shoulders.add(this.cape)
    this.object.add(this.shoulders)
    // Shaded by the car round it, as its body is (it casts none): and with the body's materials,
    // the body's shaders (a driver that took no shadow built its own copies of them).
    this.object.traverse(o => { if (o instanceof T.Mesh) o.receiveShadow = true })
    // One draw for each rigid part: the body here, and the head, the hands and the cape in their own groups.
    mergeStatic(this.object)
    this.object.userData.cockpit = true
  }

  /**
   * Once a frame. `steer` is -1 (left) to 1 (right); `accel` the craft's forward acceleration as a
   * share of its hardest, -1 braking to 1; `bump` anything vertical that shakes it, about -1 to 1.
   * The head looks a little into a corner, the hands turn the wheel, the cape trails under
   * acceleration and bounces on a bump, the shoulders lean a touch.
   */
  update(steer: number, accel: number, dt: number, bump = 0): void {
    const s = Number.isFinite(steer) ? Math.max(-1, Math.min(1, steer)) : 0
    const a = Number.isFinite(accel) ? Math.max(-1, Math.min(1, accel)) : 0
    const b = Number.isFinite(bump) ? Math.max(-1, Math.min(1, bump)) : 0
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    const ease = (rate: number) => 1 - Math.exp(-rate * step)
    this.headTurn += (-s * 0.38 - this.headTurn) * ease(6)
    this.wheelTurn += (-s * 1.1 - this.wheelTurn) * ease(14)
    this.lean += (a * 0.07 - this.lean) * ease(4)
    // The cape is a damped spring: it trails back under acceleration and rings a little after a bump.
    const wanted = a * 0.28
    this.swaySpeed += ((wanted - this.sway) * 40 - this.swaySpeed * 6 + b * 9) * step
    this.sway = Math.max(-0.5, Math.min(0.6, this.sway + this.swaySpeed * step))
    this.head.rotation.set(-this.lean * 0.5, this.headTurn, 0)
    ;(this.hands.children[0] as T.Object3D).rotation.set(0, 0, this.wheelTurn)
    this.cape.rotation.set(this.sway, 0, -s * 0.05)
    this.shoulders.rotation.set(this.lean, 0, 0)
  }

  /** How far the head and the wheel are turned now, radians, and the cape's swing. For tests and tools. */
  get pose(): { head: number; wheel: number; cape: number } { return { head: this.headTurn, wheel: this.wheelTurn, cape: this.sway } }
  get triangles(): number { return triangleCount(this.object) }
  dispose(): { geometries: number; materials: number } {
    const counts = disposeCraft(this.object)
    retire(this.object)
    return counts
  }
}
