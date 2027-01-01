/**
 * Velocity-Scaled Dune-Style Personal Energy Shield & Personal Inertial Mass Stabilizer (#459).
 *
 * Canonical Non-Violent Humanoid Defense Lore & Physics Strategy:
 *   Rey's suit integrates a two-layer field architecture shared across humanoid explorers in Mira:
 *     1. Velocity-Scaled Personal Barrier (Holtzmann/Dune principle): Completely invisible and
 *        permeable during ordinary movement, handshakes, and gentle proximity (closing speed
 *        <= `rey.shieldThreshold`). As relative closing speed `v_rel` rises (speeding vehicles,
 *        plasma/laser bolts, or high-speed cliff/wall impacts), the field's active stand-off
 *        envelope expands proportionally (`reach = baseRange + (v_rel - threshold) * velGain`),
 *        smoothly intercepting, cushioning, and deflecting kinetic energy before anything can
 *        contact Rey's body.
 *     2. Personal Inertial Mass Stabilizer: Coupled directly to the shield controller and
 *        hoverboard maglev loop, an internal counter-inertial field cancels harmful local
 *        G-force spikes across Rey's torso during abrupt wall stops, vehicle deflections,
 *        massive cliff-drop maglev catches, and hard high-speed wakeboarding carves, keeping
 *        Mira's non-violent exploration universe physically coherent.
 *
 * Rendering:
 *   Completely invisible when idle (`flare <= 0.005`). On interception, illuminates a crisp
 *   localized energy contact rim/hemisphere oriented toward the contact normal (e.g. a bright
 *   glowing shield edge pressed softly against a cliff wall, or a shimmering deflection flare
 *   facing an approaching vehicle or plasma bolt). Splits at the local water surface.
 */
import * as T from 'three/webgpu'
import {
  abs, dot, float, max, mix, normalLocal, normalView, positionLocal, positionViewDirection,
  pow, sin, smoothstep, uniform, vec3,
} from 'three/tsl'
import { retire } from '../../core/retire'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { attachFollowingWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'

export interface ShieldParams {
  readonly threshold: number
  readonly baseRange: number
  readonly velGain: number
  readonly deflect: number
}

export interface ShieldResponse {
  /** True when closing velocity exceeded threshold and the threat entered the velocity-scaled reach. */
  readonly active: boolean
  /** Relative closing speed along the line of centres (m/s, positive when approaching). */
  readonly closingSpeed: number
  /** Active interception distance for this closing speed (m; 0 below threshold). */
  readonly reach: number
  /** Penetration into the active shield envelope (0..1). */
  readonly penetration: number
  /** Unit normal pointing from Rey toward the threat / wall surface. */
  readonly nx: number
  readonly ny: number
  readonly nz: number
  /** Smooth outward separation speed delta to apply (m/s). */
  readonly deflectSpeed: number
}

const MAX_SHIELD_REACH = 9.5

/**
 * Interception stand-off distance (metres) for a given relative closing speed (m/s).
 * Returns 0 at or below `threshold` so normal walking, slow proximity, and boarding stay invisible.
 */
export function shieldReachForSpeed(
  closingSpeed: number,
  baseRange: number,
  velGain: number,
  threshold: number,
): number {
  if (!Number.isFinite(closingSpeed) || !Number.isFinite(threshold) || closingSpeed <= threshold) return 0
  const safeBase = Number.isFinite(baseRange) ? Math.max(0.4, baseRange) : 0.4
  const safeGain = Number.isFinite(velGain) ? Math.max(0, velGain) : 0
  return Math.min(MAX_SHIELD_REACH, safeBase + (closingSpeed - threshold) * safeGain)
}

/**
 * Evaluate the Dune personal shield response between Rey and an approaching threat or obstacle.
 * `rx, ry, rz`: vector from Rey's centre to the threat (metres).
 * `vx, vy, vz`: threat velocity minus Rey's velocity (m/s).
 * `threatRadius`: bounding radius of the approaching object (0 for a point bolt or wall hit).
 */
export function evaluateShieldIntercept(
  rx: number, ry: number, rz: number,
  vx: number, vy: number, vz: number,
  threatRadius: number,
  p: ShieldParams,
): ShieldResponse {
  const distSq = rx * rx + ry * ry + rz * rz
  if (!(distSq > 1e-8) || !Number.isFinite(distSq)) {
    return { active: false, closingSpeed: 0, reach: 0, penetration: 0, nx: 0, ny: 0, nz: -1, deflectSpeed: 0 }
  }
  const dist = Math.sqrt(distSq)
  const invD = 1 / dist
  const nx = rx * invD, ny = ry * invD, nz = rz * invD
  // Closing speed is positive when the threat moves toward Rey (opposite to outward vector n).
  const rawClosing = -(vx * nx + vy * ny + vz * nz)
  const closingSpeed = Number.isFinite(rawClosing) ? rawClosing : 0
  const reach = shieldReachForSpeed(closingSpeed, p.baseRange, p.velGain, p.threshold)
  if (reach <= 0) {
    return { active: false, closingSpeed: Math.max(0, closingSpeed), reach: 0, penetration: 0, nx, ny, nz, deflectSpeed: 0 }
  }
  const safeRadius = Number.isFinite(threatRadius) ? Math.max(0, threatRadius) : 0
  const clearance = Math.max(0, dist - safeRadius)
  if (clearance >= reach) {
    return { active: false, closingSpeed, reach, penetration: 0, nx, ny, nz, deflectSpeed: 0 }
  }
  const penetration = Math.max(0, Math.min(1, 1 - clearance / Math.max(0.25, reach)))
  // Smooth nonlinear cushion + bounce response, scaled by deflection gain and bounded cleanly.
  const ease = penetration * (0.45 + 0.55 * penetration)
  const deflect = Number.isFinite(p.deflect) ? Math.max(0.2, p.deflect) : 0.2
  const deflectSpeed = Math.min(48, closingSpeed * (0.55 + 0.65 * ease) * deflect)
  return { active: true, closingSpeed, reach, penetration, nx, ny, nz, deflectSpeed }
}

/**
 * Reflect an incoming projectile velocity vector off Rey's personal shield sphere, adding a
 * gentle outward deflection angle so deflected bolts skip safely past him.
 */
export function deflectProjectileVelocity(
  vx: number, vy: number, vz: number,
  nx: number, ny: number, nz: number,
): [number, number, number] {
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)
    || !Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
    return [Number.isFinite(vx) ? vx : 0, Number.isFinite(vy) ? vy : 0, Number.isFinite(vz) ? vz : 0]
  }
  const vn = vx * nx + vy * ny + vz * nz
  if (vn >= 0) return [vx, vy, vz]
  // Reflect velocity cleanly off the shield tangent plane with slight upward lift.
  const rx = vx - 2 * vn * nx
  const ry = vy - 2 * vn * ny + Math.abs(vn) * 0.12
  const rz = vz - 2 * vn * nz
  return [rx, ry, rz]
}

