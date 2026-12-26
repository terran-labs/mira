/**
 * Photorealistic procedural wheel and mechanical track-pod builders for Cyber (#450).
 *
 * Zero external assets, zero Lego cylinders, zero floating black boxes:
 *   - Config 0 (Standard) & Config 3 (Leviathan 6x6): lathe-profiled rounded-sidewall 35"/44"
 *     tyre ('tyre' showroom role supplies procedural chevron tread & sidewall ribs) on a deep
 *     7-spoke dark-satin geometric Cyber aero wheel with machined rim lip, lug nuts, ventilated
 *     brake rotor, and stationary accent brake caliper.
 *   - Config 1 (Behemoth) & Config 3 (Leviathan 6x6): wide tall-sidewall off-road carcass with a
 *     smooth crown driven by the unified `tyre` TSL shader plus 16 staggered macro 3D outer-shoulder
 *     buttress lugs on the sidewall edge only (Option A Hybrid, zero double-stacking), on a deep-dish
 *     6-spoke beadlock wheel with stainless beadlock ring & bolt heads.
 *   - Config 2 (Tracks): genuinely mechanical triangular rubber-track drive pod with sculpted
 *     A-frame steel carrier, twin angled coilover struts, rotating toothed top drive sprocket,
 *     front & rear idler wheels, 3 lower bogie road wheels, continuous profiled rubber belt
 *     tagged with Mira's native 'track' role (live scrolling 3D chevron relief), and low-profile
 *     articulated outer grouser cleats.
 */
import * as T from 'three/webgpu'
import { mergeStatic } from '../skins/mergeStatic'

export interface CyberWheelMaterials {
  readonly steel: T.MeshStandardMaterial
  readonly frame: T.MeshStandardMaterial
  readonly darkAlloy: T.MeshStandardMaterial
  readonly accent: T.MeshStandardMaterial
  readonly tyre: T.MeshStandardMaterial
  readonly track: T.MeshStandardMaterial
}

export interface BuiltWheelCorner {
  /** Root mounted at the hub position (moves with suspension & turns with steering). */
  readonly root: T.Group
  /** Child that spins around X (for wheeled builds) or rocks with slope (for tracks). */
  readonly spinner: T.Group
  /** All geometries created directly for disposal. */
  readonly owned: T.BufferGeometry[]
  /** Optional mechanical track animation hooks. */
  readonly trackAnim?: {
    readonly rock: T.Group
    readonly sprocket: T.Object3D
    readonly cleats: T.InstancedMesh
    readonly cleatCount: number
    readonly belt: T.Mesh
    readonly path: readonly (readonly [y: number, z: number])[]
    readonly segLengths: readonly number[]
    readonly perimeter: number
  }
}

