/**
 * Authentic procedural Tesla Cybertruck suspension & drivetrain geometry templates (issue #2097).
 *
 * Every template is 100% procedural (zero bitmaps, zero GLBs), built along +Y from y = 0 to y = 1
 * (unit span, X/Z scaled per instance) with per-vertex `surfaceId` material slots so a single
 * DynamicMeshBatch draw carries cast aluminum, machined forged aluminum, matte black rubber
 * elastomer bellows, dark chromoly steel, polished hard-chrome damper rods, and Behemoth accent
 * springs in one shared-plain-palette draw call.
 *
 * Normals follow `docs/ART-STYLE.md`: crisp machined bevels on forged/cast arms and subframe
 * beams, smooth radial normals on cylindrical air-springs, CV bellows, EDM stators, and racks.
 * Triangle density is budgeted tightly (~3.5k tris for 4x4, ~5.1k tris for Leviathan 6x6).
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/** Surface palette slot indices matching `CyberLinkages` packed `mergedMaterial`. */
export const LINK_SURFACE = {
  castAlum: 0,
  forgedAlum: 1,
  elastomer: 2,
  steelDark: 3,
  damperChrome: 4,
  accent: 5,
} as const
export type LinkSurfaceId = typeof LINK_SURFACE[keyof typeof LINK_SURFACE]

/** Normalize a BufferGeometry to non-indexed (position, normal, surfaceId) with no uv. */
function tagSurface(source: T.BufferGeometry, surfaceId: LinkSurfaceId, flat = false): T.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone()
  if (g !== source) source.dispose()
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') g.deleteAttribute(name)
  }
  if (flat || !g.attributes.normal) g.computeVertexNormals()
  const count = g.attributes.position.count
  g.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(count).fill(surfaceId), 1))
  g.clearGroups()
  return g
}

function mergeParts(parts: T.BufferGeometry[]): T.BufferGeometry {
  const merged = mergeGeometries(parts, false)
  for (const p of parts) p.dispose()
  if (!merged) throw new Error('Failed to merge Cyber linkage template geometry')
  return merged
}

/**
 * Multi-material smooth LatheGeometry along +Y from segmented `[r, y]` profiles.
 * Adjacent vertices within a segment share smooth radial normals; material boundaries get crisp
 * machined seams. End radii of 0 close cleanly with one triangle per radial sector.
 */
function multiLathe(
  segments: readonly { surface: LinkSurfaceId; profile: readonly (readonly [r: number, y: number])[] }[],
  sides = 6,
): T.BufferGeometry {
  const parts: T.BufferGeometry[] = []
  for (const seg of segments) {
    const pts = seg.profile.map(([r, y]) => new T.Vector2(Math.max(0, r), y))
    const raw = new T.LatheGeometry(pts, sides)
    const idx = raw.index!.array
    const keep: number[] = []
    const stride = seg.profile.length
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2]
      const ra = seg.profile[a % stride][0]
      const rb = seg.profile[b % stride][0]
      const rc = seg.profile[c % stride][0]
      if ((ra > 0 ? 1 : 0) + (rb > 0 ? 1 : 0) + (rc > 0 ? 1 : 0) >= 2) keep.push(a, b, c)
    }
    raw.setIndex(keep)
    raw.computeVertexNormals()
    parts.push(tagSurface(raw, seg.surface, false))
  }
  return mergeParts(parts)
}

/**
 * Loft a closed sequence of polygonal cross-sections along +Y with outward flat machined bevel
 * normals. Each ring is `[x, z][]` in CW order from +Y, supporting concave pocketed sections via
 * `THREE.ShapeUtils.triangulateShape`.
 */