export interface PersonalShieldMaterialBundle {
  readonly material: T.MeshBasicNodeMaterial
  readonly flare: { value: number }
  readonly time: { value: number }
  readonly hitDir: { value: T.Vector3 }
  readonly tint: { value: T.Color }
  readonly wallMode: { value: number }
}

/**
 * Build the procedural TSL material for Rey's localized Dune energy contact hemisphere/rim.
 * Exported directly so WGSL + GLSL `shaderScopeErrors` unit tests can compile-check it on CPU.
 */
export function createPersonalShieldMaterial(initialTint: T.ColorRepresentation = '#49e6ff'): PersonalShieldMaterialBundle {
  const flare = uniform(0)
  const time = uniform(0)
  const hitDir = uniform(new T.Vector3(0, 0, -1))
  const tint = uniform(new T.Color(initialTint))
  const wallMode = uniform(0)

  // Local normal alignment toward the localized contact normal (bright contact rim/edge facing wall/bolt).
  const nLoc = normalLocal.normalize()
  const align = max(float(0), dot(nLoc, hitDir.normalize()))
  // Localized contact patch + bright concentrated edge ring right where shield meets cliff/threat.
  const patch = smoothstep(float(0.18), float(0.92), align)
  const contactEdge = smoothstep(float(0.32), float(0.76), align).mul(
    float(1).sub(smoothstep(float(0.76), float(0.98), align)).mul(0.65).add(0.35),
  )

  // Fresnel rim against view vector so the outer edge glows crisply from every camera angle.
  const nView = normalView.normalize()
  const vDir = positionViewDirection.normalize()
  const fresnel = pow(float(1).sub(abs(dot(nView, vDir))).clamp(0, 1), float(2.2))

  // Animated concentric ripple rings expanding outward from the contact pole + subtle field lattice.
  const ripplePhase = align.mul(22.0).sub(time.mul(14.0))
  const ripple = sin(ripplePhase).mul(0.5).add(0.5)
  const lattice = sin(positionLocal.x.mul(18.0).add(positionLocal.z.mul(18.0))).mul(
    sin(positionLocal.y.mul(18.0).sub(time.mul(4.0))),
  ).mul(0.5).add(0.5)

  // Wall contact emphasizes a razor-crisp glowing edge against rock; projectile/vehicle deflection adds broad shimmer.
  const pattern = mix(
    patch.mul(0.45 + 0.55).mul(ripple.mul(0.45).add(0.55)).add(fresnel.mul(patch).mul(0.8)),
    contactEdge.mul(1.35).add(fresnel.mul(patch).mul(0.55)),
    wallMode,
  ).add(lattice.mul(patch).mul(0.18))

  const alpha = pattern.mul(flare).clamp(0, 0.92)
  const hotCore = mix(tint, vec3(1.0, 0.98, 1.0), contactEdge.mul(0.55).add(fresnel.mul(0.35)).clamp(0, 0.85))
  const colorNode = hotCore.mul(float(1.8).add(flare.mul(1.6)))

  const material = new T.MeshBasicNodeMaterial()
  material.name = 'rey-personal-shield'
  material.userData.cloudedTransparency = true
  material.colorNode = colorNode
  material.opacityNode = alpha
  material.transparent = true
  material.depthWrite = false
  material.fog = false
  material.blending = T.AdditiveBlending
  material.side = T.DoubleSide
  material.forceSinglePass = true
  fadeGlowWithWater(material, 'additive')

  return { material, flare, time, hitDir, tint, wallMode }
}