/** Revolve a 2D [x, r] profile around the X axis with smooth outward normals. */
function revolveX(profile: readonly (readonly [x: number, r: number])[], segments: number): T.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const n = profile.length
  for (let i = 0; i <= segments; i++) {
    const u = i / segments
    const a = u * Math.PI * 2
    const c = Math.cos(a), s = Math.sin(a)
    for (let j = 0; j < n; j++) {
      const [x, r] = profile[j]
      positions.push(x, r * c, r * s)
      uvs.push(j / (n - 1), u)
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < n - 1; j++) {
      const a = i * n + j
      const b = (i + 1) * n + j
      indices.push(a, b + 1, a + 1, a, b, b + 1)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

/** Build a stationary brake caliper tucked cleanly behind the spokes at the rear of the rotor. */
function addBrakeCaliper(parent: T.Group, radius: number, halfWidth: number, side: number, mats: CyberWheelMaterials, owned: T.BufferGeometry[]): void {
  const calR = radius * 0.36
  const calGeo = new T.BoxGeometry(halfWidth * 0.42, radius * 0.24, radius * 0.14)
  calGeo.translate(side * halfWidth * 0.18, calR * 0.28, calR * 0.88)
  owned.push(calGeo)
  const cal = new T.Mesh(calGeo, mats.accent)
  cal.castShadow = false
  cal.receiveShadow = true
  parent.add(cal)
}

/**
 * Config 0 (Standard 35" Cyberbeast) & Config 3 (Leviathan 6x6):
 * Rounded-sidewall tyre + 7-spoke dark-satin geometric Cyber aero rim + brake disc & caliper.
 */
export function buildAeroWheel(radius: number, halfWidth: number, side: number, mats: CyberWheelMaterials): BuiltWheelCorner {
  const root = new T.Group()
  const spinner = new T.Group()
  const owned: T.BufferGeometry[] = []
  const w = halfWidth
  const rimR = radius * 0.56

  // Rounded-sidewall realistic all-terrain tyre profile (11 stations -> soft shoulder + center groove).
  const tyreGeo = revolveX([
    [-w * 0.82, rimR * 0.98],
    [-w * 1.00, rimR + (radius - rimR) * 0.28],
    [-w * 1.04, rimR + (radius - rimR) * 0.62],
    [-w * 0.96, radius * 0.945],
    [-w * 0.78, radius * 0.996],
    [-w * 0.22, radius * 1.00],
    [0, radius * 0.988],
    [w * 0.22, radius * 1.00],
    [w * 0.78, radius * 0.996],
    [w * 0.96, radius * 0.945],
    [w * 1.04, rimR + (radius - rimR) * 0.62],
    [w * 1.00, rimR + (radius - rimR) * 0.28],
    [w * 0.82, rimR * 0.98],
  ], 24)
  owned.push(tyreGeo)
  const tyreMesh = new T.Mesh(tyreGeo, mats.tyre)
  tyreMesh.castShadow = tyreMesh.receiveShadow = true
  spinner.add(tyreMesh)

  // Deep stepped closed dark-satin alloy barrel + machined outer bead lip (#1280).
  // revolveX produces normal [-dr, +dx, 0]: inner visible barrel wall runs +X -> -X (dx < 0 -> inward),
  // outer wall runs -X -> +X (dx > 0 -> outward), closed at both ends so zero faces are culled.
  const outX = side * w * 0.80
  const inX = -side * w * 0.78
  const barrelProfile: [number, number][] = side > 0
    ? [
      [outX, rimR * 0.99], [outX * 0.92, rimR * 0.91], [outX * 0.45, rimR * 0.84],
      [inX, rimR * 0.88], [inX, rimR * 0.99], [inX * 0.95, rimR * 1.01],
      [outX * 0.94, rimR * 1.02], [outX, rimR * 0.99],
    ]
    : [
      [inX, rimR * 0.99], [inX, rimR * 0.88], [outX * 0.45, rimR * 0.84],
      [outX * 0.92, rimR * 0.91], [outX, rimR * 0.99], [outX * 0.94, rimR * 1.02],
      [inX * 0.95, rimR * 1.01], [inX, rimR * 0.99],
    ]
  const barrelGeo = revolveX(barrelProfile, 24)
  owned.push(barrelGeo)
  const barrelMesh = new T.Mesh(barrelGeo, mats.darkAlloy)
  barrelMesh.castShadow = barrelMesh.receiveShadow = true
  spinner.add(barrelMesh)

  // Solid hub backing plate closing the inner barrel from both outboard and under-body angles (#1280).
  const backGeo = new T.CylinderGeometry(rimR * 0.86, rimR * 0.86, w * 0.08, 24)
  backGeo.rotateZ(Math.PI / 2)
  backGeo.translate(side * w * 0.34, 0, 0)
  owned.push(backGeo)
  const backMesh = new T.Mesh(backGeo, mats.frame)
  backMesh.receiveShadow = true
  spinner.add(backMesh)

  // Thin machined brushed-steel outer rim ring for crisp specular catchlight.
  const lipGeo = new T.TorusGeometry(rimR * 0.95, radius * 0.014, 6, 24)
  lipGeo.rotateY(Math.PI / 2)
  lipGeo.translate(side * w * 0.82, 0, 0)
  owned.push(lipGeo)
  const lipMesh = new T.Mesh(lipGeo, mats.steel)
  lipMesh.receiveShadow = true
  spinner.add(lipMesh)

  // Ventilated brake rotor disc inside the wheel barrel.
  const rotorGeo = new T.CylinderGeometry(rimR * 0.70, rimR * 0.70, w * 0.14, 18)
  rotorGeo.rotateZ(Math.PI / 2)
  rotorGeo.translate(side * w * 0.12, 0, 0)
  owned.push(rotorGeo)
  const rotorMesh = new T.Mesh(rotorGeo, mats.steel)
  rotorMesh.receiveShadow = true
  spinner.add(rotorMesh)

  // 7 sculpted geometric Cyber aero spoke blades + inner bevelled hub cap.
  const spokeCount = 7
  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2
    const spoke = new T.BoxGeometry(w * 0.15, rimR * 0.76, rimR * 0.21)
    spoke.translate(0, rimR * 0.52, 0)
    spoke.rotateX(a)
    spoke.translate(side * w * 0.66, 0, 0)
    owned.push(spoke)
    const m = new T.Mesh(spoke, mats.darkAlloy)
    m.castShadow = m.receiveShadow = true
    spinner.add(m)

    // Subtle steel accent ridge along each aero blade.
    const rib = new T.BoxGeometry(w * 0.06, rimR * 0.58, rimR * 0.045)
    rib.translate(0, rimR * 0.55, 0)
    rib.rotateX(a)
    rib.translate(side * w * 0.74, 0, 0)
    owned.push(rib)
    const rm = new T.Mesh(rib, mats.steel)
    rm.receiveShadow = true
    spinner.add(rm)
  }

  // Hexagonal sculpted Cyber center hubcap + 6 lug nuts.
  const capGeo = new T.CylinderGeometry(rimR * 0.26, rimR * 0.30, w * 0.22, 6)
  capGeo.rotateZ(Math.PI / 2)
  capGeo.translate(side * w * 0.70, 0, 0)
  owned.push(capGeo)
  const capMesh = new T.Mesh(capGeo, mats.frame)
  capMesh.castShadow = capMesh.receiveShadow = true
  spinner.add(capMesh)

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6
    const lug = new T.CylinderGeometry(rimR * 0.036, rimR * 0.036, w * 0.14, 6)
    lug.rotateZ(Math.PI / 2)
    lug.translate(side * w * 0.74, Math.cos(a) * rimR * 0.20, Math.sin(a) * rimR * 0.20)
    owned.push(lug)
    spinner.add(new T.Mesh(lug, mats.steel))
  }

  mergeStatic(spinner, true)
  root.add(spinner)
  addBrakeCaliper(root, radius, w, side, mats, owned)
  return { root, spinner, owned }
}

