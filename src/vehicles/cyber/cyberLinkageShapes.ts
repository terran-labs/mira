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
 * Multi-material smooth LatheGeometry along +Y from a segmented profile `[r, y, surfaceId][]`.
 * Adjacent segments with the same surfaceId share smooth normals; material transitions get crisp
 * machined seams. End radii of 0 close cleanly with single triangles per sector.
 */
function multiLathe(
  segments: readonly { surface: LinkSurfaceId; profile: readonly (readonly [r: number, y: number])[] }[],
  sides = 8,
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
 * normals. Each ring is `[x, z][]` in CW order when viewed from +Y (e.g. (-x,-z)->(+x,-z)->(+x,+z)
 * ->(-x,+z)), supporting concave I-beam sections via `THREE.ShapeUtils.triangulateShape`.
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
      // Outward normal: (B - A) x (A1 - A0).
      pushTri(a0, b0, b1)
      pushTri(a0, b1, a1)
    }
  }
  // Triangulate bottom cap (-Y) and top cap (+Y) cleanly even for concave I-beams.
  const capTris = (ring: { y: number; pts: readonly (readonly [x: number, z: number])[] }, flipTop: boolean) => {
    const contour = ring.pts.map(([x, z]) => new T.Vector2(x, z))
    const faces = T.ShapeUtils.triangulateShape(contour, [])
    for (const [i0, i1, i2] of faces) {
      const p0: [number, number, number] = [ring.pts[i0][0], ring.y, ring.pts[i0][1]]
      const p1: [number, number, number] = [ring.pts[i1][0], ring.y, ring.pts[i1][1]]
      const p2: [number, number, number] = [ring.pts[i2][0], ring.y, ring.pts[i2][1]]
      // In XZ, (p1-p0)x(p2-p0) points -Y when contour is CCW in (x,z) = CW from +Y.
      const ax = p1[0] - p0[0], az = p1[2] - p0[2]
      const bx = p2[0] - p0[0], bz = p2[2] - p0[2]
      const ny = az * bx - ax * bz
      const wantPos = flipTop
      if ((ny > 0) === wantPos) pushTri(p0, p1, p2)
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

/** Octagonal chamfered profile scaled by `(hx, hz)`. */
function octRing(hx: number, hz: number, chamfer = 0.24): [number, number][] {
  const cx = hx * (1 - chamfer), cz = hz * (1 - chamfer)
  return [
    [-cx, -hz], [cx, -hz], [hx, -cz], [hx, cz],
    [cx, hz], [-cx, hz], [-hx, cz], [-hx, -cz],
  ]
}

/**
 * Recessed pocketed forged I-beam profile (12 points CW from +Y): heavy beveled fore & aft
 * perimeter rails (±X) framing deep top & bottom weight-saving pockets (±Z), so the forged web
 * pockets read crisply from directly underneath as well as from the wheel well.
 */
function iBeamRing(hx: number, hz: number, railFrac = 0.32, webFrac = 0.44): [number, number][] {
  const ix = hx * (1 - railFrac)
  const wz = hz * webFrac
  return [
    [-hx, -hz], [-ix, -hz], [-ix, -wz], [ix, -wz],
    [ix, -hz], [hx, -hz], [hx, hz], [ix, hz],
    [ix, wz], [-ix, wz], [-ix, hz], [-hx, hz],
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
 * Tapered forged aluminum double-wishbone control arm (I-beam / web-pocketed profile):
 * wide inboard bushing eye with dark elastomer core tapering cleanly to a compact forged
 * ball-joint clevis head outboard.
 */
export function buildForgedControlArm(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  const beam = loftBeam([
    { y: 0.00, pts: iBeamRing(0.62, 0.56, 0.44, 0.88) },
    { y: 0.12, pts: iBeamRing(0.62, 0.56, 0.44, 0.88) },
    { y: 0.22, pts: iBeamRing(0.56, 0.52, 0.30, 0.40) },
    { y: 0.78, pts: iBeamRing(0.42, 0.44, 0.30, 0.40) },
    { y: 0.88, pts: iBeamRing(0.48, 0.50, 0.44, 0.88) },
    { y: 1.00, pts: iBeamRing(0.44, 0.48, 0.44, 0.88) },
  ], mainSurface)
  // Inboard elastomer bushing sleeve protruding slightly at y = 0.05.
  const bushing = cylPart(0.32, 0.32, 1.24, 8, 0, 0.05, 0, Math.PI / 2, 0, LINK_SURFACE.elastomer)
  // Outboard ball-joint dust boot collar near y = 0.94.
  const boot = cylPart(0.30, 0.36, 0.12, 8, 0, 0.94, 0, 0, 0, LINK_SURFACE.elastomer)
  return mergeParts([beam, bushing, boot])
}

/**
 * Heavy cast-aluminum rear lower H-arm rail (fore & aft legs of the signature Cybertruck H-arm):
 * broad twin-bushing inboard ear, deep pocketed cast-aluminum flange, and flared knuckle yoke.
 */
export function buildRearHArmLeg(): T.BufferGeometry {
  const beam = loftBeam([
    { y: 0.00, pts: iBeamRing(0.66, 0.60, 0.45, 0.88) },
    { y: 0.14, pts: iBeamRing(0.66, 0.60, 0.45, 0.88) },
    { y: 0.24, pts: iBeamRing(0.58, 0.54, 0.30, 0.42) },
    { y: 0.78, pts: iBeamRing(0.52, 0.52, 0.30, 0.42) },
    { y: 0.88, pts: iBeamRing(0.58, 0.56, 0.45, 0.88) },
    { y: 1.00, pts: iBeamRing(0.54, 0.54, 0.45, 0.88) },
  ], LINK_SURFACE.castAlum)
  const bushing = cylPart(0.36, 0.36, 1.32, 8, 0, 0.06, 0, Math.PI / 2, 0, LINK_SURFACE.elastomer)
  return mergeParts([beam, bushing])
}

/**
 * Signature sculpted Cast-Aluminum Rear H-Arm Central Body & Strut Cradle:
 * spans along +Y from `shockBarFore` (y = 0) to `shockBarAft` (y = 1), with local +X pointing
 * outboard in the H-arm plane (scaled by span depth) and local +Z normal to the H-arm plane.
 * Forms the unmistakable broad hollow-cast Cybertruck H-arm silhouette with beveled trusses,
 * twin recessed lightening pockets, and a central machined air-strut fork cradle.
 */
export function buildRearHArmWeb(): T.BufferGeometry {
  const cast = LINK_SURFACE.castAlum
  const forged = LINK_SURFACE.forgedAlum
  const dark = LINK_SURFACE.steelDark
  // Symmetric in X so both left and right sides keep right-handed (+1 det) frames with +Z up.
  // Main structural H-web plate (recessed floor between the thick perimeter ribs).
  const webPlate = boxPart(1.64, 1.06, 0.36, 0.0, 0.50, 0.0, cast)
  // Heavy beveled inboard & outboard cross-bridge trusses linking fore and aft H-arm legs.
  const bridgeA = loftBeam([
    { y: -0.04, pts: octRing(0.24, 0.56) },
    { y: 0.18, pts: octRing(0.22, 0.52) },
    { y: 0.82, pts: octRing(0.22, 0.52) },
    { y: 1.04, pts: octRing(0.24, 0.56) },
  ], cast)
  bridgeA.translate(-0.74, 0, 0)
  const bridgeB = loftBeam([
    { y: -0.04, pts: octRing(0.24, 0.56) },
    { y: 0.18, pts: octRing(0.22, 0.52) },
    { y: 0.82, pts: octRing(0.22, 0.52) },
    { y: 1.04, pts: octRing(0.24, 0.56) },
  ], cast)
  bridgeB.translate(0.74, 0, 0)
  // Central longitudinal stiffening rib running across the H-arm directly under the air-strut saddle.
  const centerRib = boxPart(1.52, 0.24, 0.60, 0.0, 0.50, -0.03, cast)
  // Fore & aft flared gusset flanges blending smoothly into the H-arm side rails.
  const foreFlange = boxPart(1.66, 0.18, 0.60, 0.0, 0.04, 0.0, cast)
  const aftFlange = boxPart(1.66, 0.18, 0.60, 0.0, 0.96, 0.0, cast)
  // Central machined air-strut fork cradle saddle + cross-pin bolt on the +Z (top) face.
  const strutSeat = boxPart(0.52, 0.34, 0.34, 0.0, 0.50, 0.24, forged)
  const strutPin = cylPart(0.11, 0.11, 0.44, 6, 0.0, 0.50, 0.28, 0, 0, dark)
  // Four recessed dark pocket liners inset on the -Z (underside) face to sculpt the cast trusses.
  const p1 = boxPart(0.42, 0.22, 0.06, -0.36, 0.26, -0.20, dark)
  const p2 = boxPart(0.42, 0.22, 0.06, -0.36, 0.74, -0.20, dark)
  const p3 = boxPart(0.42, 0.22, 0.06, 0.36, 0.26, -0.20, dark)
  const p4 = boxPart(0.42, 0.22, 0.06, 0.36, 0.74, -0.20, dark)
  return mergeParts([
    webPlate, bridgeA, bridgeB, centerRib, foreFlange, aftFlange,
    strutSeat, strutPin, p1, p2, p3, p4,
  ])
}

/** Front forged aluminum lower wishbone air-strut bridge with central clevis pocket. */
export function buildFrontStrutBridge(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  const bridge = loftBeam([
    { y: -0.02, pts: octRing(0.54, 0.50) },
    { y: 0.20, pts: octRing(0.44, 0.42) },
    { y: 0.40, pts: octRing(0.62, 0.56) },
    { y: 0.60, pts: octRing(0.62, 0.56) },
    { y: 0.80, pts: octRing(0.44, 0.42) },
    { y: 1.02, pts: octRing(0.54, 0.50) },
  ], mainSurface)
  const pin = cylPart(0.22, 0.22, 0.28, 6, 0, 0.50, 0, 0, 0, LINK_SURFACE.steelDark)
  return mergeParts([bridge, pin])
}

/**
 * Heavy machined cast-aluminum steering knuckle / upright (y = 0 lower ball joint -> y = 1 upper ball joint).
 * Features ball-joint bosses, flared central wheel-bearing carrier, and machined hub flange.
 */
export function buildCastKnuckleUpright(): T.BufferGeometry {
  const body = loftBeam([
    { y: -0.02, pts: octRing(0.46, 0.44) },
    { y: 0.14, pts: octRing(0.44, 0.40) },
    { y: 0.34, pts: octRing(0.66, 0.64) },
    { y: 0.62, pts: octRing(0.66, 0.64) },
    { y: 0.84, pts: octRing(0.42, 0.40) },
    { y: 1.02, pts: octRing(0.44, 0.42) },
  ], LINK_SURFACE.castAlum)
  // Central machined wheel-bearing hub carrier ring around y = 0.46 (hub centerline).
  const bearingBoss = cylPart(0.56, 0.56, 0.96, 8, 0, 0.46, 0, 0, Math.PI / 2, LINK_SURFACE.forgedAlum)
  // Dark forged steering/caliper reinforcement boss.
  const cap = cylPart(0.32, 0.32, 1.04, 8, 0, 0.46, 0, 0, Math.PI / 2, LINK_SURFACE.steelDark)
  return mergeParts([body, bearingBoss, cap])
}

/** Sculpted cast-aluminum steered knuckle arm (kingpin -> outer tie-rod ball joint). */
export function buildSteerKnuckleArm(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: octRing(0.58, 0.52) },
    { y: 0.30, pts: octRing(0.46, 0.42) },
    { y: 0.82, pts: octRing(0.38, 0.36) },
    { y: 1.00, pts: octRing(0.46, 0.44) },
  ], LINK_SURFACE.castAlum)
}

/**
 * Sculpted cast-aluminum Gigacasting subframe beam / crossmember / drop-pillar:
 * beveled I-beam with flared bolted flange ends (replaces flat dark sticks).
 */
export function buildGigacastingBeam(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: iBeamRing(0.58, 0.56, 0.46, 0.88) },
    { y: 0.10, pts: iBeamRing(0.58, 0.56, 0.46, 0.88) },
    { y: 0.18, pts: iBeamRing(0.50, 0.50, 0.30, 0.44) },
    { y: 0.82, pts: iBeamRing(0.50, 0.50, 0.30, 0.44) },
    { y: 0.90, pts: iBeamRing(0.58, 0.56, 0.46, 0.88) },
    { y: 1.00, pts: iBeamRing(0.58, 0.56, 0.46, 0.88) },
  ], LINK_SURFACE.castAlum)
}