function loftBeam(
  rings: readonly { y: number; pts: readonly (readonly [x: number, z: number])[] }[],
  surface: LinkSurfaceId,
): T.BufferGeometry {
  const pos: number[] = []
  const pushTri = (a: readonly [number, number, number], b: readonly [number, number, number], c: readonly [number, number, number]) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
  }
  const n = rings[0].pts.length
  for (let r = 0; r + 1 < rings.length; r++) {
    const A = rings[r], B = rings[r + 1]
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const a0: [number, number, number] = [A.pts[i][0], A.y, A.pts[i][1]]
      const a1: [number, number, number] = [A.pts[j][0], A.y, A.pts[j][1]]
      const b0: [number, number, number] = [B.pts[i][0], B.y, B.pts[i][1]]
      const b1: [number, number, number] = [B.pts[j][0], B.y, B.pts[j][1]]
      pushTri(a0, b0, b1)
      pushTri(a0, b1, a1)
    }
  }
  const capTris = (ring: { y: number; pts: readonly (readonly [x: number, z: number])[] }, flipTop: boolean) => {
    const contour = ring.pts.map(([x, z]) => new T.Vector2(x, z))
    const faces = T.ShapeUtils.triangulateShape(contour, [])
    for (const [i0, i1, i2] of faces) {
      const p0: [number, number, number] = [ring.pts[i0][0], ring.y, ring.pts[i0][1]]
      const p1: [number, number, number] = [ring.pts[i1][0], ring.y, ring.pts[i1][1]]
      const p2: [number, number, number] = [ring.pts[i2][0], ring.y, ring.pts[i2][1]]
      const ax = p1[0] - p0[0], az = p1[2] - p0[2]
      const bx = p2[0] - p0[0], bz = p2[2] - p0[2]
      const ny = az * bx - ax * bz
      if ((ny > 0) === flipTop) pushTri(p0, p1, p2)
      else pushTri(p0, p2, p1)
    }
  }
  capTris(rings[0], false)
  capTris(rings[rings.length - 1], true)
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  return tagSurface(g, surface, true)
}

/** 6-sided chamfered beam cross-section (`[x, z][]` CW from +Y). */
function hexRing(hx: number, hz: number): [number, number][] {
  const cx = hx * 0.72
  return [
    [-cx, -hz], [cx, -hz], [hx, 0],
    [cx, hz], [-cx, hz], [-hx, 0],
  ]
}

/**
 * 8-point channel-pocketed forged cross-section (CW from +Y): heavy beveled fore & aft forged
 * rails (±X) framing a recessed underside weight-saving pocket (-Z) so the forged web reads
 * unmistakably from directly underneath while staying ultra-lean.
 */
function pocketRing(hx: number, hz: number, railFrac = 0.34, pocketZ = 0.20): [number, number][] {
  const ix = hx * (1 - railFrac)
  const pz = -hz * pocketZ
  return [
    [-hx, -hz], [-ix, -hz], [-ix, pz], [ix, pz],
    [ix, -hz], [hx, -hz], [hx, hz], [-hx, hz],
  ]
}

function boxPart(
  sx: number, sy: number, sz: number,
  px: number, py: number, pz: number,
  surface: LinkSurfaceId,
): T.BufferGeometry {
  const g = new T.BoxGeometry(sx, sy, sz)
  g.translate(px, py, pz)
  return tagSurface(g, surface, true)
}

function cylPart(
  rTop: number, rBot: number, h: number, sides: number,
  px: number, py: number, pz: number,
  rotX: number, rotZ: number,
  surface: LinkSurfaceId,
): T.BufferGeometry {
  const g = new T.CylinderGeometry(rTop, rBot, h, sides)
  if (rotX) g.rotateX(rotX)
  if (rotZ) g.rotateZ(rotZ)
  g.translate(px, py, pz)
  return tagSurface(g, surface, false)
}

/**
 * Tapered forged aluminum double-wishbone lower control arm (pocketed channel profile):
 * wide inboard bushing eye with dark elastomer core tapering cleanly to a forged ball-joint
 * head outboard (~72 tris).
 */
export function buildForgedControlArm(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  const beam = loftBeam([
    { y: 0.00, pts: pocketRing(0.62, 0.56, 0.45, 0.92) },
    { y: 0.16, pts: pocketRing(0.56, 0.52, 0.32, 0.18) },
    { y: 0.84, pts: pocketRing(0.42, 0.44, 0.32, 0.18) },
    { y: 1.00, pts: pocketRing(0.46, 0.48, 0.45, 0.92) },
  ], mainSurface)
  const bushing = cylPart(0.32, 0.32, 1.24, 6, 0, 0.05, 0, Math.PI / 2, 0, LINK_SURFACE.elastomer)
  return mergeParts([beam, bushing])
}

/**
 * Lean tapered forged aluminum upper wishbone / camber link (~32 tris).
 */
