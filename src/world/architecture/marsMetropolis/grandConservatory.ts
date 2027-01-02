/**
 * Drive-Through Grand Conservatory of the Mars Protopian Solarpunk Metropolis (#2086).
 *
 * Monumental ribbed alabaster-titanium & crystal geodesic dome (`r = 50 m`, `h = 36 m`)
 * housing the indoor Forest Valley and Jewel Changi-inspired Luminous Rain-Light Vortex:
 *  - 16 sculpted alabaster & brushed-titanium primary meridian ribs with crisp machined bevels
 *  - 4 cardinal bionic Y-arch drive-through portals (`>= 16.4 m` clear width x `>= 12.0 m` crown,
 *    `>= 10.0 m` across the entire 14 m central lane) with buried zero-lip approach ramp aprons
 *  - Secondary concentric compression rings & criss-crossing diagrid titanium lattice
 *  - Warm sintered Martian sandstone stepped plinth foundation sinking deep into uneven terrain
 *  - Single-pass translucent radiation glass dome shell (`registerAcrossWater`, `applyCurve`, shared fog)
 *  - Complete Rapier physics colliders (FIX_INTERNAL_EDGES road trimesh, slippery walls & guards,
 *    two-sided dome shell collider strictly clear of all 4 drive-through portals)
 *  - Discrete LOD0 (<220 m) / LOD1 (<520 m) / LOD2 (<1100 m) / LOD3 (>=1100 m) sharing 4 prebuilt
 *    procedural TSL materials (`solid`, `foliage`, `glass`, `vortex`) for <= 4 active draw calls!
 *
 * Standalone entry point `buildGrandConservatory(opts)` plugs into any Mars Citadel coordinator in 3 lines.
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  mix,
  normalView,
  normalWorld,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { resolvedQualityProfile } from '../../../core/quality'
import { nearestImage } from '../../../../shared/wrap'
import { applyCurve } from '../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { showroomLights } from '../../../vehicles/skins/showroomLights'
import { createSpaceBaseSolidMaterial, type UniformFloat } from '../biosphereFx'
import { GROUP_BASE_GUARD } from '../meshBuilder'
import { MAX_DRIVABLE_RAMP_TAN } from '../grammar'
import {
  appendForestValleyAndVortex,
  ColliderAccumulator,
  CONSERVATORY_METRICS,
  CONSERVATORY_PALETTE,
  createConservatoryFoliageMaterial,
  createForestVortexMaterial,
  domeProfileAt,
  FoliageBuilder,
  portalArchHeightAtOffset,
  SolidBuilder,
  VortexBuilder,
  type ConservatoryLod,
  type PaintSpec,
  type RampSlopeSpec,
  type Vec3Tuple,
} from './forestVortex'

export type { ConservatoryLod, RampSlopeSpec } from './forestVortex'
export { CONSERVATORY_METRICS, domeHeightAtRadius, domeProfileAt, portalArchHeightAtOffset } from './forestVortex'

export interface PortalClearanceSpec {
  readonly index: number
  readonly angleRad: number
  readonly clearWidth: number
  readonly crownHeight: number
  readonly laneEdgeHeightAt7m: number
  readonly approachLength: number
  readonly approachMaxSlopeTan: number
}

export interface ConservatoryLodStats {
  readonly lod: ConservatoryLod
  readonly drawCalls: number
  readonly triangles: number
  readonly byBatch: {
    readonly solid: number
    readonly foliage: number
    readonly glass: number
    readonly vortex: number
  }
}

export interface GrandConservatoryOptions {
  /** World-space origin of the conservatory plaza center (defaults to `{ x: 0, y: 0, z: 0 }`). */
  readonly origin?: { readonly x: number; readonly y: number; readonly z: number }
  /** Optional Rapier physics world; when supplied, static trimesh colliders are created and managed. */
  readonly world?: RAPIER.World
  /** Optional scene to add the conservatory root group into automatically. */
  readonly scene?: THREE.Scene
  /** Deterministic seed for indoor forest variation (defaults to 2086). */
  readonly seed?: number
  /** Local terrain height sampler in conservatory-local `(lx, lz) -> localY` coordinates for plinth/ramp grounding. */
  readonly localGroundY?: (lx: number, lz: number) => number
  /** Toroidal world wrap size in metres (0 or omitted disables wrapping). */
  readonly wrapSize?: number
  /** Optional Y-axis yaw rotation in radians (defaults to 0). */
  readonly yaw?: number
  /** Initial LOD level before the first `draw()` call (defaults to 0). */
  readonly initialLod?: ConservatoryLod
}

export interface GrandConservatoryHandle {
  readonly group: THREE.Group
  readonly colliders: readonly RAPIER.Collider[]
  readonly stats: readonly ConservatoryLodStats[]
  readonly portalSpecs: readonly PortalClearanceSpec[]
  readonly rampSpecs: readonly RampSlopeSpec[]
  readonly transparentMeshes: readonly THREE.Mesh[]
  readonly activeLod: () => ConservatoryLod
  draw(
    dt: number,
    camPos: { readonly x: number; readonly y: number; readonly z: number },
    night?: number,
    roomTimeSec?: number,
  ): void
  fixedUpdate(playerPos?: { readonly x: number; readonly y: number; readonly z: number }): void
  dispose(): void
}

/** Discrete LOD transition distances (m) matching #2086 performance budgets. */
export const CONSERVATORY_LOD_DISTANCES = [220, 520, 1100] as const
const LOD_HYSTERESIS_M = 12

/** Indexed geometry collector for the translucent geodesic radiation glass shell (1 draw call). */
class GlassBuilder {
  readonly pos: number[] = []
  readonly norm: number[] = []
  /** vec3(paneEdgeWeight, heightNorm, portalHalo) */
  readonly meta: number[] = []
  readonly idx: number[] = []

  addVertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, edgeW: number, hNorm: number, halo: number): number {
    const id = this.pos.length / 3
    this.pos.push(x, y, z)
    this.norm.push(nx, ny, nz)
    this.meta.push(edgeW, hNorm, halo)
    return id
  }

  addPaneQuad(
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    d: Vec3Tuple,
    na: Vec3Tuple,
    nb: Vec3Tuple,
    nc: Vec3Tuple,
    nd: Vec3Tuple,
    h0: number,
    h1: number,
    halo: number,
  ): void {
    // Subdivide pane softly via center vertex so edge highlight frames each geodesic bay cleanly
    const cx = (a[0] + b[0] + c[0] + d[0]) * 0.25
    const cy = (a[1] + b[1] + c[1] + d[1]) * 0.25
    const cz = (a[2] + b[2] + c[2] + d[2]) * 0.25
    let cnx = na[0] + nb[0] + nc[0] + nd[0]
    let cny = na[1] + nb[1] + nc[1] + nd[1]
    let cnz = na[2] + nb[2] + nc[2] + nd[2]
    const nLen = Math.hypot(cnx, cny, cnz) || 1
    cnx /= nLen; cny /= nLen; cnz /= nLen
    const hMid = (h0 + h1) * 0.5

    const iA = this.addVertex(a[0], a[1], a[2], na[0], na[1], na[2], 1.0, h0, halo)
    const iB = this.addVertex(b[0], b[1], b[2], nb[0], nb[1], nb[2], 1.0, h0, halo)
    const iC = this.addVertex(c[0], c[1], c[2], nc[0], nc[1], nc[2], 1.0, h1, halo)
    const iD = this.addVertex(d[0], d[1], d[2], nd[0], nd[1], nd[2], 1.0, h1, halo)
    const iM = this.addVertex(cx, cy, cz, cnx, cny, cnz, 0.0, hMid, halo)
    this.idx.push(iA, iB, iM, iB, iC, iM, iC, iD, iM, iD, iA, iM)
  }

  addSimpleQuad(
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    d: Vec3Tuple,
    na: Vec3Tuple,
    nb: Vec3Tuple,
    nc: Vec3Tuple,
    nd: Vec3Tuple,
    h0: number,
    h1: number,
  ): void {
    const iA = this.addVertex(a[0], a[1], a[2], na[0], na[1], na[2], 0.35, h0, 0)
    const iB = this.addVertex(b[0], b[1], b[2], nb[0], nb[1], nb[2], 0.35, h0, 0)
    const iC = this.addVertex(c[0], c[1], c[2], nc[0], nc[1], nc[2], 0.35, h1, 0)
    const iD = this.addVertex(d[0], d[1], d[2], nd[0], nd[1], nd[2], 0.35, h1, 0)
    this.idx.push(iA, iB, iC, iA, iC, iD)
  }

  toGeometry(): THREE.BufferGeometry | null {
    if (this.idx.length === 0) return null
    const geom = new THREE.BufferGeometry()
    const vCount = this.pos.length / 3
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.norm), 3))
    geom.setAttribute('aGlass', new THREE.BufferAttribute(new Float32Array(this.meta), 3))
    const indexArr = vCount <= 65535 ? new Uint16Array(this.idx) : new Uint32Array(this.idx)
    geom.setIndex(new THREE.BufferAttribute(indexArr, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    return geom
  }
}

/**
 * Pure procedural TSL radiation glass dome material:
 *  - Single-pass clean sky visibility from inside looking out (low face-on opacity, crisp grazing Fresnel)
 *  - Faceted-yet-coherent geodesic glazing edge sheen + golden-cyan twilight rim shimmer
 *  - Warm dusk interior lantern bounce visible through the glass from outside
 *  - Shared Mira scene atmosphere fog (`NormalBlending`, `fog: true`) + `applyCurve`
 */
export function createConservatoryGlassMaterial(
  clock: UniformFloat,
  night: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  })
  mat.name = 'mars-conservatory-glass'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  const meta = attribute('aGlass', 'vec3') // paneEdgeWeight, heightNorm, portalHalo
  const edgeWeight = pow(clamp(meta.x, 0.0, 1.0), 3.4)
  const heightNorm = clamp(meta.y, 0.0, 1.0)
  const dusk = clamp(night, 0.0, 1.0)
  const daylight = float(1.0).sub(dusk)

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.5)

  // Sun specular highlight & golden-cyan twilight rim shimmer
  const viewWorld = cameraPosition.sub(positionWorld).normalize()
  const halfVec = viewWorld.add(showroomLights.sunDir).normalize()
  const sunGlint = pow(clamp(abs(dot(normalWorld.normalize(), halfVec)), 0.0, 1.0), 64.0)
  const shimmerWave = sin(positionWorld.y.mul(0.28).sub(clock.mul(0.65))).mul(0.08).add(0.92)

  // Cool crystal cyan tint near crown, warm golden-amber interior reflection near lower terraces
  const crystalCyan = vec3(0.56, 0.88, 0.94)
  const goldenRim = vec3(0.98, 0.80, 0.48)
  const twilightTint = mix(goldenRim, crystalCyan, smoothstep(0.15, 0.85, heightNorm))

  const baseColor = mix(
    mix(vec3(0.76, 0.92, 0.95), twilightTint, clamp(fresnel.mul(0.65).add(edgeWeight.mul(0.35)), 0.0, 1.0)),
    vec3(1.0, 0.97, 0.90),
    clamp(sunGlint.mul(0.75).mul(daylight), 0.0, 1.0),
  )

  // Gentle interior golden-emerald glow at dusk/night (keeps clear sky view when looking out)
  const lowerWarmth = smoothstep(0.75, 0.08, heightNorm)
  const interiorWarmGlow = mix(vec3(0.34, 0.88, 0.78), vec3(0.96, 0.72, 0.36), lowerWarmth).mul(dusk.mul(0.46))
  const rimShimmer = twilightTint.mul(fresnel.mul(0.34).add(edgeWeight.mul(0.12))).mul(shimmerWave)
  const specFlash = vec3(1.0, 0.94, 0.78).mul(sunGlint.mul(0.55).mul(daylight))

  mat.colorNode = baseColor
  mat.roughnessNode = float(0.14)
  mat.metalnessNode = float(0.08)
  mat.emissiveNode = rimShimmer.add(interiorWarmGlow).add(specFlash)
  // Low face-on alpha (~0.10) for crystal-clear sky views from inside; crisp Fresnel & pane bevels at oblique angles
  mat.opacityNode = clamp(
    float(0.095).add(fresnel.mul(0.36)).add(edgeWeight.mul(0.11)).add(dusk.mul(0.07)).add(sunGlint.mul(0.16).mul(daylight)),
    0.09,
    0.66,
  )

  applyCurve(mat)
  return mat
}

/** Normalize angle difference to `[-pi, pi]`. */
function wrapAngle(a: number): number {
  let x = (a + Math.PI) % (Math.PI * 2)
  if (x < 0) x += Math.PI * 2
  return x - Math.PI
}

/** Shortest angular distance from `angle` to any of the 4 cardinal portal axes (`0, pi/2, pi, 3pi/2`). */
function distToCardinal(angle: number): number {
  let best = Math.PI
  for (let p = 0; p < 4; p++) {
    const d = Math.abs(wrapAngle(angle - p * Math.PI * 0.5))
    if (d < best) best = d
  }
  return best
}