/**
 * Thick CV half-shaft with multi-ribbed black elastomer bellows boots at both inboard EDM and
 * outboard knuckle ends, bright stainless boot clamps, and machined inboard drive flange.
 */
export function buildCvHalfShaft(): T.BufferGeometry {
  return multiLathe([
    // Inboard machined aluminum EDM flange & clamp.
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [1.46, 0], [1.46, 0.045], [1.18, 0.055]],
    },
    // Inboard 3-rib accordion elastomer CV bellows boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [1.18, 0.055], [1.42, 0.082], [0.96, 0.110],
        [1.34, 0.140], [0.88, 0.170], [1.16, 0.200],
        [0.74, 0.235], [0.74, 0.255],
      ],
    },
    // Inboard clamp collar + heavy dark chromoly axle shaft + outboard clamp collar.
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.74, 0.255], [0.88, 0.255], [0.88, 0.275], [0.70, 0.275]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0.70, 0.275], [0.70, 0.725]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.70, 0.725], [0.88, 0.725], [0.88, 0.745], [0.74, 0.745]],
    },
    // Outboard 3-rib accordion elastomer CV bellows boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0.74, 0.745], [0.74, 0.765], [1.16, 0.800],
        [0.88, 0.830], [1.34, 0.860], [0.96, 0.890],
        [1.40, 0.920], [1.18, 0.948],
      ],
    },
    // Outboard CV tulip stub housing.
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[1.18, 0.948], [1.36, 0.960], [1.36, 1.0], [0, 1.0]],
    },
  ], 8)
}