/**
 * Config 1 (Behemoth) & Config 3 (Leviathan 6x6) fallback (Option A Hybrid):
 * Tall-sidewall wide off-road tyre carcass with a smooth crown for the unified procedural `tyre`
 * shader plus 16 staggered macro 3D outer-shoulder buttress lugs on the sidewall edge only,
 * mounted on a deep-dish 6-spoke beadlock wheel.
 */
export function buildBajaWheel(radius: number, halfWidth: number, side: number, mats: CyberWheelMaterials): BuiltWheelCorner {
  const root = new T.Group()
  const spinner = new T.Group()
  const owned: T.BufferGeometry[] = []
  const w = halfWidth * 1.14
  const rimR = radius * 0.49
  const baseR = radius

  // Beefy tall-sidewall off-road carcass (smooth crown, zero 3D crown tread lugs).
  const carcass = revolveX([
    [-w * 0.80, rimR * 0.98],
    [-w * 1.02, rimR + (baseR - rimR) * 0.32],
    [-w * 1.06, rimR + (baseR - rimR) * 0.66],
    [-w * 0.96, baseR * 0.965],
    [-w * 0.72, baseR],
    [w * 0.72, baseR],
    [w * 0.96, baseR * 0.965],
    [w * 1.06, rimR + (baseR - rimR) * 0.66],
    [w * 1.02, rimR + (baseR - rimR) * 0.32],
    [w * 0.80, rimR * 0.98],
  ], 24)
  owned.push(carcass)
  const carcassMesh = new T.Mesh(carcass, mats.tyre)
  carcassMesh.castShadow = carcassMesh.receiveShadow = true
  spinner.add(carcassMesh)

  // Option A Hybrid (PATTERN.md Rule 10): macro 3D outer-shoulder sidewall buttress lugs ONLY.
  const lugCount = 16
  const pitch = (Math.PI * 2 * baseR) / lugCount
  for (const sgn of [-1, 1]) {
    const half = sgn > 0 ? 0 : 0.5
    for (let i = 0; i < lugCount; i++) {
      const a = ((i + half) / lugCount) * Math.PI * 2
      const deep = baseR * (i % 2 === 0 ? 0.14 : 0.095)
      const shoulder = new T.BoxGeometry(0.028, deep, pitch * 0.42)
      shoulder.translate(sgn * w * 0.985, baseR * 0.955 - deep * 0.44, 0)
      shoulder.rotateX(a)
      owned.push(shoulder)
      const sm = new T.Mesh(shoulder, mats.tyre)
      sm.castShadow = sm.receiveShadow = true
      spinner.add(sm)
    }
  }

  // Deep-dish closed gunmetal alloy barrel + solid backing plate + 6 sculpted star spokes (#1280).
  const outX = side * w * 0.76
  const inX = -side * w * 0.76
  const dish = revolveX(side > 0
    ? [
      [outX, rimR * 1.02], [outX, rimR * 0.95], [outX * 0.25, rimR * 0.80],
      [inX, rimR * 0.86], [inX, rimR], [outX, rimR * 1.02],
    ]
    : [
      [inX, rimR], [inX, rimR * 0.86], [outX * 0.25, rimR * 0.80],
      [outX, rimR * 0.95], [outX, rimR * 1.02], [inX, rimR],
    ],
    24)
  owned.push(dish)
  const dishMesh = new T.Mesh(dish, mats.darkAlloy)
  dishMesh.castShadow = dishMesh.receiveShadow = true
  spinner.add(dishMesh)

  const dishBackGeo = new T.CylinderGeometry(rimR * 0.84, rimR * 0.84, w * 0.08, 24)
  dishBackGeo.rotateZ(Math.PI / 2)
  dishBackGeo.translate(side * w * 0.24, 0, 0)
  owned.push(dishBackGeo)
  const dishBackMesh = new T.Mesh(dishBackGeo, mats.frame)
  dishBackMesh.receiveShadow = true
  spinner.add(dishBackMesh)

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2
    const spoke = new T.BoxGeometry(w * 0.18, rimR * 0.78, rimR * 0.20)
    spoke.translate(0, rimR * 0.48, 0)
    spoke.rotateX(a)
    spoke.translate(side * w * 0.46, 0, 0)
    owned.push(spoke)
    spinner.add(new T.Mesh(spoke, mats.darkAlloy))
  }

  // Brushed stainless beadlock ring + 12 perimeter beadlock bolts.
  const ringGeo = new T.TorusGeometry(rimR * 0.94, radius * 0.028, 8, 24)
  ringGeo.rotateY(Math.PI / 2)
  ringGeo.translate(side * w * 0.79, 0, 0)
  owned.push(ringGeo)
  spinner.add(new T.Mesh(ringGeo, mats.steel))

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2
    const bolt = new T.CylinderGeometry(radius * 0.015, radius * 0.015, w * 0.08, 6)
    bolt.rotateZ(Math.PI / 2)
    bolt.translate(side * w * 0.83, Math.cos(a) * rimR * 0.94, Math.sin(a) * rimR * 0.94)
    owned.push(bolt)
    spinner.add(new T.Mesh(bolt, mats.frame))
  }

  // Central machined hub & brake rotor.
  const hubGeo = new T.CylinderGeometry(rimR * 0.26, rimR * 0.30, w * 0.32, 12)
  hubGeo.rotateZ(Math.PI / 2)
  hubGeo.translate(side * w * 0.56, 0, 0)
  owned.push(hubGeo)
  spinner.add(new T.Mesh(hubGeo, mats.steel))

  const rotorGeo = new T.CylinderGeometry(rimR * 0.70, rimR * 0.70, w * 0.14, 18)
  rotorGeo.rotateZ(Math.PI / 2)
  rotorGeo.translate(side * w * 0.08, 0, 0)
  owned.push(rotorGeo)
  spinner.add(new T.Mesh(rotorGeo, mats.steel))

  mergeStatic(spinner, true)
  root.add(spinner)
  addBrakeCaliper(root, radius, w, side, mats, owned)
  return { root, spinner, owned }
}

