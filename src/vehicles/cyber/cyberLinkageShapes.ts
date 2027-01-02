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
 * Triangle density stays ultra-lean (~2.1k tris for 4x4, ~3.1k tris for Leviathan 6x6) so every
 * Cyber configuration (including Tracks & Leviathan with solar deployed) stays well under 35k tris.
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
 * normals. Each ring is `[x, z][]` in CW order from +Y.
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

/** 4-sided tapered structural ring (`[x, z][]` CW from +Y). */
function rectRing(hx: number, hz: number): [number, number][] {
  return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]
}

/** 6-sided chamfered beam cross-section (`[x, z][]` CW from +Y). */
function hexRing(hx: number, hz: number): [number, number][] {
  const cx = hx * 0.72
  return [
    [-cx, -hz], [cx, -hz], [hx, 0],
    [cx, hz], [-cx, hz], [-hx, 0],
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
 * Tapered forged aluminum double-wishbone lower control arm (36 tris):
 * tapered forged beam + recessed underside web pocket + inboard elastomer bushing barrel.
 */
export function buildForgedControlArm(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  const beam = loftBeam([
    { y: 0.00, pts: rectRing(0.62, 0.54) },
    { y: 1.00, pts: rectRing(0.42, 0.44) },
  ], mainSurface)
  // Recessed dark forged I-beam pocket inset along the underside (-Z) & top (+Z) web.
  const pocket = boxPart(0.56, 0.64, 0.14, 0, 0.50, -0.46, LINK_SURFACE.steelDark)
  const bushing = boxPart(1.26, 0.13, 0.64, 0, 0.05, 0, LINK_SURFACE.elastomer)
  return mergeParts([beam, pocket, bushing])
}

/** Lean tapered forged aluminum upper wishbone / camber link (12 tris). */
export function buildUpperControlArm(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: rectRing(0.58, 0.50) },
    { y: 1.00, pts: rectRing(0.38, 0.40) },
  ], mainSurface)
}

/**
 * Heavy cast-aluminum rear lower H-arm rail (fore & aft legs of the signature Cybertruck H-arm, 24 tris).
 */
export function buildRearHArmLeg(): T.BufferGeometry {
  const beam = loftBeam([
    { y: 0.00, pts: rectRing(0.66, 0.58) },
    { y: 1.00, pts: rectRing(0.52, 0.50) },
  ], LINK_SURFACE.castAlum)
  const bushing = boxPart(1.34, 0.14, 0.68, 0, 0.06, 0, LINK_SURFACE.elastomer)
  return mergeParts([beam, bushing])
}

/**
 * Signature sculpted Cast-Aluminum Rear H-Arm Central Body & Bolted Lower Clevis Saddle (84 tris):
 * spans along +Y from `shockBarFore` (y = 0) to `shockBarAft` (y = 1), symmetric in X
 * (positive right-handed basis with +Z up on both left & right sides).
 */
export function buildRearHArmWeb(): T.BufferGeometry {
  const cast = LINK_SURFACE.castAlum
  const forged = LINK_SURFACE.forgedAlum
  const dark = LINK_SURFACE.steelDark
  // Broad structural cast-aluminum H-plate + heavy inboard/outboard trusses & central rib.
  const webPlate = boxPart(1.66, 1.06, 0.44, 0.0, 0.50, 0.0, cast)
  const bridgeA = boxPart(0.36, 1.08, 0.62, -0.70, 0.50, 0.0, cast)
  const bridgeB = boxPart(0.36, 1.08, 0.62, 0.70, 0.50, 0.0, cast)
  // Central twin-ear bolted clevis saddle receiving the air-strut lower yoke on the +Z (top) face.
  const clevisFore = boxPart(0.56, 0.11, 0.44, 0.0, 0.36, 0.30, forged)
  const clevisAft = boxPart(0.56, 0.11, 0.44, 0.0, 0.64, 0.30, forged)
  // Twin dark underside cast lightening pockets flanking the central structural spine.
  const pFore = boxPart(0.92, 0.24, 0.08, 0.0, 0.24, -0.22, dark)
  const pAft = boxPart(0.92, 0.24, 0.08, 0.0, 0.76, -0.22, dark)
  return mergeParts([webPlate, bridgeA, bridgeB, clevisFore, clevisAft, pFore, pAft])
}

/** Front forged aluminum lower wishbone air-strut bridge with twin-ear bolted clevis saddle (36 tris). */
export function buildFrontStrutBridge(mainSurface: LinkSurfaceId = LINK_SURFACE.forgedAlum): T.BufferGeometry {
  const beam = boxPart(1.12, 1.04, 0.96, 0, 0.50, 0, mainSurface)
  const earA = boxPart(0.96, 0.14, 0.72, 0, 0.34, 0.46, mainSurface)
  const earB = boxPart(0.96, 0.14, 0.72, 0, 0.66, 0.46, mainSurface)
  return mergeParts([beam, earA, earB])
}

/**
 * Heavy machined cast-aluminum steering knuckle / upright (y = 0 lower ball joint -> y = 1 upper ball joint, 24 tris).
 */