/**
 * Horizontal wheel-bearing hub spindle & inboard brake rotor / dust-shield silhouette
 * (shaftOut y=0 -> spindleOut y=1), tucked cleanly inside the wheel barrel.
 */
export function buildHubSpindle(withRotorDisc: boolean): T.BufferGeometry {
  const shaft = multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [1.12, 0], [1.12, 0.22], [0.86, 0.26], [0.86, 0.82], [1.05, 0.86], [1.05, 1.0], [0, 1.0]],
    },
  ], 8)
  if (!withRotorDisc) return shaft
  // Compact inboard vented brake rotor disc & dark dust backing shield seated near the hub end.
  const shield = cylPart(3.8, 3.8, 0.10, 12, 0, 0.56, 0, 0, 0, LINK_SURFACE.steelDark)
  const rotor = cylPart(3.45, 3.45, 0.16, 12, 0, 0.72, 0, 0, 0, LINK_SURFACE.damperChrome)
  return mergeParts([shaft, shield, rotor])
}

/**
 * Forged aluminum steering tie-rod / rear toe-link with hexagonal adjuster collar and
 * dark forged outer ball-joint rod-end housing.
 */
export function buildForgedTieRod(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0, 0], [1.30, 0], [1.30, 0.08], [0.90, 0.12]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.90, 0.12], [0.92, 0.74], [1.28, 0.76], [1.28, 0.83], [0.88, 0.85]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0.88, 0.85], [1.42, 0.90], [1.42, 1.0], [0, 1.0]],
    },
  ], 6)
}