export function buildUpperControlArm(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: hexRing(0.60, 0.54) },
    { y: 0.25, pts: hexRing(0.48, 0.44) },
    { y: 1.00, pts: hexRing(0.40, 0.42) },
  ], mainSurface)
}

/**
 * Heavy cast-aluminum rear lower H-arm rail (fore & aft legs of the signature Cybertruck H-arm):
 * broad twin-bushing inboard ear, deep pocketed cast-aluminum flange, and flared knuckle yoke (~72 tris).
 */
export function buildRearHArmLeg(): T.BufferGeometry {
  const beam = loftBeam([
    { y: 0.00, pts: pocketRing(0.66, 0.60, 0.45, 0.92) },
    { y: 0.18, pts: pocketRing(0.58, 0.54, 0.32, 0.20) },
    { y: 0.84, pts: pocketRing(0.52, 0.52, 0.32, 0.20) },
    { y: 1.00, pts: pocketRing(0.56, 0.54, 0.45, 0.92) },
  ], LINK_SURFACE.castAlum)
  const bushing = cylPart(0.36, 0.36, 1.32, 6, 0, 0.06, 0, Math.PI / 2, 0, LINK_SURFACE.elastomer)
  return mergeParts([beam, bushing])
}

/**
 * Signature sculpted Cast-Aluminum Rear H-Arm Central Body & Strut Cradle (~96 tris):
 * spans along +Y from `shockBarFore` (y = 0) to `shockBarAft` (y = 1), symmetric in X
 * (so both left and right sides keep positive right-handed frames with +Z up).
 * Forms the unmistakable broad hollow-cast Cybertruck H-arm silhouette with beveled cross-
 * trusses, central air-strut fork cradle, and recessed underside lightening pockets.
 */
export function buildRearHArmWeb(): T.BufferGeometry {
  const cast = LINK_SURFACE.castAlum
  const forged = LINK_SURFACE.forgedAlum
  const dark = LINK_SURFACE.steelDark
  // Main structural H-web plate (recessed floor between the thick perimeter ribs).
  const webPlate = boxPart(1.64, 1.06, 0.34, 0.0, 0.50, 0.0, cast)
  // Heavy inboard & outboard cast-aluminum cross-bridge trusses linking fore and aft H-arm legs.
  const bridgeA = boxPart(0.38, 1.08, 0.60, -0.70, 0.50, 0.0, cast)
  const bridgeB = boxPart(0.38, 1.08, 0.60, 0.70, 0.50, 0.0, cast)
  // Central longitudinal stiffening rib directly under the air-strut saddle.
  const centerRib = boxPart(1.52, 0.24, 0.60, 0.0, 0.50, -0.02, cast)
  // Fore & aft flared gusset flanges blending into the H-arm side rails.
  const foreFlange = boxPart(1.66, 0.18, 0.58, 0.0, 0.04, 0.0, cast)
  const aftFlange = boxPart(1.66, 0.18, 0.58, 0.0, 0.96, 0.0, cast)
  // Central machined twin-ear air-strut clevis saddle & cross-bolt on the +Z (top) face.
  const clevisFore = boxPart(0.56, 0.11, 0.44, 0.0, 0.36, 0.28, forged)
  const clevisAft = boxPart(0.56, 0.11, 0.44, 0.0, 0.64, 0.28, forged)
  const clevisPin = cylPart(0.11, 0.11, 0.46, 6, 0.0, 0.50, 0.34, 0, 0, dark)
  // Dark shadowed underside pocket recesses framing the central H-rib.
  const pFore = boxPart(0.96, 0.24, 0.06, 0.0, 0.26, -0.19, dark)
  const pAft = boxPart(0.96, 0.24, 0.06, 0.0, 0.74, -0.19, dark)
  return mergeParts([webPlate, bridgeA, bridgeB, centerRib, foreFlange, aftFlange, clevisFore, clevisAft, clevisPin, pFore, pAft])
}