/**
 * Smooth closed loop around the triangular track pod (top drive sprocket, front/rear idlers, flat
 * ground-contact run at y = -radius). Ordered so positive distance moves the bottom run aft (+Z).
 */
function trackBeltLoop(radius: number): [number, number][] {
  const pts: [number, number][] = []
  const arc = (cy: number, cz: number, r: number, a0: number, a1: number, steps: number) => {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (a1 - a0) * (i / steps)
      pts.push([cy + Math.sin(a) * r, cz + Math.cos(a) * r])
    }
  }
  const topY = radius * 0.08, topR = radius * 0.35
  const endY = -radius * 0.72, endZ = radius * 0.92, endR = radius * 0.28
  // Top drive sprocket crest (angles around +Z -> +Y -> -Z)
  arc(topY, 0, topR, 0.45, Math.PI - 0.45, 5)
  // Front idler nose (-Z)
  arc(endY, -endZ, endR, Math.PI * 0.72, Math.PI * 1.5, 4)
  // Rear idler tail (+Z)
  arc(endY, endZ, endR, -Math.PI * 0.5, Math.PI * 0.28, 4)
  return pts
}

/** Build a continuous closed rubber track belt with proper (u, v) metres for showroom 'track' lugs. */
function trackBeltGeometry(loop: readonly (readonly [y: number, z: number])[], halfWidth: number, thickness: number): { geo: T.BufferGeometry; segLengths: number[]; perimeter: number } {
  const n = loop.length
  const segLengths: number[] = []
  let perimeter = 0
  for (let i = 0; i < n; i++) {
    const [y0, z0] = loop[i], [y1, z1] = loop[(i + 1) % n]
    const len = Math.hypot(y1 - y0, z1 - z0)
    segLengths.push(len)
    perimeter += len
  }
  // Outward normal at each loop point (loop runs counter-clockwise in (z, y)).
  const normals: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const [yp, zp] = loop[(i - 1 + n) % n]
    const [yn, zn] = loop[(i + 1) % n]
    const dy = yn - yp, dz = zn - zp
    const len = Math.hypot(dy, dz) || 1
    // Tangent is (dz, dy) in (z, y); outward normal for CCW loop is (ny = -dz/len, nz = dy/len) -> verify sign:
    // At top crest moving from +Z to -Z: dz < 0, dy = 0 -> ny = -dz/len > 0 (+Y upward!).
    normals.push([-dz / len, dy / len])
  }

  const pos: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const pushQuad = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number,
    dx: number, dy: number, dz: number, du: number, dv: number,
  ) => {
    const base = pos.length / 3
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz)
    uv.push(au, av, bu, bv, cu, cv, du, dv)
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  let dist = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const [y0, z0] = loop[i], [y1, z1] = loop[j]
    const [ny0, nz0] = normals[i], [ny1, nz1] = normals[j]
    const iy0 = y0 - ny0 * thickness, iz0 = z0 - nz0 * thickness
    const iy1 = y1 - ny1 * thickness, iz1 = z1 - nz1 * thickness
    const v0 = dist, v1 = dist + segLengths[i]
    dist = v1
    // Outer tread face (u = 0..1 across belt width, v = metres along belt for showroom 'track' chevron lugs)
    pushQuad(-halfWidth, y0, z0, 0, v0, halfWidth, y0, z0, 1, v0, halfWidth, y1, z1, 1, v1, -halfWidth, y1, z1, 0, v1)
    // Inner carcass face
    pushQuad(halfWidth, iy0, iz0, 1, v0, -halfWidth, iy0, iz0, 0, v0, -halfWidth, iy1, iz1, 0, v1, halfWidth, iy1, iz1, 1, v1)
    // +X edge face
    pushQuad(halfWidth, iy0, iz0, 0, v0, halfWidth, y0, z0, 0.1, v0, halfWidth, y1, z1, 0.1, v1, halfWidth, iy1, iz1, 0, v1)
    // -X edge face
    pushQuad(-halfWidth, y0, z0, 0.9, v0, -halfWidth, iy0, iz0, 1, v0, -halfWidth, iy1, iz1, 1, v1, -halfWidth, y1, z1, 0.9, v1)
  }

  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return { geo, segLengths, perimeter }
}