/** Evaluate terrain height safely with fallback to 0. */
function sampleGround(localGroundY: ((lx: number, lz: number) => number) | undefined, x: number, z: number): number {
  if (!localGroundY) return 0
  const y = localGroundY(x, z)
  return Number.isFinite(y) ? y : 0
}

/** Build geometry for one discrete LOD (and optionally the Rapier collider meshes on LOD0). */
function buildConservatoryLodData(
  lod: ConservatoryLod,
  seed: number,
  localGroundY: ((lx: number, lz: number) => number) | undefined,
  buildColliders: boolean,
): {
  readonly solid: THREE.BufferGeometry
  readonly foliage: THREE.BufferGeometry | null
  readonly glass: THREE.BufferGeometry | null
  readonly vortex: THREE.BufferGeometry | null
  readonly collider?: ColliderAccumulator
  readonly portalSpecs: PortalClearanceSpec[]
  readonly rampSpecs: RampSlopeSpec[]
  readonly stats: ConservatoryLodStats
} {
  const M = CONSERVATORY_METRICS
  const P = CONSERVATORY_PALETTE
  const solid = new SolidBuilder()
  const foliage = new FoliageBuilder()
  const glass = new GlassBuilder()
  const vortex = new VortexBuilder()
  const collider = buildColliders ? new ColliderAccumulator() : undefined
  const portalSpecs: PortalClearanceSpec[] = []
  const rampSpecs: RampSlopeSpec[] = []

  // Compute lowest perimeter ground so the stepped sintered sandstone plinth NEVER floats on canyon slopes.
  let minGround = 0
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2
    for (const r of [M.domeRadius, M.plinthOuter]) {
      minGround = Math.min(minGround, sampleGround(localGroundY, Math.cos(a) * r, Math.sin(a) * r))
    }
  }
  const plinthBottomY = Math.min(-6.0, minGround - 3.5)

  // ---------------------------------------------------------------------------
  // 1. Monumental Primary Meridian Ribs & Bionic Y-Arch Cardinal Portals
  // ---------------------------------------------------------------------------
  const ribCount = lod <= 1 ? 16 : lod === 2 ? 12 : 8
  const meridianSegs = lod === 0 ? 18 : lod === 1 ? 10 : lod === 2 ? 7 : 5
  const beveledRibs = lod === 0

  for (let i = 0; i < ribCount; i++) {
    const ang = (i / ribCount) * Math.PI * 2
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const isCardinalPortal = lod <= 1 && i % 4 === 0

    if (!isCardinalPortal) {
      // Continuous alabaster-titanium primary meridian rib from plinth foot to skylight oculus
      const spine: Vec3Tuple[] = []
      const outs: Vec3Tuple[] = []
      const widths: number[] = []
      const depths: number[] = []
      for (let s = 0; s <= meridianSegs; s++) {
        const t = s / meridianSegs
        const prof = domeProfileAt(t)
        const r = prof.r + 0.12
        spine.push([ca * r, prof.y, sa * r])
        outs.push([ca * prof.nx, prof.ny, sa * prof.nx])
        widths.push(0.95 - 0.48 * t)
        depths.push(1.12 - 0.56 * t)
      }
      solid.addBeveledSweep(spine, outs, widths, depths, P.alabaster, P.titanium, beveledRibs)

      // Sculpted pier buttress foot anchoring each non-portal rib cleanly into the sandstone plinth
      if (lod <= 1) {
        const footR = M.domeRadius + 0.75
        solid.addTaperedCylinder(
          ca * footR, plinthBottomY, sa * footR,
          1.75, 1.15, -plinthBottomY + 1.4,
          lod === 0 ? 8 : 5,
          P.sandstoneDeep, P.sandstoneWarm,
        )
      }
    } else {
      // Cardinal portal meridian: descends from oculus to fork (t = 0.36, y ~ 19.8 m),
      // then bifurcates into a sculpted Bionic Y-Arch framing the >= 16.4 m x 12.0 m drive-through portal!
      const forkT = 0.36
      const upperSegs = lod === 0 ? 11 : 6
      const upperSpine: Vec3Tuple[] = []
      const upperOuts: Vec3Tuple[] = []
      const upperW: number[] = []
      const upperD: number[] = []
      for (let s = 0; s <= upperSegs; s++) {
        const t = forkT + (1 - forkT) * (s / upperSegs)
        const prof = domeProfileAt(t)
        const r = prof.r + 0.16
        upperSpine.push([ca * r, prof.y, sa * r])
        upperOuts.push([ca * prof.nx, prof.ny, sa * prof.nx])
        upperW.push(1.05 - 0.55 * t)
        upperD.push(1.18 - 0.60 * t)
      }
      solid.addBeveledSweep(upperSpine, upperOuts, upperW, upperD, P.alabaster, P.titanium, beveledRibs)

      // Twin Y-arch legs curving symmetrically around the wide portal opening to flanking buttress piers
      const legSegs = lod === 0 ? 10 : 6
      for (const side of [-1, 1] as const) {
        const legSpine: Vec3Tuple[] = []
        const legOuts: Vec3Tuple[] = []
        const legW: number[] = []
        const legD: number[] = []
        for (let s = 0; s <= legSegs; s++) {
          const u = s / legSegs // 0 at fork (y ~ 19.8), 1 at ground pier (y = 0)
          const t = forkT * (1 - u)
          const prof = domeProfileAt(t)
          // Smooth S-curve outward to +/- (portalHalfAngle + 0.018) so inner pier face sits strictly outside +/- 8.2 m!
          const spread = Math.sin(u * Math.PI * 0.5)
          const legAng = ang + side * (M.portalHalfAngle + 0.022) * Math.pow(spread, 0.85)
          const flareR = prof.r + 0.16 + 1.85 * Math.pow(u, 1.4)
          const lca = Math.cos(legAng), lsa = Math.sin(legAng)
          legSpine.push([lca * flareR, prof.y, lsa * flareR])
          legOuts.push([lca * prof.nx, prof.ny, lsa * prof.nx])
          legW.push(0.86 + 0.36 * u)
          legD.push(1.04 + 0.42 * u)
        }
        solid.addBeveledSweep(legSpine, legOuts, legW, legD, P.alabaster, P.titanium, beveledRibs)

        // Monumental beveled Martian sandstone + titanium portal flanking pier (strictly clear of +/- 8.2 m lane!)
        const pierAng = ang + side * (M.portalHalfAngle + 0.022)
        const pierR = M.domeRadius + 2.0
        const px = Math.cos(pierAng) * pierR
        const pz = Math.sin(pierAng) * pierR
        solid.addTaperedCylinder(px, plinthBottomY, pz, 2.15, 1.45, -plinthBottomY + 2.2, lod === 0 ? 8 : 6, P.sandstoneDeep, P.champagneMetal)

        // Solid pier collider box strictly outside the 16.4 m clear portal opening
        if (collider) {
          const sx = -sa, sz = ca
          const innerOff = M.portalClearWidth * 0.5 + 0.55 // >= 8.75 m from centerline!
          const outerOff = innerOff + 2.8
          const rIn = M.domeRadius - 1.2
          const rOut = M.domeRadius + 3.4
          const pH = 7.4
          const cPt = (rad: number, lat: number, y: number): Vec3Tuple => [
            ca * rad + sx * (side * lat), y, sa * rad + sz * (side * lat),
          ]
          // Four vertical faces of flanking portal buttress pier
          const a0 = cPt(rIn, innerOff, 0), a1 = cPt(rOut, innerOff, 0)
          const b0 = cPt(rOut, outerOff, 0), b1 = cPt(rIn, outerOff, 0)
          const a0t = cPt(rIn, innerOff, pH), a1t = cPt(rOut, innerOff, pH)
          const b0t = cPt(rOut, outerOff, pH), b1t = cPt(rIn, outerOff, pH)
          if (side > 0) {
            collider.addWallQuad(a0, a0t, a1t, a1)
            collider.addWallQuad(a1, a1t, b0t, b0)
            collider.addWallQuad(b0, b0t, b1t, b1)
            collider.addWallQuad(b1, b1t, a0t, a0)
          } else {
            collider.addWallQuad(a1, a1t, a0t, a0)
            collider.addWallQuad(b0, b0t, a1t, a1)
            collider.addWallQuad(b1, b1t, b0t, b0)
            collider.addWallQuad(a0, a0t, b1t, b1)
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Four Cardinal Monumental Drive-Through Portal Arch Hoods & Buried Approach Ramps
  // ---------------------------------------------------------------------------
  for (let p = 0; p < M.portalCount; p++) {
    const ang = p * Math.PI * 0.5
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const sx = -sa, sz = ca
    const halfW = M.portalClearWidth * 0.5

    // Sculpted arched portal canopy spanning above the 16.4 m clear opening (crown y = 12.0 m, >= 10.05 m at +/-7 m!)
    if (lod <= 2) {
      const archSegs = lod === 0 ? 16 : lod === 1 ? 10 : 6
      const hoodRInner = M.domeRadius - 2.4
      const hoodROuter = M.domeRadius + 2.6
      const archSpine: Vec3Tuple[] = []
      const archOuts: Vec3Tuple[] = []
      const archW: number[] = []
      const archD: number[] = []
      for (let k = 0; k <= archSegs; k++) {
        const u = (k / archSegs) * 2 - 1 // -1 .. +1
        const lat = u * (halfW + 0.65)
        const ay = portalArchHeightAtOffset(lat) + 0.65
        const rMid = (hoodRInner + hoodROuter) * 0.5 + (1 - u * u) * 0.9
        archSpine.push([ca * rMid + sx * lat, ay, sa * rMid + sz * lat])
        archOuts.push([ca * 0.35, 0.93, sa * 0.35])
        archW.push(2.35 - 0.55 * Math.abs(u))
        archD.push(0.55)
      }
      solid.addBeveledSweep(archSpine, archOuts, archW, archD, P.alabaster, P.champagneMetal, lod === 0)

      // Welcoming warm-amber + cyan portal soffit arrival ribbon cleanly above the clearance arch
      if (lod === 0) {
        for (let k = 0; k < archSegs; k++) {
          const u0 = (k / archSegs) * 2 - 1
          const u1 = ((k + 1) / archSegs) * 2 - 1
          const lat0 = u0 * halfW, lat1 = u1 * halfW
          const y0 = portalArchHeightAtOffset(lat0) + 0.14
          const y1 = portalArchHeightAtOffset(lat1) + 0.14
          const r0 = M.domeRadius + 0.4 + (1 - u0 * u0) * 0.8
          const r1 = M.domeRadius + 0.4 + (1 - u1 * u1) * 0.8
          const q0: Vec3Tuple = [ca * (r0 - 0.28) + sx * lat0, y0, sa * (r0 - 0.28) + sz * lat0]
          const q1: Vec3Tuple = [ca * (r0 + 0.28) + sx * lat0, y0, sa * (r0 + 0.28) + sz * lat0]
          const q2: Vec3Tuple = [ca * (r1 + 0.28) + sx * lat1, y1, sa * (r1 + 0.28) + sz * lat1]
          const q3: Vec3Tuple = [ca * (r1 - 0.28) + sx * lat1, y1, sa * (r1 - 0.28) + sz * lat1]
          solid.addQuad(q0, q1, q2, q3, P.amberGlow)
        }
      }
    }

    // Drive-through approach ramp apron from promenade edge (47.4 m, y = 0) to buried zero-lip toe (66.0 m)
    const rStart = M.promenadeOuter - 0.2
    const rEnd = M.approachOuter
    const rampSegs = lod === 0 ? 10 : lod === 1 ? 6 : 3
    const dr = (rEnd - rStart) / rampSegs
    const maxGrade = MAX_DRIVABLE_RAMP_TAN * 0.78

    // Build terrain-grounded clamped profile heights along each approach apron
    const stationY: number[] = [0]
    let maxActualTan = 0
    for (let s = 1; s <= rampSegs; s++) {
      const r = rStart + s * dr
      const frac = s / rampSegs
      // Sample terrain across left, center, right of apron and bury outer toe 0.35 m below ground for zero lip!
      const gx = ca * r, gz = sa * r
      const gCenter = sampleGround(localGroundY, gx, gz)
      const gLeft = sampleGround(localGroundY, gx - sx * (halfW * 0.8), gz - sz * (halfW * 0.8))
      const gRight = sampleGround(localGroundY, gx + sx * (halfW * 0.8), gz + sz * (halfW * 0.8))
      const rawTarget = Math.min(gCenter, gLeft, gRight) - 0.35 * frac * frac
      const target = rawTarget * frac
      const prev = stationY[s - 1]
      const delta = Math.max(-maxGrade * dr, Math.min(maxGrade * dr, target - prev))
      const nextY = prev + delta
      stationY.push(nextY)
      maxActualTan = Math.max(maxActualTan, Math.abs(delta) / dr)
    }

    if (lod <= 1) {
      for (let s = 0; s < rampSegs; s++) {
        const r0 = rStart + s * dr
        const r1 = rStart + (s + 1) * dr
        const y0 = stationY[s]
        const y1 = stationY[s + 1]
        const w0 = halfW + (s / rampSegs) * 1.2
        const w1 = halfW + ((s + 1) / rampSegs) * 1.2

        const aPt = (rad: number, lat: number, y: number): Vec3Tuple => [ca * rad + sx * lat, y, sa * rad + sz * lat]
        const p0 = aPt(r0, -w0, y0)
        const p1 = aPt(r1, -w1, y1)
        const p2 = aPt(r1, w1, y1)
        const p3 = aPt(r0, w0, y0)
        solid.addQuad(p0, p3, p2, p1, P.travertine)
        collider?.addRoadQuad(p0, p3, p2, p1)

        // Solid sandstone approach skirt walls below the apron edges so ramps never float on slopes
        for (const side of [-1, 1] as const) {
          const e0 = aPt(r0, side * w0, y0)
          const e1 = aPt(r1, side * w1, y1)
          const b0 = aPt(r0, side * (w0 + 0.65), plinthBottomY)
          const b1 = aPt(r1, side * (w1 + 0.65), plinthBottomY)
          if (side > 0) {
            solid.addQuad(e0, e1, b1, b0, P.sandstoneWarm)
          } else {
            solid.addQuad(e1, e0, b0, b1, P.sandstoneWarm)
          }

          // Sculpted low glowing runway border curb strictly outside the 16.4 m clear portal width
          const curbFade = Math.max(0, 1 - Math.max(0, (s / rampSegs) - 0.65) / 0.35)
          const ch0 = 0.42 * curbFade
          const ch1 = 0.42 * Math.max(0, 1 - Math.max(0, ((s + 1) / rampSegs) - 0.65) / 0.35)
          if (ch0 > 0.02 || ch1 > 0.02) {
            const cIn0 = aPt(r0, side * (w0 + 0.05), y0)
            const cIn1 = aPt(r1, side * (w1 + 0.05), y1)
            const cTop0 = aPt(r0, side * (w0 + 0.25), y0 + ch0)
            const cTop1 = aPt(r1, side * (w1 + 0.25), y1 + ch1)
            if (side > 0) {
              solid.addQuad(cIn0, cTop0, cTop1, cIn1, lod === 0 ? P.amberGlow : P.champagneMetal)
              collider?.addGuardQuad(cIn0, cTop0, cTop1, cIn1)
            } else {
              solid.addQuad(cIn1, cTop1, cTop0, cIn0, lod === 0 ? P.amberGlow : P.champagneMetal)
              collider?.addGuardQuad(cIn1, cTop1, cTop0, cIn0)
            }
          }
        }
      }
    }

    portalSpecs.push({
      index: p,
      angleRad: ang,
      clearWidth: M.portalClearWidth,
      crownHeight: M.portalCrownHeight,
      laneEdgeHeightAt7m: portalArchHeightAtOffset(7.0),
      approachLength: rEnd - rStart,
      approachMaxSlopeTan: maxActualTan,
    })

    rampSpecs.push({
      name: `cardinal-portal-approach-${p}`,
      width: M.portalClearWidth,
      rise: Math.abs(stationY[stationY.length - 1] - stationY[0]),
      run: rEnd - rStart,
      maxSlopeTan: maxActualTan,
    })
  }

  // ---------------------------------------------------------------------------
  // 3. Concentric Compression Rings, Secondary Diagrid Lattice & Oculus Crown
  // ---------------------------------------------------------------------------
  const ringTs = lod === 0 ? [0.06, 0.24, 0.42, 0.60, 0.78, 0.985]
    : lod === 1 ? [0.24, 0.56, 0.985]
    : [0.42, 0.985]

  const ringSegs = lod === 0 ? 48 : lod === 1 ? 24 : 16
  for (let ri = 0; ri < ringTs.length; ri++) {
    const t = ringTs[ri]
    const prof = domeProfileAt(t)
    const isOculus = ri === ringTs.length - 1
    const isLowRing = prof.y < M.portalCrownHeight + 0.5
    const r = prof.r + 0.14

    // Build contiguous arc runs (skipping lower portal openings!)
    let runSpine: Vec3Tuple[] = []
    let runOuts: Vec3Tuple[] = []
    let runW: number[] = []
    let runD: number[] = []
    const flushRun = (): void => {
      if (runSpine.length >= 2) {
        solid.addBeveledSweep(
          runSpine, runOuts, runW, runD,
          isOculus ? P.champagneMetal : P.titanium,
          P.alabasterShade,
          lod === 0 && isOculus,
        )
      }
      runSpine = []; runOuts = []; runW = []; runD = []
    }

    for (let s = 0; s <= ringSegs; s++) {
      const ang = (s / ringSegs) * Math.PI * 2
      const inPortal = isLowRing && distToCardinal(ang) < M.portalHalfAngle + 0.015
      if (inPortal) {
        flushRun()
        continue
      }
      const ca = Math.cos(ang), sa = Math.sin(ang)
      runSpine.push([ca * r, prof.y, sa * r])
      runOuts.push([ca * prof.nx, prof.ny, sa * prof.nx])
      runW.push(isOculus ? 0.68 : 0.34)
      runD.push(isOculus ? 0.78 : 0.38)
    }
    flushRun()
  }

  // Luminous turquoise-white oculus crown halo collar directly over the Rain Vortex
  if (lod <= 2) {
    const ocSegs = lod === 0 ? 32 : 16
    const ocR = M.oculusRadius
    const ocY = M.domeHeight - 0.18
    for (let s = 0; s < ocSegs; s++) {
      const a0 = (s / ocSegs) * Math.PI * 2
      const a1 = ((s + 1) / ocSegs) * Math.PI * 2
      solid.addQuad(
        [Math.cos(a0) * (ocR - 0.45), ocY, Math.sin(a0) * (ocR - 0.45)],
        [Math.cos(a0) * (ocR + 0.35), ocY + 0.42, Math.sin(a0) * (ocR + 0.35)],
        [Math.cos(a1) * (ocR + 0.35), ocY + 0.42, Math.sin(a1) * (ocR + 0.35)],
        [Math.cos(a1) * (ocR - 0.45), ocY, Math.sin(a1) * (ocR - 0.45)],
        P.cyanGlow,
      )
    }
  }

  // Criss-crossing titanium-champagne diagrid struts between compression rings (LOD0)
  if (lod === 0) {
    const diagBays = 16
    for (let ri = 1; ri < ringTs.length - 1; ri++) {
      const p0 = domeProfileAt(ringTs[ri])
      const p1 = domeProfileAt(ringTs[ri + 1])
      for (let b = 0; b < diagBays; b++) {
        const a0 = (b / diagBays) * Math.PI * 2
        const a1 = ((b + 1) / diagBays) * Math.PI * 2
        const midAng = (a0 + a1) * 0.5
        const midProf = domeProfileAt((ringTs[ri] + ringTs[ri + 1]) * 0.5)
        const v00: Vec3Tuple = [Math.cos(a0) * (p0.r + 0.08), p0.y, Math.sin(a0) * (p0.r + 0.08)]
        const v10: Vec3Tuple = [Math.cos(a1) * (p0.r + 0.08), p0.y, Math.sin(a1) * (p0.r + 0.08)]
        const v01: Vec3Tuple = [Math.cos(a0) * (p1.r + 0.08), p1.y, Math.sin(a0) * (p1.r + 0.08)]
        const v11: Vec3Tuple = [Math.cos(a1) * (p1.r + 0.08), p1.y, Math.sin(a1) * (p1.r + 0.08)]
        const vMid: Vec3Tuple = [Math.cos(midAng) * (midProf.r + 0.10), midProf.y, Math.sin(midAng) * (midProf.r + 0.10)]
        const n0: Vec3Tuple = [Math.cos(a0) * p0.nx, p0.ny, Math.sin(a0) * p0.nx]
        const n1: Vec3Tuple = [Math.cos(a1) * p1.nx, p1.ny, Math.sin(a1) * p1.nx]
        const nM: Vec3Tuple = [Math.cos(midAng) * midProf.nx, midProf.ny, Math.sin(midAng) * midProf.nx]
        // Diamond X-bracing inside each meridian bay
        solid.addBeveledSweep([v00, vMid, v11], [n0, nM, n1], [0.16, 0.16, 0.16], [0.18, 0.18, 0.18], P.champagneMetal, P.titanium, false)
        solid.addBeveledSweep([v10, vMid, v01], [n0, nM, n1], [0.16, 0.16, 0.16], [0.18, 0.18, 0.18], P.champagneMetal, P.titanium, false)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Warm Sintered Martian Sandstone Stepped Plinth Foundation (4 Quadrants, Zero Float!)
  // ---------------------------------------------------------------------------
  {
    const plinthSegs = lod === 0 ? 12 : lod === 1 ? 7 : 4
    const quadrantSpan = Math.PI * 0.5 - 2 * (M.portalHalfAngle + 0.01)
    const steps: readonly [number, number, PaintSpec][] = lod <= 1
      ? [
          [M.domeRadius - 0.6, 1.35, P.sandstoneWarm],
          [M.domeRadius + 1.8, 0.85, P.champagneMetal],
          [M.domeRadius + 2.4, 0.0, P.sandstoneWarm],
          [M.plinthOuter - 1.4, -0.85, P.sandstoneDeep],
          [M.plinthOuter, plinthBottomY, P.sandstoneDeep],
        ]
      : [
          [M.domeRadius - 0.4, 1.2, P.sandstoneWarm],
          [M.plinthOuter, plinthBottomY, P.sandstoneDeep],
        ]

    const pt = (r: number, a: number, y: number): Vec3Tuple => [Math.cos(a) * r, y, Math.sin(a) * r]

    for (let q = 0; q < 4; q++) {
      const aStart = q * Math.PI * 0.5 + M.portalHalfAngle + 0.01
      for (let i = 0; i < plinthSegs; i++) {
        const a0 = aStart + (i / plinthSegs) * quadrantSpan
        const a1 = aStart + ((i + 1) / plinthSegs) * quadrantSpan
        for (let k = 0; k < steps.length - 1; k++) {
          const [r0, y0, paint] = steps[k]
          const [r1, y1] = steps[k + 1]
          const q0 = pt(r0, a0, y0)
          const q1 = pt(r1, a0, y1)
          const q2 = pt(r1, a1, y1)
          const q3 = pt(r0, a1, y0)
          solid.addQuad(q0, q1, q2, q3, paint)
          collider?.addWallQuad(q0, q1, q2, q3)
        }
        // Subtle warm perimeter beacon strip around the stepped plinth shoulder
        if (lod === 0) {
          solid.addQuad(
            pt(M.domeRadius + 1.82, a0, 0.55),
            pt(M.domeRadius + 1.82, a0, 0.80),
            pt(M.domeRadius + 1.82, a1, 0.80),
            pt(M.domeRadius + 1.82, a1, 0.55),
            P.amberGlow,
          )
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Translucent Faceted-Yet-Coherent Radiation Glass Dome Shell (with Clean Portal Cutouts!)
  // ---------------------------------------------------------------------------
  {
    const gLon = lod === 0 ? 48 : lod === 1 ? 32 : lod === 2 ? 20 : 12
    const gLat = lod === 0 ? 14 : lod === 1 ? 9 : lod === 2 ? 6 : 4
    const glassScale = 0.994

    for (let il = 0; il < gLat; il++) {
      const t0 = il / gLat
      const t1 = (il + 1) / gLat
      const p0 = domeProfileAt(t0)
      const p1 = domeProfileAt(t1)
      const h0 = p0.y / M.domeHeight
      const h1 = p1.y / M.domeHeight

      for (let jl = 0; jl < gLon; jl++) {
        const a0 = (jl / gLon) * Math.PI * 2
        const a1 = ((jl + 1) / gLon) * Math.PI * 2
        const aMid = (a0 + a1) * 0.5

        // Strict drive-through portal cutout: zero glass or shell collider triangles encroaching on the 16.4 m x 12.6 m portal bay!
        const minCardAng = Math.min(distToCardinal(a0), distToCardinal(a1), distToCardinal(aMid))
        const inPortalSector = minCardAng < M.portalHalfAngle + 0.015
        if (inPortalSector && p0.y < M.portalCrownHeight + 0.65) continue

        const ca0 = Math.cos(a0), sa0 = Math.sin(a0)
        const ca1 = Math.cos(a1), sa1 = Math.sin(a1)
        const v0: Vec3Tuple = [ca0 * p0.r * glassScale, p0.y, sa0 * p0.r * glassScale]
        const v1: Vec3Tuple = [ca1 * p0.r * glassScale, p0.y, sa1 * p0.r * glassScale]
        const v2: Vec3Tuple = [ca1 * p1.r * glassScale, p1.y, sa1 * p1.r * glassScale]
        const v3: Vec3Tuple = [ca0 * p1.r * glassScale, p1.y, sa0 * p1.r * glassScale]
        const n0: Vec3Tuple = [ca0 * p0.nx, p0.ny, sa0 * p0.nx]
        const n1: Vec3Tuple = [ca1 * p0.nx, p0.ny, sa1 * p0.nx]
        const n2: Vec3Tuple = [ca1 * p1.nx, p1.ny, sa1 * p1.nx]
        const n3: Vec3Tuple = [ca0 * p1.nx, p1.ny, sa0 * p1.nx]

        if (lod <= 1) {
          glass.addPaneQuad(v0, v1, v2, v3, n0, n1, n2, n3, h0, h1, inPortalSector ? 1 : 0)
        } else {
          glass.addSimpleQuad(v0, v1, v2, v3, n0, n1, n2, n3, h0, h1)
        }
        collider?.addShellQuad(v0, v1, v2, v3)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 6. Indoor Forest Valley, Terraced Civic Plaza & Luminous Rain-Light Vortex
  // ---------------------------------------------------------------------------
  appendForestValleyAndVortex({
    lod,
    seed,
    solid,
    foliage,
    vortex,
    collider,
    rampSpecs,
  })

  // For LOD3 distant landmark, add a warm luminous inner core disc so the conservatory glows cleanly from 1.5 km+
  if (lod === 3) {
    const segs = 12
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2
      const a1 = ((i + 1) / segs) * Math.PI * 2
      solid.addQuad(
        [Math.cos(a0) * 14, 1.5, Math.sin(a0) * 14],
        [Math.cos(a0) * 14, 22, Math.sin(a0) * 14],
        [Math.cos(a1) * 14, 22, Math.sin(a1) * 14],
        [Math.cos(a1) * 14, 1.5, Math.sin(a1) * 14],
        P.amberGlow,
      )
    }
  }

  const solidGeom = solid.toGeometry()
  const foliageGeom = foliage.toGeometry()
  const glassGeom = glass.toGeometry()
  const vortexGeom = vortex.toGeometry()

  const triCount = (g: THREE.BufferGeometry | null): number => (g?.index ? g.index.count / 3 : 0)
  const solidTris = triCount(solidGeom)
  const foliageTris = triCount(foliageGeom)
  const glassTris = triCount(glassGeom)
  const vortexTris = triCount(vortexGeom)
  const drawCalls =
    (solidTris > 0 ? 1 : 0) +
    (foliageTris > 0 ? 1 : 0) +
    (glassTris > 0 ? 1 : 0) +
    (vortexTris > 0 ? 1 : 0)

  return {
    solid: solidGeom,
    foliage: foliageGeom,
    glass: glassGeom,
    vortex: vortexGeom,
    collider,
    portalSpecs,
    rampSpecs,
    stats: {
      lod,
      drawCalls,
      triangles: solidTris + foliageTris + glassTris + vortexTris,
      byBatch: {
        solid: solidTris,
        foliage: foliageTris,
        glass: glassTris,
        vortex: vortexTris,
      },
    },
  }
}

/** Choose discrete LOD with hysteresis so camera transitions across 220 m / 520 m / 1100 m never flicker. */
export function selectConservatoryLod(distance: number, current: ConservatoryLod): ConservatoryLod {
  const [d01, d12, d23] = CONSERVATORY_LOD_DISTANCES
  const h = LOD_HYSTERESIS_M
  let level: ConservatoryLod = current
  if (level === 0) {
    if (distance > d01 + h) level = 1
  } else if (level === 1) {
    if (distance < d01 - h) level = 0
    else if (distance > d12 + h) level = 2
  } else if (level === 2) {
    if (distance < d12 - h) level = 1
    else if (distance > d23 + h) level = 3
  } else {
    if (distance < d23 - h) level = 2
  }
  // Allow multi-step jumps on camera teleports or fast flights
  if (distance < d01 - h) return 0
  if (distance > d23 + h) return 3
  if (level === 0 && distance > d12 + h) return 2
  if (level === 3 && distance < d12 - h) return 1
  return level
}

/** Attach Rapier static trimesh colliders matching Mira's SpaceBase road/wall/guard/shell contract. */
function attachConservatoryColliders(
  world: RAPIER.World,
  acc: ColliderAccumulator,
  origin: { readonly x: number; readonly y: number; readonly z: number },
  yaw: number,
): RAPIER.Collider[] {
  const halfYaw = yaw * 0.5
  const rot = { x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }
  const colliders: RAPIER.Collider[] = []

  const place = (desc: RAPIER.ColliderDesc) =>
    desc.setTranslation(origin.x, origin.y, origin.z).setRotation(rot)

  if (acc.roadIdx.length > 0) {
    const desc = place(
      RAPIER.ColliderDesc.trimesh(
        new Float32Array(acc.roadPos),
        new Uint32Array(acc.roadIdx),
        RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
      ),
    )
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.9)
    colliders.push(world.createCollider(desc))
  }

  if (acc.wallIdx.length > 0) {
    const desc = place(
      RAPIER.ColliderDesc.trimesh(
        new Float32Array(acc.wallPos),
        new Uint32Array(acc.wallIdx),
        RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
      ),
    )
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.08)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
      .setRestitution(0)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
    colliders.push(world.createCollider(desc))
  }

  if (acc.guardIdx.length > 0) {
    const desc = place(
      RAPIER.ColliderDesc.trimesh(
        new Float32Array(acc.guardPos),
        new Uint32Array(acc.guardIdx),
      ),
    )
      .setCollisionGroups(groups(GROUP_BASE_GUARD, GROUP_ALL))
      .setFriction(0.08)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
      .setRestitution(0)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
    colliders.push(world.createCollider(desc))
  }

  if (acc.shellIdx.length > 0) {
    // Plain trimesh (no FIX_INTERNAL_EDGES) so the thin dome glass repels vehicles cleanly from EITHER inside or outside (#542).
    const desc = place(
      RAPIER.ColliderDesc.trimesh(
        new Float32Array(acc.shellPos),
        new Uint32Array(acc.shellIdx),
      ),
    )
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.28)
    colliders.push(world.createCollider(desc))
  }

  return colliders
}

/**
 * Standalone builder for the Mars Metropolis Drive-Through Grand Conservatory & Indoor Forest Light-Vortex.
 *
 * Returns `{ group, colliders, stats, portalSpecs, rampSpecs, transparentMeshes, activeLod, draw, fixedUpdate, dispose }`.
 */
export function buildGrandConservatory(opts: GrandConservatoryOptions = {}): GrandConservatoryHandle {
  const origin = opts.origin ?? { x: 0, y: 0, z: 0 }
  const seed = opts.seed ?? 2086
  const wrapSize = opts.wrapSize ?? 0
  const yaw = opts.yaw ?? 0

  // Four shared procedural TSL materials prebuilt once across all LOD0..3 (zero shader builds in view!).
  const clock: UniformFloat = uniform(0)
  const nightUniform: UniformFloat = uniform(0)
  const emissiveScale: UniformFloat = uniform(1.0)

  const solidMat = createSpaceBaseSolidMaterial(clock, emissiveScale, nightUniform)
  applyCurve(solidMat)
  const foliageMat = createConservatoryFoliageMaterial(clock, nightUniform)
  const glassMat = createConservatoryGlassMaterial(clock, nightUniform)
  const vortexMat = createForestVortexMaterial(clock, nightUniform)

  const root = new THREE.Group()
  root.name = 'mars-grand-conservatory'
  root.position.set(origin.x, origin.y, origin.z)
  root.rotation.y = yaw

  const lodGroups: THREE.Group[] = []
  const geometries: THREE.BufferGeometry[] = []
  const transparentMeshes: THREE.Mesh[] = []
  const stats: ConservatoryLodStats[] = []

  let builtColliderAcc: ColliderAccumulator | undefined
  let portalSpecs: PortalClearanceSpec[] = []
  let rampSpecs: RampSlopeSpec[] = []

  const lodLevels: readonly ConservatoryLod[] = [0, 1, 2, 3]
  for (const lod of lodLevels) {
    const data = buildConservatoryLodData(lod, seed, opts.localGroundY, lod === 0)
    stats.push(data.stats)
    if (lod === 0) {
      builtColliderAcc = data.collider
      portalSpecs = data.portalSpecs
      rampSpecs = data.rampSpecs
    }

    const lg = new THREE.Group()
    lg.name = `mars-grand-conservatory-lod${lod}`

    const solidMesh = new THREE.Mesh(data.solid, solidMat)
    solidMesh.name = `grand-conservatory-solid-lod${lod}`
    solidMesh.castShadow = lod <= 1
    solidMesh.receiveShadow = true
    lg.add(solidMesh)
    geometries.push(data.solid)

    if (data.foliage) {
      const foliageMesh = new THREE.Mesh(data.foliage, foliageMat)
      foliageMesh.name = `grand-conservatory-foliage-lod${lod}`
      foliageMesh.castShadow = lod === 0
      foliageMesh.receiveShadow = true
      lg.add(foliageMesh)
      geometries.push(data.foliage)
    }

    if (data.glass) {
      const glassMesh = new THREE.Mesh(data.glass, glassMat)
      glassMesh.name = `grand-conservatory-glass-lod${lod}`
      glassMesh.renderOrder = 1
      registerAcrossWater(glassMesh, 'above')
      transparentMeshes.push(glassMesh)
      lg.add(glassMesh)
      geometries.push(data.glass)
    }

    if (data.vortex) {
      const vortexMesh = new THREE.Mesh(data.vortex, vortexMat)
      vortexMesh.name = `grand-conservatory-vortex-lod${lod}`
      vortexMesh.renderOrder = 0
      registerAcrossWater(vortexMesh, 'above')
      transparentMeshes.push(vortexMesh)
      lg.add(vortexMesh)
      geometries.push(data.vortex)
    }

    lodGroups.push(lg)
    root.add(lg)
  }

  let currentLod: ConservatoryLod = opts.initialLod ?? 0
  const applyLodVisibility = (nextLod: ConservatoryLod): void => {
    currentLod = nextLod
    for (let i = 0; i < lodGroups.length; i++) {
      lodGroups[i].visible = i === nextLod
    }
  }
  applyLodVisibility(currentLod)

  const colliders: RAPIER.Collider[] =
    opts.world && builtColliderAcc
      ? attachConservatoryColliders(opts.world, builtColliderAcc, origin, yaw)
      : []

  if (opts.scene) {
    opts.scene.add(root)
  }

  let elapsedSec = 0
  let colAnchorX = origin.x
  let colAnchorZ = origin.z
  let disposed = false

  function draw(
    dt: number,
    camPos: { readonly x: number; readonly y: number; readonly z: number },
    night = 0,
    roomTimeSec?: number,
  ): void {
    if (disposed) return
    elapsedSec += Math.max(0, dt)
    clock.value = roomTimeSec !== undefined && Number.isFinite(roomTimeSec) ? roomTimeSec : elapsedSec
    const clampedNight = Math.max(0, Math.min(1, Number.isFinite(night) ? night : 0))
    nightUniform.value = clampedNight
    // Gentle interior lantern & oasis boost from dusk into Martian night without noon blowout
    emissiveScale.value = 0.72 + 0.68 * clampedNight

    const wx = wrapSize > 0 ? nearestImage(origin.x, camPos.x, wrapSize) : origin.x
    const wz = wrapSize > 0 ? nearestImage(origin.z, camPos.z, wrapSize) : origin.z
    root.position.set(wx, origin.y, wz)

    const dx = camPos.x - wx
    const dy = camPos.y - (origin.y + CONSERVATORY_METRICS.domeHeight * 0.4)
    const dz = camPos.z - wz
    const dist = Math.hypot(dx, dy, dz)
    const nextLod = selectConservatoryLod(dist, currentLod)
    if (nextLod !== currentLod) {
      applyLodVisibility(nextLod)
    }
  }

  function fixedUpdate(playerPos?: { readonly x: number; readonly y: number; readonly z: number }): void {
    if (disposed || wrapSize <= 0 || !playerPos || colliders.length === 0) return
    const wx = nearestImage(origin.x, playerPos.x, wrapSize)
    const wz = nearestImage(origin.z, playerPos.z, wrapSize)
    if (wx === colAnchorX && wz === colAnchorZ) return
    colAnchorX = wx
    colAnchorZ = wz
    const pos = { x: wx, y: origin.y, z: wz }
    for (const c of colliders) {
      if (c.isValid()) c.setTranslation(pos)
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (const m of transparentMeshes) {
      unregisterAcrossWater(m)
    }
    root.removeFromParent()
    for (const g of geometries) g.dispose()
    solidMat.dispose()
    foliageMat.dispose()
    glassMat.dispose()
    vortexMat.dispose()
    if (opts.world) {
      for (const c of colliders) {
        if (c.isValid()) opts.world.removeCollider(c, true)
      }
    }
  }

  return {
    group: root,
    colliders,
    stats,
    portalSpecs,
    rampSpecs,
    transparentMeshes,
    activeLod: () => currentLod,
    draw,
    fixedUpdate,
    dispose,
  }
}