/** Front forged aluminum lower wishbone air-strut bridge with twin-ear bolted clevis saddle (~68 tris). */
export function buildFrontStrutBridge(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  const beam = loftBeam([
    { y: -0.02, pts: hexRing(0.52, 0.48) },
    { y: 0.50, pts: hexRing(0.64, 0.58) },
    { y: 1.02, pts: hexRing(0.52, 0.48) },
  ], mainSurface)
  const earA = boxPart(0.96, 0.14, 0.72, 0, 0.34, 0.44, mainSurface)
  const earB = boxPart(0.96, 0.14, 0.72, 0, 0.66, 0.44, mainSurface)
  const bolt = cylPart(0.20, 0.20, 0.52, 6, 0, 0.50, 0.54, 0, 0, LINK_SURFACE.steelDark)
  return mergeParts([beam, earA, earB, bolt])
}

/**
 * Heavy machined cast-aluminum steering knuckle / upright (y = 0 lower ball joint -> y = 1 upper ball joint):
 * flared wheel-bearing carrier with machined bearing flange (~68 tris).
 */
export function buildCastKnuckleUpright(): T.BufferGeometry {
  const body = loftBeam([
    { y: -0.02, pts: hexRing(0.46, 0.44) },
    { y: 0.46, pts: hexRing(0.68, 0.64) },
    { y: 1.02, pts: hexRing(0.44, 0.42) },
  ], LINK_SURFACE.castAlum)
  const bearingBoss = cylPart(0.56, 0.56, 0.96, 6, 0, 0.46, 0, 0, Math.PI / 2, LINK_SURFACE.forgedAlum)
  const cap = boxPart(1.06, 0.22, 0.22, 0, 0.46, 0, LINK_SURFACE.steelDark)
  return mergeParts([body, bearingBoss, cap])
}

/** Sculpted cast-aluminum steered knuckle arm (~20 tris). */
export function buildSteerKnuckleArm(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: hexRing(0.56, 0.50) },
    { y: 1.00, pts: hexRing(0.40, 0.38) },
  ], LINK_SURFACE.castAlum)
}

/**
 * Sculpted cast-aluminum Gigacasting subframe beam / crossmember / drop-pillar (~32 tris).
 */
export function buildGigacastingBeam(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: hexRing(0.58, 0.56) },
    { y: 0.50, pts: hexRing(0.46, 0.48) },
    { y: 1.00, pts: hexRing(0.58, 0.56) },
  ], LINK_SURFACE.castAlum)
}

/**
 * Thick CV half-shaft with dual multi-ribbed black elastomer bellows boots at both inboard EDM
 * and outboard knuckle ends, bright stainless boot clamps, and machined inboard drive flange (~132 tris).
 */
export function buildCvHalfShaft(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [1.44, 0], [1.44, 0.055], [1.14, 0.065]],
    },
    // Inboard 2-rib accordion elastomer CV bellows boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [1.14, 0.065], [1.42, 0.105], [0.90, 0.145],
        [1.26, 0.185], [0.74, 0.235],
      ],
    },
    // Heavy dark chromoly axle shaft.
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0.74, 0.235], [0.70, 0.265], [0.70, 0.735], [0.74, 0.765]],
    },
    // Outboard 2-rib accordion elastomer CV bellows boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0.74, 0.765], [1.26, 0.815], [0.90, 0.855],
        [1.40, 0.895], [1.14, 0.945],
      ],
    },
    // Outboard CV tulip stub housing.
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[1.14, 0.945], [1.34, 0.960], [1.34, 1.0], [0, 1.0]],
    },
  ], 6)
}

/**
 * Horizontal wheel-bearing hub spindle & inboard brake rotor / dust-shield silhouette (~76 tris).
 */
export function buildHubSpindle(withRotorDisc: boolean): T.BufferGeometry {
  const shaft = multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [1.12, 0], [1.12, 0.24], [0.86, 0.28], [0.86, 1.0], [0, 1.0]],
    },
  ], 6)
  if (!withRotorDisc) return shaft
  const shield = cylPart(3.6, 3.6, 0.08, 8, 0, 0.56, 0, 0, 0, LINK_SURFACE.steelDark)
  const rotor = cylPart(3.3, 3.3, 0.11, 8, 0, 0.70, 0, 0, 0, LINK_SURFACE.damperChrome)
  return mergeParts([shaft, shield, rotor])
}

/**
 * Forged aluminum steering tie-rod / rear toe-link with dark ball-joint rod-end (~60 tris).
 */