export function sampleTrackLoop(
  path: readonly (readonly [y: number, z: number])[],
  segLengths: readonly number[],
  perimeter: number,
  dist: number,
): { y: number; z: number; angle: number } {
  if (path.length === 0) return { y: 0, z: 0, angle: 0 }
  if (!Number.isFinite(perimeter) || !(perimeter > 1e-6)) return { y: path[0][0], z: path[0][1], angle: 0 }
  const safeDist = Number.isFinite(dist) ? dist : 0
  let d = ((safeDist % perimeter) + perimeter) % perimeter
  for (let i = 0; i < path.length; i++) {
    const len = segLengths[i]
    if (d <= len || i === path.length - 1) {
      const t = len > 1e-6 ? d / len : 0
      const [y0, z0] = path[i]
      const [y1, z1] = path[(i + 1) % path.length]
      return { y: y0 + (y1 - y0) * t, z: z0 + (z1 - z0) * t, angle: Math.atan2(y1 - y0, z1 - z0) }
    }
    d -= len
  }
  return { y: path[0][0], z: path[0][1], angle: 0 }
}

/**
 * Config 2 (Tracks):
 * Mechanical triangular rubber-track drive pod: A-frame steel carrier, twin angled coilover struts,
 * rotating toothed top drive sprocket, front/rear idlers, 3 lower bogie road wheels, continuous
 * 'track' belt with live scrolling chevron tread, and 14 low-profile outer grouser cleats.
 */
