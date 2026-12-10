/**
 * Articulated procedural character rig for Rey, the playable Space Gecko (#459).
 *
 * Shares the exact visual DNA of `GeckoDriver.ts` (GECKO_COLOURS, wedge gecko snout, stylized
 * cobalt lens eyes with catchlights, hexagonal chest core, glowing atmospheric calibration
 * collar rim rising cleanly from the collar edge, satin armor torso with gold seams, matte
 * limbs, space boots with small sole lights, three-lobed hands with suction pads, 5-segment
 * jointed gecko tail, and flowing tunic/cape on damped springs).
 *
 * Colour mapping (owner direction, 8 December 2026):
 *   - Color 1 (`body`): spacesuit armor & flowing tunic
 *   - Color 2 (`accent`): gecko skin (head, hands, tail)
 *   - Energy accents (collar rim, boot lights, hoverboard, Dune shield): non-black luminous tint
 *     via `pickReyEnergyHex` so stealth/dark paints never blank out Rey's glow.
 */
import * as T from 'three/webgpu'
import { GECKO_COLOURS } from '../drivers/GeckoDriver'
import { craftMaterial, disposeCraft, triangleCount } from '../omega/craftKit'
import { mergeStatic } from '../skins/mergeStatic'
import { pickReyEnergyHex } from './params'

export interface ReyPoseInput {
  readonly dt: number
  /** Horizontal ground speed (m/s). */
  readonly speed: number
  /** Signed forward speed along Rey's facing (m/s). */
  readonly forwardSpeed: number
  /** Signed lateral strafe/carve speed (m/s). */
  readonly lateralSpeed: number
  /** Vertical speed (m/s). */
  readonly verticalSpeed: number
  /** Steering / carving input (-1 left to +1 right). */
  readonly steer: number
  /** True when grounded on terrain or hovering on board over ground/water. */
  readonly grounded: boolean
  /** Hoverboard deploy blend (0 on foot .. 1 full hoverboard stance). */
  readonly boardBlend: number
  /** Board carving roll angle (radians). */
  readonly bankRad: number
  /** Precipice squirrel-suit glide blend (0..1). */
  readonly glideBlend: number
  /** True when towed by energy grapple (wakeboarding / aerial tow). */
  readonly towed: boolean
  /** Landing/ollie vertical crouch pulse (0..1). */
  readonly crouch: number
}

interface LimbRig {
  readonly hip: T.Group
  readonly knee: T.Group
  readonly ankle: T.Group
}

interface ArmRig {
  readonly shoulder: T.Group
  readonly elbow: T.Group
}

const TAIL_SEGMENTS = 5

export class ReyRig {
  readonly object = new T.Group()
  readonly pelvis = new T.Group()
  readonly torso = new T.Group()
  readonly head = new T.Group()
  readonly tunic = new T.Group()
  readonly cape = new T.Group()
  readonly boardAnchor = new T.Group()

  private readonly leftLeg: LimbRig
  private readonly rightLeg: LimbRig
  private readonly leftArm: ArmRig
  private readonly rightArm: ArmRig
  private readonly tailJoints: T.Group[] = []
  private readonly tunicPanels: T.Group[] = []

  // Live colour-updatable materials
  private readonly suitMat: T.MeshStandardMaterial
  private readonly limbMat: T.MeshStandardMaterial
  private readonly tunicMat: T.MeshStandardMaterial
  private readonly skinMat: T.MeshStandardMaterial
  private readonly bellyMat: T.MeshStandardMaterial
  private readonly haloMat: T.MeshStandardMaterial
  private readonly bootLightMat: T.MeshStandardMaterial
  private readonly bootMat: T.MeshStandardMaterial
  private readonly tmpColor = new T.Color()

  // Procedural spring animation state
  private walkPhase = 0
  private tailSwish = 0
  private capeAngle = 0
  private capeVel = 0
  private headYaw = 0
  private stanceYaw = 0