export function buildForgedTieRod(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0, 0], [1.28, 0], [1.28, 0.10], [0.88, 0.13]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.88, 0.13], [0.90, 0.84]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0.90, 0.84], [1.40, 0.90], [1.40, 1.0], [0, 1.0]],
    },
  ], 6)
}

/**
 * Authentic Tesla Cybertruck Electric Drive Module (EDM):
 * ribbed cast-aluminum stator barrel with 4 crisp circumferential cooling fins, dark anodized
 * inverter penthouse module on top, and machined aluminum output drive-shaft flanges (~148 tris).
 */
export function buildElectricDriveModule(): T.BufferGeometry {
  const barrel = multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [0.76, 0], [0.76, 0.07], [0.98, 0.09]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [
        [0.98, 0.09], [1.08, 0.14],
        [1.24, 0.21], [1.00, 0.27],
        [1.24, 0.35], [1.00, 0.42],
        [1.26, 0.50], [1.00, 0.58],
        [1.24, 0.66], [1.00, 0.74],
        [1.14, 0.84], [0.98, 0.91],
      ],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.98, 0.91], [0.76, 0.93], [0.76, 1.0], [0, 1.0]],
    },
  ], 6)
  const inverter = boxPart(1.18, 0.46, 0.92, 0.0, 0.48, 0.68, LINK_SURFACE.steelDark)
  const inverterTrim = boxPart(1.24, 0.50, 0.14, 0.0, 0.48, 0.24, LINK_SURFACE.forgedAlum)
  const gearbox = boxPart(1.06, 0.24, 1.02, 0.42, 0.76, 0.08, LINK_SURFACE.castAlum)
  return mergeParts([barrel, inverter, inverterTrim, gearbox])
}

/** Cast-aluminum EDM upper structural mount column bolted cleanly into the chassis belly (~20 tris). */
export function buildEdmHanger(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: hexRing(0.92, 0.76) },
    { y: 1.00, pts: hexRing(0.98, 0.80) },
  ], LINK_SURFACE.castAlum)
}

/**
 * Front Electromechanical Steer-by-Wire Rack:
 * sculpted cast-aluminum rack housing, offset dual-motor electric drive barrel, and multi-ribbed
 * black elastomer bellows dust boots at both left & right ends (~148 tris).
 */
export function buildFrontSteerByWireRack(): T.BufferGeometry {
  const tube = multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0, 0], [0.82, 0], [1.38, 0.06], [0.92, 0.11],
        [1.40, 0.16], [1.14, 0.22],
      ],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [
        [1.14, 0.22], [1.56, 0.26], [1.22, 0.30],
        [1.22, 0.70], [1.56, 0.74], [1.14, 0.78],
      ],
    },
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [1.14, 0.78], [1.40, 0.84], [0.92, 0.89],
        [1.38, 0.94], [0.82, 1.0], [0, 1.0],
      ],
    },
  ], 6)
  const motor = cylPart(1.52, 1.52, 0.30, 6, 1.72, 0.44, 0.25, 0, 0, LINK_SURFACE.forgedAlum)
  const bridge = boxPart(1.75, 0.14, 1.32, 0.95, 0.44, 0.12, LINK_SURFACE.castAlum)
  return mergeParts([tube, motor, bridge])
}

/**
 * Rear Electromechanical Rear-Wheel-Steering (RWS) Actuator:
 * distinct central brushed-aluminum actuator drum with twin bolted cradle ears, dark 48V zonal
 * controller box, and ribbed black elastomer output rod dust boots (~156 tris).
 */
export function buildRearSteerActuator(): T.BufferGeometry {
  const actuator = multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0, 0], [0.78, 0], [1.34, 0.07], [0.90, 0.13],
        [1.34, 0.19], [1.14, 0.22],
      ],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.14, 0.22], [1.50, 0.26], [1.50, 0.34]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[1.50, 0.34], [2.02, 0.37], [2.02, 0.63], [1.50, 0.66]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.50, 0.66], [1.50, 0.74], [1.14, 0.78]],
    },
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [1.14, 0.78], [1.34, 0.81], [0.90, 0.87],
        [1.34, 0.93], [0.78, 1.0], [0, 1.0],
      ],
    },
  ], 6)
  const leftEar = boxPart(2.8, 0.08, 1.6, 0, 0.30, 0.4, LINK_SURFACE.castAlum)
  const rightEar = boxPart(2.8, 0.08, 1.6, 0, 0.70, 0.4, LINK_SURFACE.castAlum)
  const ecu = boxPart(1.5, 0.22, 1.35, -1.25, 0.50, 0.35, LINK_SURFACE.steelDark)
  return mergeParts([actuator, leftEar, rightEar, ecu])
}