/**
 * Authentic Tesla Cybertruck Electric Drive Module (EDM):
 * ribbed cast-aluminum stator barrel with 5 circumferential cooling fins, dark anodized
 * inverter penthouse module on top, and machined aluminum output drive-shaft flanges.
 */
export function buildElectricDriveModule(): T.BufferGeometry {
  const barrel = multiLathe([
    // Left machined output drive-shaft flange.
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [0.76, 0], [0.76, 0.06], [0.96, 0.08]],
    },
    // Ribbed cast-aluminum stator motor & reduction gearbox housing (5 crisp cooling fins).
    {
      surface: LINK_SURFACE.castAlum,
      profile: [
        [0.96, 0.08], [1.06, 0.12], [1.06, 0.18],
        [1.22, 0.20], [1.22, 0.24], [1.02, 0.25], [1.02, 0.30],
        [1.22, 0.32], [1.22, 0.36], [1.02, 0.37], [1.02, 0.42],
        [1.24, 0.44], [1.24, 0.48], [1.02, 0.49], [1.02, 0.54],
        [1.24, 0.56], [1.24, 0.60], [1.02, 0.61], [1.02, 0.66],
        [1.22, 0.68], [1.22, 0.72], [1.02, 0.73], [1.02, 0.80],
        [1.14, 0.84], [1.14, 0.90], [0.96, 0.92],
      ],
    },
    // Right machined output drive-shaft flange.
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.96, 0.92], [0.76, 0.94], [0.76, 1.0], [0, 1.0]],
    },
  ], 8)
  // Top dark anodized power-electronics inverter penthouse & offset cast aluminum gearbox bell (high clearance).
  const inverter = boxPart(1.18, 0.46, 0.92, 0.0, 0.48, 0.68, LINK_SURFACE.steelDark)
  const inverterTrim = boxPart(1.24, 0.50, 0.14, 0.0, 0.48, 0.24, LINK_SURFACE.forgedAlum)
  const gearbox = boxPart(1.10, 0.24, 1.05, 0.42, 0.76, 0.08, LINK_SURFACE.castAlum)
  return mergeParts([barrel, inverter, inverterTrim, gearbox])
}