export function buildCastKnuckleUpright(): T.BufferGeometry {
  const body = boxPart(0.92, 1.04, 0.88, 0, 0.50, 0, LINK_SURFACE.castAlum)
  const bearingBoss = boxPart(1.06, 0.42, 1.06, 0, 0.46, 0, LINK_SURFACE.forgedAlum)
  return mergeParts([body, bearingBoss])
}

/** Sculpted cast-aluminum steered knuckle arm (12 tris). */
export function buildSteerKnuckleArm(): T.BufferGeometry {
  return loftBeam([
    { y: 0.00, pts: rectRing(0.56, 0.50) },
    { y: 1.00, pts: rectRing(0.38, 0.36) },
  ], LINK_SURFACE.castAlum)
}

/** Sculpted cast-aluminum Gigacasting subframe beam / crossmember / drop-pillar (12 tris). */
export function buildGigacastingBeam(): T.BufferGeometry {
  return boxPart(1.08, 1.0, 1.04, 0, 0.50, 0, LINK_SURFACE.castAlum)
}

/**
 * Thick CV half-shaft with dual multi-ribbed black elastomer bellows boots at both inboard EDM
 * and outboard knuckle ends and machined inboard drive flange (70 tris, smooth radial normals).
 */
export function buildCvHalfShaft(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [1.44, 0], [1.14, 0.065]],
    },
    // Inboard accordion elastomer CV bellows boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[1.14, 0.065], [1.42, 0.115], [0.92, 0.165], [1.26, 0.21], [0.72, 0.25]],
    },
    // Heavy dark chromoly axle shaft.
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0.72, 0.25], [0.72, 0.75]],
    },
    // Outboard accordion elastomer CV bellows boot.
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0.72, 0.75], [1.26, 0.79], [0.92, 0.835], [1.40, 0.885], [1.14, 0.94]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[1.14, 0.94], [1.34, 1.0], [0, 1.0]],
    },
  ], 5)
}

/**
 * Horizontal wheel-bearing hub spindle & inboard brake rotor / dust-shield silhouette (20 / 68 tris).
 */
export function buildHubSpindle(withRotorDisc: boolean): T.BufferGeometry {
  const shaft = multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [1.05, 0], [0.90, 1.0], [0, 1.0]],
    },
  ], 5)
  if (!withRotorDisc) return shaft
  const shield = cylPart(3.5, 3.5, 0.08, 6, 0, 0.56, 0, 0, 0, LINK_SURFACE.steelDark)
  const rotor = cylPart(3.2, 3.2, 0.11, 6, 0, 0.70, 0, 0, 0, LINK_SURFACE.damperChrome)
  return mergeParts([shaft, shield, rotor])
}

/** Forged aluminum steering tie-rod / rear toe-link with dark outer ball-joint head (40 tris). */
export function buildForgedTieRod(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0, 0], [1.28, 0], [0.88, 0.12]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.88, 0.12], [0.90, 0.85]],
    },
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0.90, 0.85], [1.40, 0.92], [1.40, 1.0], [0, 1.0]],
    },
  ], 5)
}

/**
 * Authentic Tesla Cybertruck Electric Drive Module (EDM):
 * ribbed cast-aluminum stator barrel with 3 bold cooling fins, dark anodized inverter penthouse
 * on top, and machined aluminum output drive-shaft flanges (108 tris).
 */
export function buildElectricDriveModule(): T.BufferGeometry {
  const barrel = multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0], [0.76, 0], [0.98, 0.09]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [
        [0.98, 0.09], [1.24, 0.22], [1.00, 0.34],
        [1.26, 0.50], [1.00, 0.66], [1.24, 0.78], [0.98, 0.91],
      ],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.98, 0.91], [0.76, 1.0], [0, 1.0]],
    },
  ], 6)
  const inverter = boxPart(1.18, 0.48, 0.92, 0.0, 0.48, 0.68, LINK_SURFACE.steelDark)
  const gearbox = boxPart(1.06, 0.24, 1.02, 0.42, 0.76, 0.08, LINK_SURFACE.castAlum)
  return mergeParts([barrel, inverter, gearbox])
}

/** Cast-aluminum EDM upper structural mount column bolted cleanly into the chassis belly (12 tris). */
export function buildEdmHanger(): T.BufferGeometry {
  return boxPart(1.65, 1.0, 1.40, 0, 0.50, 0, LINK_SURFACE.castAlum)
}

/**
 * Front Electromechanical Steer-by-Wire Rack:
 * sculpted cast-aluminum rack housing, offset dual-motor electric drive barrel, and ribbed
 * black elastomer bellows dust boots at both left & right ends (108 tris).
 */
export function buildFrontSteerByWireRack(): T.BufferGeometry {
  const tube = multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0, 0], [0.84, 0], [1.38, 0.08], [0.94, 0.15], [1.36, 0.21]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.36, 0.21], [1.24, 0.26], [1.24, 0.74], [1.36, 0.79]],
    },
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[1.36, 0.79], [0.94, 0.85], [1.38, 0.92], [0.84, 1.0], [0, 1.0]],
    },
  ], 6)
  const motor = boxPart(1.85, 0.30, 1.65, 1.50, 0.44, 0.22, LINK_SURFACE.forgedAlum)
  return mergeParts([tube, motor])
}