/**
 * Authentic Cybertruck Adaptive Air-Spring Strut core damper (Standard, Tracks, Leviathan):
 * machined cast-aluminum lower U-clevis fork, black-anodized monotube damper body, polished
 * hard-chrome sliding damper shaft, and machined aluminum shock-tower top-hat mount (~88 tris).
 */
export function buildAdaptiveAirStrutDamper(): T.BufferGeometry {
  const core = multiLathe([
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[0, 0], [0.96, 0], [1.22, 0.14]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[1.22, 0.14], [1.14, 0.35]],
    },
    {
      surface: LINK_SURFACE.damperChrome,
      profile: [[1.14, 0.35], [0.58, 0.38], [0.58, 0.88]],
    },
    // Elastomer upper isolator bushing collar + heavy cast-aluminum top-hat flange mating into shock tower.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0.58, 0.88], [1.28, 0.90], [1.28, 0.93]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.28, 0.93], [1.96, 0.94], [1.96, 1.0], [0, 1.0]],
    },
  ], 8)
  // Twin-ear lower clevis yoke + transverse forged bolt locking into the lower control-arm / H-arm saddle.
  const fork = boxPart(2.05, 0.13, 1.38, 0, 0.05, 0, LINK_SURFACE.castAlum)
  const bolt = cylPart(0.36, 0.36, 2.45, 6, 0, 0.05, 0, 0, Math.PI / 2, LINK_SURFACE.steelDark)
  return mergeParts([core, fork, bolt])
}

/**
 * Authentic Cybertruck Adaptive Air-Spring Bellows Canister (Standard, Tracks, Leviathan):
 * stout matte-black vulcanized rubber cylindrical air-spring rolling-lobe bellows module capped
 * by machined anodized aluminum crimp collars & upper canister cap (~96 tris).
 */
export function buildAdaptiveAirBellows(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0.24], [0.58, 0.24], [0.98, 0.33], [0.98, 0.37]],
    },
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0.98, 0.37], [1.06, 0.44], [1.02, 0.60],
        [1.06, 0.78], [1.00, 0.85],
      ],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[1.00, 0.85], [1.12, 0.89], [1.12, 1.0], [0, 1.0]],
    },
  ], 8)
}

/** Behemoth heavy-duty trophy-truck monotube damper & remote reservoir cylinder (~96 tris). */
export function buildBajaDamper(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [0.96, 0], [0.96, 0.08], [0.56, 0.09]],
    },
    {
      surface: LINK_SURFACE.damperChrome,
      profile: [[0.56, 0.09], [0.56, 0.22]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.56, 0.22], [1.92, 0.24], [1.06, 0.28], [1.06, 0.90]],
    },
    {
      surface: LINK_SURFACE.accent,
      profile: [[1.06, 0.90], [1.92, 0.92], [1.0, 1.0], [0, 1.0]],
    },
  ], 8)
}

/** Behemoth trophy-truck continuous helical coilover spring (accent anodized finish, ~360 tris). */
export function buildBajaCoilSpring(): T.BufferGeometry {
  const path: T.Vector3[] = []
  const steps = 36
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const angle = t * Math.PI * 8
    path.push(new T.Vector3(0.84 * Math.cos(angle), 6 * t, 0.84 * Math.sin(angle)))
  }
  const g = new T.TubeGeometry(new T.CatmullRomCurve3(path), steps, 0.145, 5, false)
  g.scale(1, 1 / 6, 1)
  return tagSurface(g, LINK_SURFACE.accent, false)
}

/** Behemoth machined billet reservoir saddle clamp bracket (~20 tris). */
export function buildBajaBracket(): T.BufferGeometry {
  return loftBeam([
    { y: 0.0, pts: hexRing(0.55, 0.55) },
    { y: 1.0, pts: hexRing(0.55, 0.55) },
  ], LINK_SURFACE.forgedAlum)
}