/** Cast-aluminum EDM upper structural mount column bolted cleanly into the chassis belly. */
export function buildEdmHanger(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: octRing(0.95, 0.78) },
    { y: 0.35, pts: octRing(0.76, 0.62) },
    { y: 0.80, pts: octRing(0.86, 0.70) },
    { y: 1.00, pts: octRing(1.02, 0.82) },
  ], LINK_SURFACE.castAlum)
}

/**
 * Front Electromechanical Steer-by-Wire Rack:
 * sculpted cast-aluminum rack housing, offset dual-motor electric drive barrel, subframe clamp
 * collars, and multi-ribbed black elastomer bellows dust boots at both left & right ends.
 */
export function buildFrontSteerByWireRack(): T.BufferGeometry {
  const tube = multiLathe([
    // Left 4-rib elastomer dust boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0, 0], [0.82, 0], [0.82, 0.025],
        [1.36, 0.055], [0.92, 0.085], [1.38, 0.115], [0.94, 0.145],
        [1.40, 0.175], [1.06, 0.205], [1.18, 0.220],
      ],
    },
    // Central cast-aluminum rack barrel & twin subframe mounting clamp flanges.
    {
      surface: LINK_SURFACE.castAlum,
      profile: [
        [1.18, 0.220], [1.56, 0.245], [1.56, 0.295], [1.22, 0.310],
        [1.22, 0.690], [1.56, 0.705], [1.56, 0.755], [1.18, 0.780],
      ],
    },
    // Right 4-rib elastomer dust boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [1.18, 0.780], [1.06, 0.795], [1.40, 0.825], [0.94, 0.855],
        [1.38, 0.885], [0.92, 0.915], [1.36, 0.945], [0.82, 0.975],
        [0.82, 1.0], [0, 1.0],
      ],
    },
  ], 8)
  // Offset electromechanical steer-by-wire motor cylinder & gearbox bell alongside the rack.
  const motor = cylPart(1.52, 1.52, 0.28, 8, 1.75, 0.44, 0.25, 0, 0, LINK_SURFACE.forgedAlum)
  const motorCap = cylPart(1.38, 1.38, 0.09, 8, 1.75, 0.60, 0.25, 0, 0, LINK_SURFACE.steelDark)
  const bridge = boxPart(1.75, 0.14, 1.35, 0.95, 0.44, 0.12, LINK_SURFACE.castAlum)
  return mergeParts([tube, motor, motorCap, bridge])
}