  constructor() {
    this.object.name = 'rey-rig'

    // Materials matching GeckoDriver aesthetic, tintable by player's shared Body + Accent pair.
    // Match GeckoDriver's 'trim' role so single-mesh bones (tunic, tail) share Mid suspension showroom 2
    // instead of compiling standalone unmerged showroom shaders.
    this.suitMat = craftMaterial('trim', GECKO_COLOURS.suit, { roughness: 0.36, metalness: 0.18 })
    this.limbMat = craftMaterial('trim', 0xc9bba3, { roughness: 0.68, metalness: 0.08 })
    this.tunicMat = craftMaterial('trim', GECKO_COLOURS.cape, { roughness: 0.82, doubleSided: true })
    this.skinMat = craftMaterial('trim', GECKO_COLOURS.skin, { roughness: 0.52, metalness: 0.04 })
    this.bellyMat = craftMaterial('trim', GECKO_COLOURS.belly, { roughness: 0.58, metalness: 0.02 })
    const seamMat = craftMaterial('trim', GECKO_COLOURS.seam, { roughness: 0.3, metalness: 0.78 })
    this.bootMat = craftMaterial('trim', 0x3b4450, { roughness: 0.45, metalness: 0.42 })
    const bootMat = this.bootMat
    const coreMat = craftMaterial('lamp', GECKO_COLOURS.core, { glow: GECKO_COLOURS.core, glowStrength: 2.4 })
    this.haloMat = craftMaterial('lamp', GECKO_COLOURS.halo, { glow: GECKO_COLOURS.halo, glowStrength: 2.3 })
    this.bootLightMat = craftMaterial('lamp', GECKO_COLOURS.halo, { glow: GECKO_COLOURS.halo, glowStrength: 1.9 })
    const eyeMat = craftMaterial('trim', GECKO_COLOURS.eye, { roughness: 0.08, metalness: 0.14 })
    const darkMat = craftMaterial('trim', 0x0b0c10, { roughness: 0.25 })
    const catchlightMat = craftMaterial('lamp', 0xffffff, { glow: 0xffffff, glowStrength: 1.8 })
    const padMat = craftMaterial('trim', 0xf6c989, { roughness: 0.7 })

    // Origin of `ReyRig` is Rey's hip/body centre (~0.92 m above soles of boots).
    // Hoverboard anchor sits cleanly underneath Rey's space boots.
    this.boardAnchor.name = 'rey-board-anchor'
    this.boardAnchor.position.set(0, -0.88, 0)
    this.object.add(this.boardAnchor)

    this.pelvis.name = 'rey-pelvis'
    this.pelvis.position.set(0, -0.02, 0)
    this.object.add(this.pelvis)

    // Pelvis / hip core
    const hipMesh = new T.Mesh(new T.SphereGeometry(0.165, 14, 10), this.suitMat)
    hipMesh.scale.set(1.12, 0.78, 0.92)
    this.pelvis.add(hipMesh)
    const beltMesh = new T.Mesh(new T.CylinderGeometry(0.175, 0.185, 0.06, 14), seamMat)
    beltMesh.position.y = 0.06
    this.pelvis.add(beltMesh)

    // Torso (satin armor breastplate, gold seams, hexagonal amber core, glowing atmospheric collar rim)
    this.torso.name = 'rey-torso'
    this.torso.position.set(0, 0.08, 0)
    this.pelvis.add(this.torso)

    const chest = new T.Mesh(new T.SphereGeometry(0.195, 16, 12), this.suitMat)
    chest.position.set(0, 0.24, 0.01)
    chest.scale.set(1.06, 1.32, 0.82)
    this.torso.add(chest)

    const breastplate = new T.Mesh(new T.BoxGeometry(0.24, 0.14, 0.045), this.suitMat)
    breastplate.position.set(0, 0.34, -0.135)
    breastplate.rotation.x = -0.12
    this.torso.add(breastplate)

    const ribPlate = new T.Mesh(new T.BoxGeometry(0.2, 0.095, 0.042), this.suitMat)
    ribPlate.position.set(0, 0.22, -0.148)
    this.torso.add(ribPlate)

    // Gold armor seams & shoulder pauldrons
    const seamLine = new T.Mesh(new T.BoxGeometry(0.25, 0.01, 0.014), seamMat)
    seamLine.position.set(0, 0.275, -0.158)
    this.torso.add(seamLine)
    for (const side of [-1, 1]) {
      const pauldron = new T.Mesh(new T.SphereGeometry(0.105, 12, 8), this.suitMat)
      pauldron.position.set(side * 0.21, 0.39, 0.01)
      pauldron.scale.set(1.0, 0.82, 0.92)
      this.torso.add(pauldron)
      const pin = new T.Mesh(new T.SphereGeometry(0.022, 8, 6), seamMat)
      pin.position.set(side * 0.17, 0.45, -0.05)
      this.torso.add(pin)
      const slit = new T.Mesh(new T.BoxGeometry(0.026, 0.008, 0.01), this.haloMat)
      slit.position.set(side * 0.08, 0.22, -0.172)
      this.torso.add(slit)
    }

    // Hexagonal glowing chest core in gold bezel
    const bezel = new T.Mesh(new T.CylinderGeometry(0.056, 0.056, 0.016, 6), seamMat)
    bezel.position.set(0, 0.34, -0.156)
    bezel.rotation.x = Math.PI / 2 - 0.12
    this.torso.add(bezel)
    const core = new T.Mesh(new T.CylinderGeometry(0.042, 0.042, 0.02, 6), coreMat)
    core.position.set(0, 0.34, -0.161)
    core.rotation.x = Math.PI / 2 - 0.12
    this.torso.add(core)

    // Atmospheric calibration collar: glow rises smoothly from the collar's upper rim (no floating halo!)
    const collarBase = new T.Mesh(new T.CylinderGeometry(0.108, 0.128, 0.065, 20, 1, true), this.suitMat)
    collarBase.position.set(0, 0.48, 0.005)
    this.torso.add(collarBase)
    const collarGlow = new T.Mesh(new T.CylinderGeometry(0.109, 0.114, 0.022, 20, 1, true), this.haloMat)
    collarGlow.position.set(0, 0.506, 0.005)
    this.torso.add(collarGlow)

    // Wedge-shaped Space Gecko head with short thick neck & stylized cobalt lens eyes (no painted smile)
    this.head.name = 'rey-head'
    this.head.position.set(0, 0.52, 0.005)
    this.torso.add(this.head)

    const neck = new T.Mesh(new T.CylinderGeometry(0.062, 0.078, 0.16, 12), this.skinMat)
    neck.position.set(0, 0.07, 0)
    this.head.add(neck)

    const cranium = new T.Mesh(new T.SphereGeometry(0.118, 16, 12), this.skinMat)
    cranium.position.set(0, 0.21, 0)
    cranium.scale.set(1.24, 0.88, 1.12)
    this.head.add(cranium)

    // Wedge gecko snout & paler underside jaw
    const snout = new T.Mesh(new T.SphereGeometry(0.088, 14, 10), this.skinMat)
    snout.position.set(0, 0.185, -0.102)
    snout.scale.set(1.22, 0.68, 1.18)
    this.head.add(snout)
    const jaw = new T.Mesh(new T.SphereGeometry(0.076, 12, 8), this.bellyMat)
    jaw.position.set(0, 0.155, -0.082)
    jaw.scale.set(1.18, 0.48, 1.1)
    this.head.add(jaw)

    for (const side of [-1, 1]) {
      const brow = new T.Mesh(new T.SphereGeometry(0.05, 12, 8), this.skinMat)
      brow.position.set(side * 0.08, 0.268, -0.042)
      brow.scale.set(1.12, 0.72, 1.05)
      this.head.add(brow)
      // Stylized lens eye (flattened convex lens rather than cartoon ball)
      const lens = new T.Mesh(new T.SphereGeometry(0.043, 14, 10), eyeMat)
      lens.position.set(side * 0.085, 0.236, -0.074)
      lens.scale.set(0.95, 1.08, 0.72)
      this.head.add(lens)
      const pupil = new T.Mesh(new T.SphereGeometry(0.023, 10, 8), darkMat)
      pupil.position.set(side * 0.09, 0.236, -0.094)
      pupil.scale.set(0.82, 1.12, 0.5)
      this.head.add(pupil)
      const catchlight = new T.Mesh(new T.SphereGeometry(0.0085, 6, 4), catchlightMat)
      catchlight.position.set(side * 0.09 + 0.01, 0.249, -0.105)
      this.head.add(catchlight)
      const nostril = new T.Mesh(new T.SphereGeometry(0.006, 6, 4), darkMat)
      nostril.position.set(side * 0.022, 0.2, -0.194)
      this.head.add(nostril)
    }

    // Flowing tunic skirts around hips (front, back, left, right articulated panels)
    this.tunic.name = 'rey-tunic'
    this.tunic.position.set(0, 0.03, 0)
    this.pelvis.add(this.tunic)
    const panelSpecs: readonly [number, number, number, number, number, number][] = [
      // [x, z, width, height, rotY, outwardTilt]
      [0, 0.155, 0.34, 0.44, 0, 0.14],
      [0, -0.145, 0.26, 0.38, Math.PI, 0.1],
      [-0.175, 0.0, 0.24, 0.4, -Math.PI * 0.5, 0.12],
      [0.175, 0.0, 0.24, 0.4, Math.PI * 0.5, 0.12],
    ]
    for (const [px, pz, w, h, ry, tilt] of panelSpecs) {
      const piv = new T.Group()
      piv.position.set(px, 0, pz)
      piv.rotation.y = ry
      const geo = new T.PlaneGeometry(w, h, 4, 4)
      const pos = geo.attributes.position
      for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i) / (w * 0.5)
        const v = (pos.getY(i) + h * 0.5) / h // 1 top, 0 hem
        const flare = (1 - v) * 0.075
        const ripple = Math.sin(u * 4.2) * 0.015 * (1 - v)
        pos.setXYZ(i, u * (w * 0.5 + flare * 0.65), (v - 1) * h, flare + ripple)
      }
      geo.computeVertexNormals()
      const mesh = new T.Mesh(geo, this.tunicMat)
      mesh.rotation.x = tilt
      piv.add(mesh)
      this.tunic.add(piv)
      this.tunicPanels.push(piv)
    }

    // Flowing shoulder cloak / cape behind torso
    this.cape.name = 'rey-cape'
    this.cape.position.set(0, 0.46, 0.11)
    this.torso.add(this.cape)
    const capeGeo = new T.PlaneGeometry(0.68, 0.78, 8, 6)
    const cp = capeGeo.attributes.position
    for (let i = 0; i < cp.count; i++) {
      const u = cp.getX(i) / 0.34
      const v = (cp.getY(i) + 0.39) / 0.78
      const wrap = u * u * 0.15 * v
      const fold = Math.sin(u * 5.0) * 0.025 * (1 - v)
      cp.setXYZ(i, u * (0.25 + 0.12 * (1 - v)), (v - 1) * 0.76, 0.02 + (1 - v) * 0.12 - wrap + fold)
    }
    capeGeo.computeVertexNormals()
    this.cape.add(new T.Mesh(capeGeo, this.tunicMat))

    // Articulated two-bone legs with matte sleeves and space boots with small sole lights
    this.leftLeg = this.buildLeg(-1, bootMat)
    this.rightLeg = this.buildLeg(1, bootMat)

    // Articulated arms with matte sleeves and flat three-lobed gecko hands with suction pads
    this.leftArm = this.buildArm(-1, padMat)
    this.rightArm = this.buildArm(1, padMat)

    // 5-segment jointed gecko tail hanging low from pelvis
    let parent: T.Object3D = this.pelvis
    for (let i = 0; i < TAIL_SEGMENTS; i++) {
      const joint = new T.Group()
      joint.name = `rey-tail-${i}`
      if (i === 0) {
        joint.position.set(0, -0.04, 0.15)
        joint.rotation.x = -0.58
      } else {
        joint.position.set(0, 0, 0.165)
        joint.rotation.x = 0.14
      }
      const r0 = 0.062 * (1 - i * 0.15)
      const r1 = 0.062 * (1 - (i + 1) * 0.15)
      const seg = new T.Mesh(new T.CylinderGeometry(Math.max(0.012, r1), Math.max(0.018, r0), 0.175, 10), this.skinMat)
      seg.rotation.x = Math.PI / 2
      seg.position.z = 0.085
      joint.add(seg)
      parent.add(joint)
      this.tailJoints.push(joint)
      parent = joint
    }

    this.object.traverse(o => {
      if (o instanceof T.Mesh) {
        o.castShadow = true
        o.receiveShadow = true
      }
    })
    // Merge static primitives per articulated bone (like GeckoDriver) to cut ~50 draw calls down to ~14
    // and share the existing merged showroom shader program instead of compiling unmerged variants.
    mergeStatic(this.object)
  }

  private buildLeg(side: -1 | 1, bootMat: T.MeshStandardMaterial): LimbRig {
    const hip = new T.Group()
    hip.position.set(side * 0.115, -0.05, 0)
    this.pelvis.add(hip)

    const thigh = new T.Mesh(new T.CylinderGeometry(0.068, 0.056, 0.38, 10), this.limbMat)
    thigh.position.y = -0.19
    hip.add(thigh)

    const knee = new T.Group()
    knee.position.set(0, -0.38, 0)
    hip.add(knee)

    const kneeCap = new T.Mesh(new T.SphereGeometry(0.058, 10, 8), this.suitMat)
    knee.add(kneeCap)
    const shin = new T.Mesh(new T.CylinderGeometry(0.054, 0.048, 0.36, 10), this.limbMat)
    shin.position.y = -0.18
    knee.add(shin)

    const ankle = new T.Group()
    ankle.position.set(0, -0.36, 0)
    knee.add(ankle)

    // Space boot with small glowing sole accent
    const bootUpper = new T.Mesh(new T.BoxGeometry(0.115, 0.105, 0.24), bootMat)
    bootUpper.position.set(0, -0.05, -0.045)
    ankle.add(bootUpper)
    const bootGlow = new T.Mesh(new T.BoxGeometry(0.122, 0.022, 0.21), this.bootLightMat)
    bootGlow.position.set(0, -0.098, -0.045)
    ankle.add(bootGlow)

    return { hip, knee, ankle }
  }

  private buildArm(side: -1 | 1, padMat: T.MeshStandardMaterial): ArmRig {
    const shoulder = new T.Group()
    shoulder.position.set(side * 0.23, 0.38, 0.005)
    this.torso.add(shoulder)

    const upperArm = new T.Mesh(new T.CylinderGeometry(0.046, 0.04, 0.26, 10), this.limbMat)
    upperArm.position.y = -0.13
    shoulder.add(upperArm)

    const elbow = new T.Group()
    elbow.position.set(0, -0.26, 0)
    shoulder.add(elbow)

    const forearm = new T.Mesh(new T.CylinderGeometry(0.04, 0.035, 0.24, 10), this.limbMat)
    forearm.position.y = -0.12
    elbow.add(forearm)

    // Large flat three-lobed gecko hand with suction pads underneath (no nails)
    const hand = new T.Group()
    hand.position.set(0, -0.25, -0.01)
    elbow.add(hand)
    const palm = new T.Mesh(new T.SphereGeometry(0.044, 10, 8), this.skinMat)
    palm.scale.set(1.05, 0.55, 1.15)
    hand.add(palm)
    for (const lobe of [-1, 0, 1]) {
      const ang = lobe * 0.42
      const digit = new T.Mesh(new T.SphereGeometry(0.022, 8, 6), this.skinMat)
      digit.position.set(Math.sin(ang) * 0.045, -0.028, -Math.cos(ang) * 0.036)
      digit.scale.set(1.1, 0.55, 1.25)
      hand.add(digit)
      const pad = new T.Mesh(new T.SphereGeometry(0.016, 6, 4), padMat)
      pad.position.set(Math.sin(ang) * 0.048, -0.036, -Math.cos(ang) * 0.038)
      pad.scale.set(1.0, 0.35, 1.0)
      hand.add(pad)
    }

    return { shoulder, elbow }
  }

  /**
   * Apply player's shared palette: Color 1 (`body`) paints spacesuit & tunic, Color 2 (`accent`)
   * paints Rey's gecko skin, Color 3 (`trim`, #529) tints Rey's boots, and non-black luminous
   * energy tint (#541) paints his collar rim & boot lights.
   */
  setColors(bodyHex: string, accentHex: string, trimHex?: string): string {
    this.suitMat.color.set(bodyHex)
    this.tmpColor.set(bodyHex).multiplyScalar(0.84)
    this.limbMat.color.copy(this.tmpColor)
    this.tmpColor.set(bodyHex).lerp(new T.Color(0xf4eee2), 0.18)
    this.tunicMat.color.copy(this.tmpColor)

    this.skinMat.color.set(accentHex)
    this.tmpColor.set(accentHex).lerp(new T.Color(0xfff1d6), 0.28)
    this.bellyMat.color.copy(this.tmpColor)
    if (trimHex !== undefined) this.bootMat.color.set(trimHex)

    const energyHex = pickReyEnergyHex(accentHex, trimHex !== undefined ? [bodyHex, trimHex] : [bodyHex])
    this.haloMat.color.set(energyHex)
    this.haloMat.emissive.set(energyHex)
    this.bootLightMat.color.set(energyHex)
    this.bootLightMat.emissive.set(energyHex)
    return energyHex
  }

  /** Animate walk/run cycle, hoverboard carving stance, precipice glide, wakeboarding & tail/cape springs. */
  update(p: ReyPoseInput): void {
    const dt = Number.isFinite(p.dt) && p.dt > 0 ? Math.min(p.dt, 0.1) : 0
    const ease = (rate: number) => 1 - Math.exp(-rate * dt)

    const board = Math.max(0, Math.min(1, p.boardBlend))
    const glide = Math.max(0, Math.min(1, p.glideBlend))
    const footWeight = (1 - board) * (1 - glide)
    const steer = Math.max(-1, Math.min(1, Number.isFinite(p.steer) ? p.steer : 0))

    // Walk / run cadence scales smoothly with horizontal speed.
    const strideSpeed = Math.min(18, Math.abs(p.forwardSpeed) + Math.abs(p.lateralSpeed) * 0.6)
    const strideAmp = Math.min(1, strideSpeed / 8.5) * (p.grounded ? 1 : 0.25) * footWeight
    if (strideSpeed > 0.2 && p.grounded && board < 0.5) {
      this.walkPhase += dt * (4.2 + strideSpeed * 0.72) * (p.forwardSpeed >= -0.2 ? 1 : -1)
    } else {
      // Gently return walk phase toward neutral stance when standing still.
      this.walkPhase += (0 - Math.sin(this.walkPhase)) * ease(6)
    }

    const sL = Math.sin(this.walkPhase) * strideAmp
    const sR = Math.sin(this.walkPhase + Math.PI) * strideAmp
    const liftL = Math.max(0, Math.cos(this.walkPhase)) * strideAmp
    const liftR = Math.max(0, Math.cos(this.walkPhase + Math.PI)) * strideAmp

    // Sideways athletic snowboard/wakeboard stance when on hoverboard (pelvis turned ~55 deg, head looks forward!).
    const targetStanceYaw = board * 0.92 * (1 - glide * 0.85)
    this.stanceYaw += (targetStanceYaw - this.stanceYaw) * ease(10)

    const crouchDrop = p.crouch * 0.18 + board * 0.08
    const walkBob = Math.abs(Math.sin(this.walkPhase)) * 0.045 * strideAmp
    this.pelvis.position.y = -0.02 + walkBob - crouchDrop
    this.pelvis.rotation.set(
      glide * 1.15 + Math.min(0.24, Math.max(-0.18, p.forwardSpeed * 0.015 * footWeight)),
      this.stanceYaw,
      -p.bankRad * 0.75 * board + Math.sin(this.walkPhase) * 0.045 * strideAmp,
    )

    // Legs: walk cycle on foot -> wide crouched stance on hoverboard -> streamlined tucked legs on precipice glide.
    const boardKnee = 0.36 + p.crouch * 0.42
    const airKnee = p.grounded ? 0 : 0.48
    this.leftLeg.hip.rotation.set(
      sL * 0.68 - board * 0.18 - glide * 0.18 - p.crouch * 0.38,
      0,
      -board * 0.22 - glide * 0.14,
    )
    this.leftLeg.knee.rotation.set(
      Math.max(0.05, liftL * 0.85 + board * boardKnee + airKnee * (1 - glide) + p.crouch * 0.75),
      0, 0,
    )
    this.leftLeg.ankle.rotation.set(-board * 0.15, 0, 0)

    this.rightLeg.hip.rotation.set(
      sR * 0.68 + board * 0.18 - glide * 0.18 - p.crouch * 0.38,
      0,
      board * 0.22 + glide * 0.14,
    )
    this.rightLeg.knee.rotation.set(
      Math.max(0.05, liftR * 0.85 + board * boardKnee + airKnee * (1 - glide) + p.crouch * 0.75),
      0, 0,
    )
    this.rightLeg.ankle.rotation.set(-board * 0.15, 0, 0)

    // Arms: counter-swing while walking, balance wide on hoverboard, reach forward when wakeboarding on tow,
    // and spread wide like a squirrel suit when gliding off a precipice!
    const towArm = p.towed ? 1 : 0
    const boardBalance = board * (1 - towArm * 0.6)
    this.leftArm.shoulder.rotation.set(
      -sL * 0.58 - towArm * 1.15 - glide * 0.35 + board * steer * 0.22,
      0,
      -(0.14 + boardBalance * 0.82 + glide * 1.15),
    )
    this.leftArm.elbow.rotation.set(-0.22 - strideAmp * 0.35 - towArm * 0.35 - board * 0.28, 0, 0)

    this.rightArm.shoulder.rotation.set(
      -sR * 0.58 - towArm * 1.15 - glide * 0.35 - board * steer * 0.22,
      0,
      0.14 + boardBalance * 0.82 + glide * 1.15,
    )
    this.rightArm.elbow.rotation.set(-0.22 - strideAmp * 0.35 - towArm * 0.35 - board * 0.28, 0, 0)

    // Head stays level, counter-rotates against board stance so Rey always looks ahead into turns!
    const targetHeadYaw = -this.stanceYaw * 0.82 - steer * 0.32
    this.headYaw += (targetHeadYaw - this.headYaw) * ease(8)
    this.head.rotation.set(-glide * 0.78, this.headYaw, 0)

    // Flowing cape & tunic react dynamically to forward speed, carving, and precipice glide.
    const wantCape = Math.min(1.15, 0.12 + p.speed * 0.038 + glide * 0.65)
    this.capeVel += ((wantCape - this.capeAngle) * 32 - this.capeVel * 6.5) * dt
    this.capeAngle = Math.max(-0.2, Math.min(1.3, this.capeAngle + this.capeVel * dt))
    this.cape.rotation.set(this.capeAngle, 0, -steer * 0.16)
    for (let i = 0; i < this.tunicPanels.length; i++) {
      this.tunicPanels[i].rotation.x = this.capeAngle * (i === 0 ? 0.45 : 0.18)
    }

    // 5-segment jointed gecko tail swishes naturally while walking and streams behind during hoverboard carving.
    this.tailSwish += dt * (2.6 + Math.min(10, p.speed * 0.45))
    const swishAmp = 0.09 + strideAmp * 0.14 + board * 0.06
    for (let i = 0; i < this.tailJoints.length; i++) {
      const joint = this.tailJoints[i]
      const lag = i * 0.55
      joint.rotation.y = Math.sin(this.tailSwish - lag) * swishAmp - steer * 0.12 * board
      joint.rotation.x = (i === 0 ? -0.58 : 0.12) + Math.min(0.45, p.speed * 0.015) + glide * 0.22
    }

    // Tilt hoverboard visually into carving roll while keeping feet planted above it.
    this.boardAnchor.rotation.set(0, 0, -p.bankRad * board)
  }

  get triangles(): number {
    return triangleCount(this.object)
  }

  dispose(): { geometries: number; materials: number } {
    return disposeCraft(this.object)
  }
}