/**
 * Rear Electromechanical Rear-Wheel-Steering (RWS) Actuator:
 * prominent central brushed-aluminum actuator drum with twin bolted cradle ears, dark 48V zonal
 * controller box, and ribbed black elastomer output rod dust boots (120 tris).
 */
export function buildRearSteerActuator(): T.BufferGeometry {
  const actuator = multiLathe([
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0, 0], [0.80, 0], [1.34, 0.09], [0.92, 0.16], [1.30, 0.22]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.30, 0.22], [1.50, 0.33]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[1.50, 0.33], [2.02, 0.37], [2.02, 0.63], [1.50, 0.67]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[1.50, 0.67], [1.30, 0.78]],
    },
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[1.30, 0.78], [0.92, 0.84], [1.34, 0.91], [0.80, 1.0], [0, 1.0]],
    },
  ], 6)
  const ecu = boxPart(1.5, 0.24, 1.35, -1.20, 0.50, 0.35, LINK_SURFACE.steelDark)
  return mergeParts([actuator, ecu])
}

/**
 * Authentic Cybertruck Adaptive Air-Spring Strut core damper (Standard, Tracks, Leviathan, 72 tris):
 * machined cast-aluminum lower U-clevis yoke + bolt, dark monotube damper body, polished
 * hard-chrome sliding damper shaft, elastomer isolator collar, and cast top-hat flange.
 */
export function buildAdaptiveAirStrutDamper(): T.BufferGeometry {
  const core = multiLathe([
    {
      surface: LINK_SURFACE.steelDark,
      profile: [[0, 0], [1.16, 0], [1.14, 0.35]],
    },
    {
      surface: LINK_SURFACE.damperChrome,
      profile: [[1.14, 0.35], [0.58, 0.38], [0.58, 0.90]],
    },
    {
      surface: LINK_SURFACE.castAlum,
      profile: [[0.58, 0.90], [1.96, 0.94], [1.96, 1.0], [0, 1.0]],
    },
  ], 6)
  const fork = boxPart(2.05, 0.13, 1.38, 0, 0.05, 0, LINK_SURFACE.castAlum)
  const bolt = boxPart(2.45, 0.06, 0.60, 0, 0.05, 0, LINK_SURFACE.steelDark)
  return mergeParts([core, fork, bolt])
}

/**
 * Authentic Cybertruck Adaptive Air-Spring Bellows Canister (Standard, Tracks, Leviathan, 60 tris):
 * stout matte-black vulcanized rubber cylindrical air-spring rolling-lobe bellows module capped
 * by machined anodized aluminum crimp collars & upper canister cap.
 */
export function buildAdaptiveAirBellows(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0, 0.24], [0.64, 0.24], [0.98, 0.34]],
    },
    {
      surface: LINK_SURFACE.elastomer,
      profile: [[0.98, 0.34], [1.06, 0.44], [1.04, 0.78], [1.00, 0.85]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[1.00, 0.85], [1.12, 0.90], [1.12, 1.0], [0, 1.0]],
    },
  ], 6)
}

/** Behemoth heavy-duty trophy-truck monotube damper & remote reservoir cylinder (60 tris). */
export function buildBajaDamper(): T.BufferGeometry {
  return multiLathe([
    {
      surface: LINK_SURFACE.damperChrome,
      profile: [[0, 0], [0.76, 0], [0.58, 0.22]],
    },
    {
      surface: LINK_SURFACE.forgedAlum,
      profile: [[0.58, 0.22], [1.85, 0.25], [1.06, 0.30], [1.06, 0.90]],
    },
    {
      surface: LINK_SURFACE.accent,
      profile: [[1.06, 0.90], [1.88, 0.93], [1.0, 1.0], [0, 1.0]],
    },
  ], 6)
}

/** Behemoth trophy-truck continuous helical coilover spring (accent anodized finish, 224 tris). */
export function buildBajaCoilSpring(): T.BufferGeometry {
  const path: T.Vector3[] = []
  const steps = 28
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const angle = t * Math.PI * 7
    path.push(new T.Vector3(0.84 * Math.cos(angle), 6 * t, 0.84 * Math.sin(angle)))
  }
  const g = new T.TubeGeometry(new T.CatmullRomCurve3(path), steps, 0.145, 4, false)
  g.scale(1, 1 / 6, 1)
  return tagSurface(g, LINK_SURFACE.accent, false)
}

/** Behemoth machined billet reservoir saddle clamp bracket (12 tris). */
export function buildBajaBracket(): T.BufferGeometry {
  return boxPart(1.0, 1.0, 1.0, 0, 0.5, 0, LINK_SURFACE.forgedAlum)
}

/** Keep hexRing exported/used cleanly if needed by future linkage sculpts. */
export { hexRing }