/**
 * Rear Electromechanical Rear-Wheel-Steering (RWS) Actuator:
 * unmistakably distinct central brushed-aluminum actuator drum with twin bolted cradle ears,
 * dark 48V zonal actuator controller box, and ribbed black elastomer output rod dust boots.
 */
export function buildRearSteerActuator(): T.BufferGeometry {
  const actuator = multiLathe([
    // Left ribbed elastomer actuator rod boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0, 0], [0.78, 0], [0.78, 0.025],
        [1.32, 0.06], [0.88, 0.095], [1.34, 0.13], [0.92, 0.165],
        [1.34, 0.195], [1.14, 0.215],
      ],
    },
    // Left tapered cast-aluminum actuator end housing.
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.14, 0.215], [1.50, 0.25], [1.50, 0.34]],
    },
    // Central brushed-aluminum cylindrical RWS electric motor drum (distinct wide profile!).
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [
        [1.50, 0.34], [1.98, 0.36], [1.98, 0.45],
        [1.84, 0.46], [1.84, 0.54],
        [1.98, 0.55], [1.98, 0.64], [1.50, 0.66],
      ],
    },
    // Right tapered cast-aluminum actuator end housing.
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.50, 0.66], [1.50, 0.75], [1.14, 0.785]],
    },
    // Right ribbed elastomer actuator rod boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [1.14, 0.785], [1.34, 0.805], [0.92, 0.835], [1.34, 0.87],
        [0.88, 0.905], [1.32, 0.94], [0.78, 0.975], [0.78, 1.0], [0, 1.0],
      ],
    },
  ], 8)
  // Heavy cradle mounting flange ears + dark 48V controller housing tucked high inside the rear cradle.
  const leftEar = boxPart(2.8, 0.08, 1.6, 0, 0.30, 0.4, LINK_SURFACE.castAlum)
  const rightEar = boxPart(2.8, 0.08, 1.6, 0, 0.70, 0.4, LINK_SURFACE.castAlum)
  const ecu = boxPart(1.5, 0.22, 1.35, -1.25, 0.50, 0.35, LINK_SURFACE.steelDark)
  return mergeParts([actuator, leftEar, rightEar, ecu])
}

/**
 * Authentic Cybertruck Adaptive Air-Spring Strut core damper (Standard, Tracks, Leviathan):
 * machined cast-aluminum lower U-clevis fork, black-anodized monotube damper body, polished
 * hard-chrome sliding damper shaft, and machined aluminum shock-tower top-hat mount.
 */