/**
 * Visual shell for Rey's personal energy shield. Invisible when idle (`visible = false`),
 * scales slightly with impact intensity, and illuminates a localized glowing contact rim
 * oriented toward the wall, vehicle, or plasma bolt normal.
 */
export class PersonalShieldVisual {
  readonly mesh: T.Mesh
  readonly bundle: PersonalShieldMaterialBundle
  private flareLevel = 0
  private wallMix = 0
  private readonly dirLocal = new T.Vector3(0, 0, -1)
  private readonly invQuat = new T.Quaternion()
  private readonly tmpDir = new T.Vector3()
  private elapsed = 0
  private readonly detachWaterHalf: () => void

  constructor(initialTint: T.ColorRepresentation = '#49e6ff', private readonly suppressed?: () => boolean) {
    const geom = new T.SphereGeometry(1.12, 24, 18)
    this.bundle = createPersonalShieldMaterial(initialTint)
    this.mesh = new T.Mesh(geom, this.bundle.material)
    this.mesh.name = 'rey-personal-shield'
    this.mesh.position.set(0, 0.12, 0)
    this.mesh.scale.set(0.82, 1.15, 0.82)
    this.mesh.visible = false
    this.mesh.renderOrder = 4
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    weighWaterHalf(this.bundle.material)
    // Radius including the shield's maximum animated expansion.
    this.detachWaterHalf = attachFollowingWaterHalf(this.mesh, 1.12 * 1.15 * 1.75)
  }

  /** Trigger or sustain a directional shield contact flare in world space. */
  pulse(worldNormalX: number, worldNormalY: number, worldNormalZ: number, strength: number, bodyQuat: T.Quaternion, isWall = false): void {
    if (this.suppressed?.()) return
    const s = Math.max(0, Math.min(1, Number.isFinite(strength) ? strength : 0))
    if (s <= 0.01) return
    if (!Number.isFinite(worldNormalX) || !Number.isFinite(worldNormalY) || !Number.isFinite(worldNormalZ)) return
    if (!Number.isFinite(bodyQuat.x) || !Number.isFinite(bodyQuat.y) || !Number.isFinite(bodyQuat.z) || !Number.isFinite(bodyQuat.w) || bodyQuat.lengthSq() < 1e-8) return
    this.tmpDir.set(worldNormalX, worldNormalY, worldNormalZ)
    if (this.tmpDir.lengthSq() < 1e-6) return
    this.tmpDir.normalize()
    this.invQuat.copy(bodyQuat).normalize().invert()
    this.tmpDir.applyQuaternion(this.invQuat).normalize()
    this.dirLocal.lerp(this.tmpDir, s >= this.flareLevel ? 0.65 : 0.25)
    if (this.dirLocal.lengthSq() < 1e-6) this.dirLocal.copy(this.tmpDir)
    else this.dirLocal.normalize()
    this.flareLevel = Math.max(this.flareLevel, s)
    this.wallMix = isWall ? Math.min(1, this.wallMix + 0.55) : Math.max(0, this.wallMix - 0.35)
  }

  setTint(color: T.ColorRepresentation): void {
    this.bundle.tint.value.set(color)
  }

  get intensity(): number {
    return this.flareLevel
  }

  update(dt: number, reachScale = 1): void {
    // Discard the tail of a previous impact as soon as the greeting starts.
    if (this.suppressed?.()) this.flareLevel = this.wallMix = 0
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.elapsed += step
    this.flareLevel = Math.max(0, this.flareLevel - step * 3.1)
    this.wallMix = Math.max(0, this.wallMix - step * 2.2)

    this.bundle.time.value = this.elapsed
    this.bundle.flare.value = this.flareLevel
    this.bundle.wallMode.value = this.wallMix
    this.bundle.hitDir.value.copy(this.dirLocal)

    const safeReach = Number.isFinite(reachScale) ? reachScale : 1
    const expand = 1 + Math.max(0, Math.min(0.65, (safeReach - 1) * 0.22)) + this.flareLevel * 0.1
    this.mesh.scale.set(0.84 * expand, 1.14 * expand, 0.84 * expand)
    this.mesh.visible = this.flareLevel > 0.008
  }

  dispose(): void {
    this.detachWaterHalf()
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.bundle.material.dispose()
    retire(this.mesh)
  }
}