export function buildTrackPod(radius: number, halfWidth: number, side: number, mats: CyberWheelMaterials): BuiltWheelCorner {
  const root = new T.Group()
  const rock = new T.Group()
  const owned: T.BufferGeometry[] = []
  const w = halfWidth * 1.24
  const r = radius

  // 1. Continuous smooth profiled rubber track belt (showroom 'track' role -> live scrolling chevron relief).
  const loop = trackBeltLoop(r)
  const { geo: beltGeo, segLengths, perimeter } = trackBeltGeometry(loop, w, r * 0.085)
  owned.push(beltGeo)
  const belt = new T.Mesh(beltGeo, mats.track)
  belt.castShadow = belt.receiveShadow = true
  belt.userData.trackScroll = 0
  rock.add(belt)

  // 2. Mechanical steel A-frame suspension carrier + idlers + 3 lower bogie road wheels (merged static).
  const carrier = new T.Group()
  const endY = -r * 0.72, endZ = r * 0.92, endR = r * 0.20
  const topY = r * 0.08

  // Lower longitudinal main slide beam & angled A-frame arms (both inner and outer faces).
  for (const s of [-1, 1]) {
    const fx = s * w * 0.56
    const beam = new T.BoxGeometry(w * 0.16, r * 0.16, endZ * 1.85)
    beam.translate(fx, endY + r * 0.12, 0)
    owned.push(beam)
    carrier.add(new T.Mesh(beam, mats.frame))

    // Front & rear diagonal A-frame truss arms from top hub down to idler forks
    for (const dir of [-1, 1]) {
      const dz = dir * endZ * 0.82
      const dy = endY - topY + r * 0.12
      const len = Math.hypot(dz, dy)
      const arm = new T.BoxGeometry(w * 0.13, r * 0.13, len)
      arm.rotateX(-Math.atan2(dy, dz))
      arm.translate(fx, (topY + endY + r * 0.12) * 0.5, dz * 0.5)
      owned.push(arm)
      carrier.add(new T.Mesh(arm, mats.frame))
    }
  }

  // Twin angled chrome + accent anti-rotation coilover struts inside the A-frame triangle.
  for (const dir of [-1, 1]) {
    const strut = new T.CylinderGeometry(r * 0.048, r * 0.048, r * 0.62, 10)
    strut.rotateX(dir * 0.58)
    strut.translate(side * w * 0.20, -r * 0.30, dir * r * 0.34)
    owned.push(strut)
    carrier.add(new T.Mesh(strut, mats.steel))

    const spring = new T.CylinderGeometry(r * 0.072, r * 0.072, r * 0.32, 10)
    spring.rotateX(dir * 0.58)
    spring.translate(side * w * 0.20, -r * 0.24, dir * r * 0.28)
    owned.push(spring)
    carrier.add(new T.Mesh(spring, mats.accent))
  }

  // Front & rear beveled idler wheels.
  for (const dir of [-1, 1]) {
    const idlerTire = new T.CylinderGeometry(endR, endR, w * 1.56, 14)
    idlerTire.rotateZ(Math.PI / 2)
    idlerTire.translate(0, endY, dir * endZ)
    owned.push(idlerTire)
    carrier.add(new T.Mesh(idlerTire, mats.darkAlloy))

    const idlerCap = new T.CylinderGeometry(endR * 0.56, endR * 0.56, w * 1.72, 10)
    idlerCap.rotateZ(Math.PI / 2)
    idlerCap.translate(0, endY, dir * endZ)
    owned.push(idlerCap)
    carrier.add(new T.Mesh(idlerCap, mats.steel))
  }

  // 3 lower bogie road wheels running along the ground-contact span.
  for (const bz of [-r * 0.44, 0, r * 0.44]) {
    const bogieR = r * 0.19
    const bogie = new T.CylinderGeometry(bogieR, bogieR, w * 1.50, 12)
    bogie.rotateZ(Math.PI / 2)
    bogie.translate(0, -r * 0.73, bz)
    owned.push(bogie)
    carrier.add(new T.Mesh(bogie, mats.darkAlloy))

    const hub = new T.CylinderGeometry(bogieR * 0.50, bogieR * 0.50, w * 1.66, 8)
    hub.rotateZ(Math.PI / 2)
    hub.translate(0, -r * 0.73, bz)
    owned.push(hub)
    carrier.add(new T.Mesh(hub, mats.steel))
  }

  mergeStatic(carrier, true)
  carrier.traverse(o => { if (o instanceof T.Mesh) o.receiveShadow = true })
  rock.add(carrier)

  // 3. Rotating toothed top drive sprocket (spins smoothly with wheel speed).
  const sprocket = new T.Group()
  sprocket.position.set(0, topY, 0)
  const spR = r * 0.27
  const spBody = new T.CylinderGeometry(spR, spR, w * 1.38, 12)
  spBody.rotateZ(Math.PI / 2)
  owned.push(spBody)
  sprocket.add(new T.Mesh(spBody, mats.darkAlloy))

  const spHub = new T.CylinderGeometry(spR * 0.48, spR * 0.52, w * 1.72, 6)
  spHub.rotateZ(Math.PI / 2)
  owned.push(spHub)
  sprocket.add(new T.Mesh(spHub, mats.steel))

  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2
    const tooth = new T.BoxGeometry(w * 1.46, r * 0.08, r * 0.055)
    tooth.translate(0, spR * 0.98, 0)
    tooth.rotateX(a)
    owned.push(tooth)
    sprocket.add(new T.Mesh(tooth, mats.steel))
  }
  mergeStatic(sprocket, true)
  sprocket.traverse(o => { if (o instanceof T.Mesh) o.receiveShadow = true })
  rock.add(sprocket)

  // 4. 14 low-profile molded outer rubber grouser cleats in one InstancedMesh (cuts 52 draws).
  const cleatCount = 14
  const cleatGeo = new T.BoxGeometry(w * 1.94, r * 0.042, r * 0.09)
  owned.push(cleatGeo)
  const cleats = new T.InstancedMesh(cleatGeo, mats.tyre, cleatCount)
  cleats.castShadow = cleats.receiveShadow = true
  const dummy = new T.Object3D()
  for (let i = 0; i < cleatCount; i++) {
    const sample = sampleTrackLoop(loop, segLengths, perimeter, (i / cleatCount) * perimeter)
    dummy.position.set(0, sample.y, sample.z)
    dummy.rotation.set(-sample.angle, 0, 0)
    dummy.updateMatrix()
    cleats.setMatrixAt(i, dummy.matrix)
  }
  cleats.instanceMatrix.needsUpdate = true
  rock.add(cleats)

  root.add(rock)
  return {
    root,
    spinner: rock,
    owned,
    trackAnim: { rock, sprocket, cleats, cleatCount, belt, path: loop, segLengths, perimeter },
  }
}