export function buildAdaptiveAirStrutDamper(): T.BufferGeometry {
  const core = multiLathe([
    // Lower cast-aluminum clevis base & monotube damper housing.
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[0, 0], [0.92, 0], [0.92, 0.09], [1.18, 0.12], [1.18, 0.16]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[1.18, 0.16], [1.12, 0.18], [1.12, 0.34]],
    },
    // Machined aluminum seal collar transitioning to the polished chrome damper rod.
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[1.12, 0.34], [1.24, 0.35], [1.24, 0.38], [0.58, 0.39]],
    },
    // Polished hard-chrome internal damper piston shaft (clearly visible below air bellows at droop!).
    {
      surface: LINK_SURFACE.damperChrome,
      profile: [[0.58, 0.39], [0.58, 0.90]],
    },
    // Upper machined aluminum shock-tower top-hat mount.
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[0.58, 0.90], [1.72, 0.92], [1.72, 1.0], [0, 1.0]],
    },
  ], 10)
  // U-clevis fork ears flanking the lower mounting pin at y = 0.05.
  const fork = boxPart(1.85, 0.12, 1.25, 0, 0.05, 0, LINK_SURFACE.castAlum)
  return mergeParts([core, fork])
}

/**
 * Authentic Cybertruck Adaptive Air-Spring Bellows Canister (Standard, Tracks, Leviathan):
 * replaces cartoon red coilovers with a stout matte-black vulcanized rubber cylindrical
 * air-spring rolling-lobe bellows module capped by machined anodized aluminum crimp collars
 * and upper air-canister housing, leaving the lower damper & chrome rod clearly exposed below.
 */
export function buildAdaptiveAirBellows(): T.BufferGeometry {
  return multiLathe([
    // Lower tapered anodized aluminum rolling-lobe air piston & lower crimp band (starts above exposed chrome rod).
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0.24], [0.56, 0.24], [0.78, 0.30], [0.98, 0.32], [0.98, 0.37]],
    },
    // Thick matte-black cylindrical rubber adaptive air-spring bellows sleeve with rolling lobe.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [
        [0.98, 0.37], [1.06, 0.43], [1.04, 0.58],
        [0.96, 0.61], [1.04, 0.64],
        [1.04, 0.80], [1.00, 0.85],
      ],
    },
    // Upper anodized aluminum crimp collar & machined air-canister cap.
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[1.00, 0.85], [1.08, 0.87], [1.08, 0.93]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.08, 0.93], [1.14, 0.95], [1.14, 1.0], [0, 1.0]],
    },
  ], 10)
}

/** Behemoth heavy-duty trophy-truck monotube damper & remote reservoir cylinder. */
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
      profile: [[0.56, 0.22], [1.92, 0.23], [1.92, 0.27], [1.06, 0.28], [1.06, 0.90]],
    },
    {
      surface: LINK_SURFACE.accent,
      profile: [[1.06, 0.90], [1.92, 0.91], [1.92, 0.96], [1.0, 1.0], [0, 1.0]],
    },
  ], 10)
}

/** Behemoth trophy-truck continuous helical coilover spring (accent anodized finish). */
export function buildBajaCoilSpring(): T.BufferGeometry {
  const path: T.Vector3[] = []
  const steps = 66
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const angle = t * Math.PI * 10
    path.push(new T.Vector3(0.84 * Math.cos(angle), 6 * t, 0.84 * Math.sin(angle)))
  }
  const g = new T.TubeGeometry(new T.CatmullRomCurve3(path), steps, 0.145, 6, false)
  g.scale(1, 1 / 6, 1)
  return tagSurface(g, LINK_SURFACE.accent, false)
}

/** Behemoth machined billet reservoir saddle clamp bracket. */
export function buildBajaBracket(): T.BufferGeometry {
  return loftBeam([
    { y: 0.0, pts: octRing(0.55, 0.55) },
    { y: 0.5, pts: octRing(0.45, 0.48) },
    { y: 1.0, pts: octRing(0.55, 0.55) },
  ], LINK_SURFACE.forgedAlum)
}
