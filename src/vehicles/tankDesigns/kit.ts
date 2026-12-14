/**
 * Modelling kit for the next-gen tank design studies.
 *
 * Everything is procedural so a chosen design can be refined by editing numbers. The styling
 * follows the owner's Mira buggy and jet renders: candy paint over smooth lofted bodies,
 * black glass with a chrome surround, chrome rimmed openings and exposed chrome running gear.
 * Convention: -Z is forward, +Y is up, the ground is y = 0, units are metres.
 */
import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { Fn, If, dot, normalView, positionViewDirection, sin, time } from 'three/tsl'
import { abs, float, fract, max, min, mix, normalLocal, oneMinus, positionLocal, uniform, vec3 } from 'three/tsl'
import { fadeGlowWithWater } from '../../world/water/glowSight'

export interface Mats { paint: THREE.Material; accent: THREE.Material; chrome: THREE.Material; tail: THREE.Material; glass: THREE.Material; rubber: THREE.Material; dark: THREE.Material; glow: THREE.Material; /** Body colour, shared by every skin() of one design so a swatch can repaint it. */ paintU: { value: THREE.Color }; /** Headlamp brightness: 1 lit, about 0.3 for an unlit lens. */ lampU: { value: number }; /** Second colour: stripes, ribs, springs, rim rings and the force field. */ accentU: { value: THREE.Color }; /** Force field canopy, in the accent colour. */ field: THREE.Material }

/** Body paint for parts that are not part of a blended body (separate fenders), on the shared colour. */
function loosePaint(paintU: unknown, metalness = .15) {
  const mat = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, roughness: .36, metalness, clearcoat: .5, clearcoatRoughness: .15 })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mat.colorNode = paintU as any
  return mat
}

/**
 * Force field canopy: bright at the rim, nearly clear face on, with thin bands drifting along it.
 * A stand-in for the shared `canopy` role (src/vehicles/PATTERN.md rule 2) until that lands.
 */
function forceField(tint: unknown) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type N = any
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false })
  mat.fog = false
  const rim: N = float(1).sub(abs(dot(normalView, positionViewDirection))).pow(2.2).toVar()
  const b1: N = sin(positionLocal.z.mul(9).add(positionLocal.y.mul(4)).sub(time.mul(1.6))).mul(.5).add(.5).toVar()
  const b2: N = b1.mul(b1).toVar(), b4: N = b2.mul(b2).toVar()
  const bands: N = b4.mul(b4).mul(b2)
  const glow: N = rim.mul(1.2).add(bands.mul(rim.add(.25)).mul(.4)).add(.09).toVar()
  mat.colorNode = (tint as N).mul(glow).mul(.8); mat.opacityNode = glow.clamp(0, 1)
  // Unfogged: dims with the water as the hull does (issue 501).
  return fadeGlowWithWater(mat, 'additive')
}

export function makeMats(color: number, accent = 0xff5a12): Mats {
  const side = THREE.DoubleSide, paintU = uniform(new THREE.Color(color)), accentU = uniform(new THREE.Color(accent))
  return {
    paint: loosePaint(paintU),
    accent: loosePaint(accentU, .5), accentU, field: forceField(accentU),
    // Bright metal: the owner wants the buggy's shiny rims and fittings.
    chrome: new THREE.MeshStandardMaterial({ color: 0xe6e9ee, metalness: 1, roughness: .1, side }),
    paintU, lampU: uniform(1),
    glass: new THREE.MeshPhysicalMaterial({ color: 0x020305, metalness: .3, roughness: .04, clearcoat: 1, clearcoatRoughness: 0, side }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x0b0b0c, metalness: 0, roughness: .82, side }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1a1c20, metalness: .8, roughness: .42, side }),
    glow: new THREE.MeshBasicMaterial({ color: 0xfff4d6 }),
    tail: new THREE.MeshBasicMaterial({ color: 0xff2a1a }),
  }
}

/**
 * Mesh density for everything built while it is set. 1 is the full study. `withDetail(.35, build)`
 * rebuilds a design near the game's triangle budget (src/vehicles/PATTERN.md rule 4), so a shape can
 * be judged at the detail it would ship with. Below 1 the tread lugs and wheel holes are left out,
 * because in the game those become shading.
 */
let detail = 1
export function withDetail<T>(level: number, build: () => T): T { const was = detail; detail = level; try { return build() } finally { detail = was } }
const dense = (n: number, least: number) => detail >= 1 ? n : Math.max(least, Math.round(n * detail))

/** One cross-section of a loft: [z, halfWidth, top, bottom, centreY, exponent = 2.4, centreX = 0]. */
export type Station = number[]

const cr = (a: number, b: number, c: number, d: number, t: number) =>
  .5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t)

/**
 * A smooth body lofted through superellipse cross-sections along Z. A higher exponent gives a
 * squarer section. Stations are joined with Catmull-Rom curves, so a handful describes a hull.
 */
/** Reshapes a loft point: takes (x, y, z) and returns the moved [x, y]. */
export type Sculpt = (x: number, y: number, z: number) => [number, number]
/** Apply several sculpts in order. */
export const sculpts = (...fs: Sculpt[]): Sculpt => (x, y, z) => { for (const f of fs) [x, y] = f(x, y, z); return [x, y] }
/** Press a scoop into both flanks, like the buggy's side intakes. */
export const scoop = (cz: number, cy: number, rz: number, ry: number, depth: number): Sculpt => (x, y, z) =>
  [x - Math.sign(x) * depth * bell((z - cz) / rz) * bell((y - cy) / ry) * THREE.MathUtils.clamp((Math.abs(x) - .5) / .5, 0, 1), y]
/** Raise a dome on the upper surface: a hood bulge or a roof blister. */
export const dome = (cz: number, rz: number, rx: number, h: number, above: number, cx = 0): Sculpt => (x, y, z) =>
  [x, y > above ? y + h * bell((z - cz) / rz) * bell((x - cx) / rx) : y]
/** Pinch the body in plan, for a waist between the pods. */
export const waist = (cz: number, rz: number, k: number): Sculpt => (x, y, z) => [x * (1 - k * bell((z - cz) / rz)), y]
/** Lean the sides inward above a belt line. */
export const tumble = (belt: number, k: number): Sculpt => (x, y) => [y > belt ? x * (1 - k * Math.min(1, (y - belt) / .4)) : x, y]

const _rodUp = new THREE.Vector3(0, 1, 0)
const _rodDir = new THREE.Vector3()
const _podX = new THREE.Vector3(1, 0, 0)
const _podY = new THREE.Vector3()
const _podZ = new THREE.Vector3()
const _podM = new THREE.Matrix4()
const _podR = new THREE.Matrix4()

export function loftGeometry(stations: Station[], spans0 = 9, segs0 = 44, sculpt?: Sculpt): THREE.BufferGeometry {
  const spans = dense(spans0, 2), segs = dense(segs0, 10)
  const full = stations.map(s => [s[0], s[1], s[2], s[3], s[4] ?? 0, s[5] ?? 2.4, s[6] ?? 0])
  const rings: number[][] = []
  for (let i = 0; i < full.length - 1; i++) {
    const p0 = full[Math.max(0, i - 1)], p1 = full[i], p2 = full[i + 1], p3 = full[Math.min(full.length - 1, i + 2)]
    for (let k = 0; k < spans; k++) {
      const t = k / spans
      rings.push([
        cr(p0[0], p1[0], p2[0], p3[0], t),
        cr(p0[1], p1[1], p2[1], p3[1], t),
        cr(p0[2], p1[2], p2[2], p3[2], t),
        cr(p0[3], p1[3], p2[3], p3[3], t),
        cr(p0[4], p1[4], p2[4], p3[4], t),
        cr(p0[5], p1[5], p2[5], p3[5], t),
        cr(p0[6], p1[6], p2[6], p3[6], t),
      ])
    }
  }
  rings.push(full[full.length - 1])
  const ringCount = rings.length
  const absCos = new Float64Array(segs), absSin = new Float64Array(segs)
  const sgnCos = new Int8Array(segs), sgnSin = new Int8Array(segs)
  const step = Math.PI * 2 / segs
  for (let j = 0; j < segs; j++) {
    const a = j * step, c = Math.cos(a), s = Math.sin(a)
    absCos[j] = Math.abs(c); absSin[j] = Math.abs(s)
    sgnCos[j] = c > 0 ? 1 : c < 0 ? -1 : 0
    sgnSin[j] = s > 0 ? 1 : s < 0 ? -1 : 0
  }
  const vertCount = ringCount * segs + 2
  const pos = new Float32Array(vertCount * 3)
  let pOff = 0
  for (let i = 0; i < ringCount; i++) {
    const r = rings[i]
    const z = r[0], w = Math.max(r[1], .002), top = Math.max(r[2], .002), bot = Math.max(r[3], 0), cy = r[4], e = 2 / Math.max(r[5], 1.2), cx = r[6]
    for (let j = 0; j < segs; j++) {
      const ss = sgnSin[j]
      let x = cx + w * sgnCos[j] * absCos[j] ** e, y = cy + (ss >= 0 ? top : bot) * ss * absSin[j] ** e
      if (sculpt) [x, y] = sculpt(x, y, z)
      pos[pOff++] = x; pos[pOff++] = y; pos[pOff++] = z
    }
  }
  const idxCount = ((ringCount - 1) * segs * 6) + (2 * segs * 3)
  const idx = vertCount > 65535 ? new Uint32Array(idxCount) : new Uint16Array(idxCount)
  let iOff = 0
  for (let i = 0; i < ringCount - 1; i++) {
    const row = i * segs
    for (let j = 0; j < segs; j++) {
      const a = row + j, b = row + (j + 1 === segs ? 0 : j + 1), c = a + segs, d = b + segs
      idx[iOff++] = a; idx[iOff++] = c; idx[iOff++] = b
      idx[iOff++] = b; idx[iOff++] = c; idx[iOff++] = d
    }
  }
  // Close both ends with a fan so a blunt end (an exhaust, a tail) is not open.
  const end0 = 0, end1 = ringCount - 1
  for (let eIdx = 0; eIdx < 2; eIdx++) {
    const end = eIdx === 0 ? end0 : end1
    const r = rings[end], centre = pOff / 3
    pos[pOff++] = r[6]; pos[pOff++] = r[4] + (Math.max(r[2], .002) - Math.max(r[3], 0)) / 2; pos[pOff++] = r[0]
    const row = end * segs
    for (let j = 0; j < segs; j++) {
      idx[iOff++] = centre; idx[iOff++] = row + j; idx[iOff++] = row + (j + 1 === segs ? 0 : j + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals()
  return g
}

const shadow = <T extends THREE.Object3D>(o: T, cast = true) => {
  o.traverse(c => {
    if (c instanceof THREE.Mesh) {
      const mat = c.material as THREE.Material
      c.castShadow = cast && !mat.transparent && !c.userData.noShadowCast
      c.receiveShadow = true
    }
  })
  return o
}

export const blob = (mat: THREE.Material, stations: Station[], spans = 9, segs = 44, sculpt?: Sculpt) => shadow(new THREE.Mesh(loftGeometry(stations, spans, segs, sculpt), mat))

/** Rounded block centred on the origin: bumpers, skid plates, racks, crates. */
export const slab = (mat: THREE.Material, w: number, h: number, d: number, n = 6) => blob(mat, [[-d / 2, w / 2, h / 2, h / 2, 0, n], [d / 2, w / 2, h / 2, h / 2, 0, n]], 1, 36)

/** Bent tube through a list of [x, y, z] points: roll bars, bull bars, rails. */
export function tube(mat: THREE.Material, points: number[][], r: number) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', .12)
  return shadow(new THREE.Mesh(new THREE.TubeGeometry(curve, points.length * 10, r, 12), mat))
}

/** Black glass canopy with the thin chrome surround both reference vehicles have. */
export function canopy(m: Mats, stations: Station[], rim = .06) {
  const g = new THREE.Group()
  g.add(blob(m.glass, stations))
  g.add(blob(m.chrome, stations.map(s => [s[0], s[1] + rim, Math.max(s[2] * .3, .05), s[3] ?? 0, s[4] ?? 0, s[5] ?? 2.4, s[6] ?? 0])))
  return g
}

/** A chrome ringed opening facing +Z: intake, exhaust or lamp. sides = 3 gives the buggy's triangular vents. */
export function port(m: Mats, rx: number, ry: number, tube = .035, fill: THREE.Material = m.dark, sides = 48) {
  const g = new THREE.Group()
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1, tube / Math.min(rx, ry), 12, sides), m.chrome); ring.scale.set(rx, ry, Math.min(rx, ry)); g.add(ring)
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1, sides), fill); disc.scale.set(rx, ry, 1); disc.position.z = -.01; g.add(disc)
  return shadow(g, false)
}

/** Tapered rod between two points: stub axles, suspension arms, struts. */
export function rod(mat: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, ra: number, rb = ra) {
  _rodDir.subVectors(b, a)
  const len = _rodDir.length()
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, len, 24), mat)
  mesh.position.copy(a).addScaledVector(_rodDir, .5)
  if (len > 0) _rodDir.multiplyScalar(1 / len)
  mesh.quaternion.setFromUnitVectors(_rodUp, _rodDir)
  return shadow(mesh)
}

/** Vertical fin with a chrome tip, like the jet's winglets. Root at the origin, chord along Z. */
export function fin(m: Mats, height: number, chord: number, sweep: number, thick = .05) {
  const g = new THREE.Group(), c = chord / 2
  // Lofted along its height; the wrapper below stands it up.
  const st = (z: number, k: number): Station => [z, thick * k, c * k, c * k, -sweep * z / height]
  const blade = blob(m.paint, [st(0, 1), st(height * .45, .86), st(height * .86, .62)], 6, 28)
  const tip = blob(m.chrome, [st(height * .86, .64), st(height * .95, .5), st(height, .2)], 5, 28)
  g.add(blade, tip); g.rotation.x = -Math.PI / 2
  const out = new THREE.Group(); out.add(g); return out
}

export interface Circle { z: number; y: number; r: number }

/** Support hull of a belt stretched round a set of wheels, sampled 900 times with cumulative arc length. */
function rawBeltHull(circles: Circle[]) {
  const N = 900
  const rawZ = new Float64Array(N), rawY = new Float64Array(N)
  const step = Math.PI * 2 / N
  for (let k = 0; k < N; k++) {
    const a = k * step, dz = Math.cos(a), dy = Math.sin(a)
    let best = circles[0], score = -Infinity
    for (let c = 0; c < circles.length; c++) {
      const ci = circles[c], s = ci.z * dz + ci.y * dy + ci.r
      if (s > score) { score = s; best = ci }
    }
    rawZ[k] = best.z + best.r * dz
    rawY[k] = best.y + best.r * dy
  }
  const len = new Float64Array(N + 1)
  for (let k = 0; k < N; k++) {
    const nk = k + 1 === N ? 0 : k + 1
    len[k + 1] = len[k] + Math.hypot(rawZ[nk] - rawZ[k], rawY[nk] - rawY[k])
  }
  return { rawZ, rawY, len, total: len[N] }
}

/** Resample a support hull to n evenly spaced points with outward unit normals. */
function resampleBelt(hull: ReturnType<typeof rawBeltHull>, n: number) {
  const { rawZ, rawY, len, total } = hull
  const N = rawZ.length
  const pts: { z: number; y: number; nz: number; ny: number }[] = new Array(n)
  let k = 0
  for (let i = 0; i < n; i++) {
    const target = i / n * total
    while (k + 1 < N && len[k + 1] < target) k++
    const nk = k + 1 === N ? 0 : k + 1
    const t = (target - len[k]) / Math.max(1e-9, len[k + 1] - len[k])
    pts[i] = { z: rawZ[k] + (rawZ[nk] - rawZ[k]) * t, y: rawY[k] + (rawY[nk] - rawY[k]) * t, nz: 0, ny: 0 }
  }
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n], tz = b.z - a.z, ty = b.y - a.y, l = Math.hypot(tz, ty)
    pts[i].nz = ty / l; pts[i].ny = -tz / l
  }
  return pts
}

function strip(a: THREE.Vector3[], b: THREE.Vector3[]) {
  const n = a.length
  const pos = new Float32Array(n * 6)
  const idx = n * 2 > 65535 ? new Uint32Array(n * 6) : new Uint16Array(n * 6)
  for (let i = 0; i < n; i++) {
    const p = i * 6
    pos[p] = a[i].x; pos[p + 1] = a[i].y; pos[p + 2] = a[i].z
    pos[p + 3] = b[i].x; pos[p + 4] = b[i].y; pos[p + 5] = b[i].z
    const j = (i + 1 === n ? 0 : i + 1) * 2, i2 = i * 2
    idx[p] = i2; idx[p + 1] = j; idx[p + 2] = i2 + 1
    idx[p + 3] = i2 + 1; idx[p + 4] = j; idx[p + 5] = j + 1
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals()
  return g
}

/** Dished chrome wheel with the buggy rim's ring of dark holes. Axle along X. */
export function wheel(m: Mats, r: number, hw: number) {
  const g = new THREE.Group(), v = (x: number, y: number) => new THREE.Vector2(x, y)
  const half = [v(0, hw + .04), v(r * .2, hw + .04), v(r * .3, hw - .02), v(r * .7, hw - .07), v(r * .86, hw - .01), v(r, hw - .03)]
  const profile = [...half, ...half.map(p => v(p.x, -p.y)).reverse()]
  const body = new THREE.Mesh(new THREE.LatheGeometry(profile, dense(36, 12)), m.chrome); body.rotation.z = Math.PI / 2; g.add(body)
  const hole = new THREE.CylinderGeometry(r * .115, r * .115, .02, 16); hole.rotateZ(Math.PI / 2)
  if (detail >= 1) for (const side of [-1, 1]) for (let i = 0; i < 5; i++) {
    const a = i / 5 * Math.PI * 2, mesh = new THREE.Mesh(hole, m.rubber)
    mesh.userData.noShadowCast = true
    mesh.position.set(side * (hw - .045), Math.sin(a) * r * .5, Math.cos(a) * r * .5); g.add(mesh)
  }
  // The buggy's motor ring: an accent hoop where rim meets tyre, on the outer face.
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r * .88, .028, 6, dense(32, 14)), m.accent); ring.rotation.y = Math.PI / 2; ring.position.x = hw - .02; ring.userData.noShadowCast = true; g.add(ring)
  return g
}

/**
 * One track unit: a rubber belt round chrome wheels, with chevron lugs that echo the buggy's
 * swept tyre tread. Local origin is the ground under the pod centre, X is the axle direction.
 */
export function trackPod(m: Mats, circles: Circle[], width: number, lugEvery = 3) {
  const g = new THREE.Group(), thick = .07, hw = width / 2
  const hull = rawBeltHull(circles)
  const n = Math.max(48, Math.round(hull.total / (detail >= 1 ? .07 : .14) / lugEvery) * lugEvery), pts = resampleBelt(hull, n)
  const P = (x: number, off: number) => pts.map(p => new THREE.Vector3(x, p.y - p.ny * off, p.z - p.nz * off))
  const oL = P(-hw, 0), oR = P(hw, 0), iL = P(-hw, thick), iR = P(hw, thick)
  g.add(new THREE.Mesh(mergeGeometries([strip(oL, oR), strip(iL, iR), strip(oL, iL), strip(oR, iR)])!, m.rubber))
  // Chevron lugs: two half width blocks per station, toed in opposite ways.
  if (detail >= 1) {
    const lugH = .055, count = n / lugEvery, lugs = new THREE.InstancedMesh(new THREE.BoxGeometry(hw * 1.06, lugH, .1), m.rubber, count * 2)
    for (let i = 0; i < count; i++) {
      const p = pts[i * lugEvery]
      _podY.set(0, p.ny, p.nz)
      _podZ.crossVectors(_podX, _podY)
      for (let s = 0; s < 2; s++) {
        const side = s === 0 ? -1 : 1
        _podM.makeBasis(_podX, _podY, _podZ).multiply(_podR.makeRotationY(side * .42))
        _podM.setPosition(side * hw * .5, p.y + p.ny * lugH * .45, p.z + p.nz * lugH * .45)
        lugs.setMatrixAt(i * 2 + s, _podM)
      }
    }
    lugs.instanceMatrix.needsUpdate = true
    g.add(lugs)
  }
  // Dark core so the pod is solid between the wheels.
  const shape = new THREE.Shape(); pts.forEach((p, i) => { const z = p.z - p.nz * (thick + .05), y = p.y - p.ny * (thick + .05); if (i) shape.lineTo(z, y); else shape.moveTo(z, y) })
  const coreDepth = width * .62, core = new THREE.ExtrudeGeometry(shape, { depth: coreDepth, bevelEnabled: false }); core.translate(0, 0, -coreDepth / 2); core.rotateY(-Math.PI / 2)
  g.add(new THREE.Mesh(core, m.dark))
  for (const c of circles) { const w = wheel(m, c.r - thick - .005, hw + .025); w.position.set(0, c.y, c.z); g.add(w) }
  return shadow(g)
}

/** Add a mirrored copy across the centreline. */
export function mirrored(parent: THREE.Object3D, part: THREE.Object3D) {
  const wrap = new THREE.Group(); wrap.add(part.clone()); wrap.scale.x = -1
  parent.add(part, wrap)
}

export const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
export const at = <T extends THREE.Object3D>(o: T, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => { o.position.set(x, y, z); o.rotation.set(rx, ry, rz); return o }

// ---------------------------------------------------------------------------------------------
// Blended bodies. One closed surface per vehicle, so hull, cabin and fenders are a single
// sculpted shape rather than parts stuck together. The surface is a rim curve in plan (half
// width W at each z) with a top and a bottom skin hung from it:
//   y = C(x, z) + T(x, z) * r     on top        r = (1 - |x / W|^p)^(1/p) rounds the rim
//   y = C(x, z) - B(x, z) * r     underneath
// C lifts the rim (arches over the pods), T and B are thickness above and below it.
// ---------------------------------------------------------------------------------------------

export const bell = (u: number) => Math.exp(-u * u)
/** Smooth step from 0 at a to 1 at b. */
export const sm = (v: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Flat topped bump: 1 at the centre, falling off round |u| = 1. Higher k is boxier. */
export const hump = (u: number, k = 6) => 1 / (1 + Math.abs(u) ** k)
/** Rounded end profile for |u| in 0..1. */
export const plan = (u: number, q = 4) => Math.max(0, 1 - Math.min(1, Math.abs(u)) ** q) ** (1 / q)

export interface BodySpec { z0: number; z1: number; W(z: number): number; C(x: number, z: number): number; T(x: number, z: number): number; B(x: number, z: number): number; rim?: number; rings?: number; segs?: number }

export function bodyGeometry(b: BodySpec): THREE.BufferGeometry {
  const rings = dense(b.rings ?? 120, 24), segs = dense(b.segs ?? 160, 40), p = b.rim ?? 5
  const uTab = new Float64Array(segs), rTab = new Float64Array(segs), topTab = new Uint8Array(segs)
  const invP = 1 / p, step = Math.PI * 2 / segs
  for (let j = 0; j < segs; j++) {
    const a = j * step, u = Math.cos(a)
    uTab[j] = u
    rTab[j] = Math.max(0, 1 - Math.abs(u) ** p) ** invP
    topTab[j] = Math.sin(a) >= 0 ? 1 : 0
  }
  const vertCount = (rings + 1) * segs
  const pos = new Float32Array(vertCount * 3)
  let pOff = 0
  const dz = b.z1 - b.z0
  for (let i = 0; i <= rings; i++) {
    // Cosine spacing puts more rings where the nose and tail curve in.
    const z = b.z0 + dz * (.5 - .5 * Math.cos(Math.PI * i / rings)), W = Math.max(.004, b.W(z))
    for (let j = 0; j < segs; j++) {
      const x = W * uTab[j], r = rTab[j]
      pos[pOff++] = x
      pos[pOff++] = b.C(x, z) + (topTab[j] ? b.T(x, z) : -b.B(x, z)) * r
      pos[pOff++] = z
    }
  }
  // Wound so normals point outward: skin() tells the underside from the top by normal.
  const idx = vertCount > 65535 ? new Uint32Array(rings * segs * 6) : new Uint16Array(rings * segs * 6)
  let iOff = 0
  for (let i = 0; i < rings; i++) {
    const row = i * segs
    for (let j = 0; j < segs; j++) {
      const a = row + j, c = row + (j + 1 === segs ? 0 : j + 1), d = a + segs, e = c + segs
      idx[iOff++] = a; idx[iOff++] = c; idx[iOff++] = d
      idx[iOff++] = c; idx[iOff++] = e; idx[iOff++] = d
    }
  }
  const g = new THREE.BufferGeometry()
  const idxAttr = new THREE.BufferAttribute(idx, 1)
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idxAttr); g.computeVertexNormals()
  const top = (Math.floor(rings / 2) * segs + Math.floor(segs / 4)) * 3 + 1
  if (g.getAttribute('normal').array[top] < 0) {
    for (let k = 0; k < idx.length; k += 3) {
      const tmp = idx[k + 1]; idx[k + 1] = idx[k + 2]; idx[k + 2] = tmp
    }
    idxAttr.needsUpdate = true
    g.computeVertexNormals()
  }
  return g
}

/** A rectangular region of glazing or solar cells cut into the skin. x is |x|. Omitted bounds are open. */
export interface Pane { kind: 'glass' | 'solar' | 'dark' | 'tail'; z: [number, number]; y: [number, number]; x?: [number, number]; pitchZ?: number; pitchX?: number; gap?: number }
/** A round mark at [|x|, y, z]: porthole, lamp, intake. */
export interface Spot { kind: 'glass' | 'glow' | 'tail' | 'dark'; at: [number, number, number]; r: number; /** Stretch along the vehicle: 2 makes an oval twice as long as it is tall. */ long?: number }
/** A stripe along the vehicle in the accent colour, between two distances from the centreline, on upper surfaces. */
export interface Band { x: [number, number] }
/** A hoop round the body at z, half width w. */
export interface Stripe { z: number; w: number; color: number }
/**
 * A round lamp seen along the vehicle's length: a disc at [|x|, y] projected onto whatever skin
 * lies between z[0] and z[1], so it lands on the nose or tail wall without knowing its exact shape.
 */
export interface Lamp { kind: 'head' | 'tail'; x: number; y: number; r: number; z: [number, number] }
export interface Livery { bands?: Band[]; lamps?: Lamp[]; lower: number; lowerMetal?: number; lowerRough?: number; glass?: number; panes?: Pane[]; spots?: Spot[]; stripes?: Stripe[] }

/**
 * Material for a blended body. Everything is decided per pixel from position and normal, so
 * windows, stripes and the underside are crisp and flush with no textures and no extra geometry.
 */
export function skin(m: Mats, l: Livery) {
  // Shader graph nodes: the TSL types are too loose to be worth threading through.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type N = any
  const p = positionLocal, ax = abs(p.x), e = .006, inv2e = 1 / (2 * e)
  const hermite = (v: N, lo: number, invSpan: number): THREE.Node<'float'> => {
    const t = v.sub(lo).mul(invSpan).clamp(0, 1).toVar()
    return t.mul(t).mul(float(3).sub(t.mul(2)))
  }
  const invHermite = (v: N, hi: number, invSpan: number): THREE.Node<'float'> => {
    const t = float(hi).sub(v).mul(invSpan).clamp(0, 1).toVar()
    return t.mul(t).mul(float(3).sub(t.mul(2)))
  }
  const inside = (v: N, lo: number, hi: number): N => Fn(() => {
    const out = float(0).toVar()
    If(v.greaterThan(lo - e).and(v.lessThan(hi + e)), () => {
      out.assign(1)
      If(v.lessThan(lo + e), () => { out.assign(hermite(v, lo - e, inv2e)) })
      If(v.greaterThan(hi - e), () => { out.mulAssign(invHermite(v, hi + e, inv2e)) })
    })
    return out
  })()
  const mullion = (v: N, pitch: number, gap: number): N => hermite(abs(fract(v.mul(1 / pitch)).sub(.5)).mul(pitch), gap / 2 - e, inv2e)
  const rgb = (hex: number): N => { const c = new THREE.Color(hex); return vec3(c.r, c.g, c.b) }
  const under: N = Fn(() => {
    const u = float(0).toVar()
    If(normalLocal.y.lessThan(-.2), () => {
      If(normalLocal.y.greaterThan(-.45), () => { u.assign(invHermite(normalLocal.y, -.2, 4)) }).Else(() => { u.assign(1) })
    })
    return u
  })().toVar()
  let color: N = mix(m.paintU as N, rgb(l.lower), under), rough: N = mix(float(.36), float(l.lowerRough ?? .45), under), metal: N = mix(float(.15), float(l.lowerMetal ?? .2), under)
  let glow: N = vec3(0, 0, 0)
  for (const s of l.stripes ?? []) { const k = invHermite(abs(p.z.sub(s.z)), s.w + e, inv2e).mul(oneMinus(under)); color = mix(color, rgb(s.color), k) }
  const put = (k: N, hex: number, r: number, mt: number) => { color = mix(color, rgb(hex), k); rough = mix(rough, float(r), k); metal = mix(metal, float(mt), k) }
  for (const b of l.bands ?? []) color = mix(color, m.accentU as N, inside(ax, b.x[0], b.x[1]).mul(oneMinus(under)))
  for (const w of l.panes ?? []) {
    let k: N = inside(p.z, w.z[0], w.z[1]).mul(inside(p.y, w.y[0], w.y[1]))
    if (w.x) k = k.mul(inside(ax, w.x[0], w.x[1]))
    if (w.pitchZ) k = k.mul(mullion(p.z, w.pitchZ, w.gap ?? .06))
    if (w.pitchX) k = k.mul(mullion(p.x, w.pitchX, w.gap ?? .06))
    if (w.kind === 'glass') put(k, l.glass ?? 0x05070a, .05, .6)
    else if (w.kind === 'dark') put(k, 0x0c0d10, .55, .3)
    else if (w.kind === 'tail') { put(k, 0x4a0a06, .2, .1); glow = max(glow, rgb(0xff2414).mul(k)) }
    else put(k, 0x0a1838, .22, .7)
  }
  for (const s of l.spots ?? []) {
    const outerR = s.r + e, innerR = Math.max(0, s.r - e)
    const k: N = Fn(() => {
      const out = float(0).toVar()
      const dv = vec3(ax.sub(s.at[0]), p.y.sub(s.at[1]), p.z.sub(s.at[2]).mul(1 / (s.long ?? 1))).toVar()
      const d2 = dot(dv, dv).toVar()
      If(d2.lessThan(outerR * outerR), () => {
        If(d2.lessThanEqual(innerR * innerR), () => { out.assign(1) })
          .Else(() => { out.assign(invHermite(d2.sqrt(), outerR, inv2e)) })
      })
      return out
    })()
    if (s.kind === 'glass') put(k, l.glass ?? 0x05070a, .05, .6)
    else if (s.kind === 'dark') put(k, 0x0c0d10, .6, .3)
    else { put(k, 0x111111, .3, 0); glow = max(glow, rgb(s.kind === 'glow' ? 0xfff2d2 : 0xff2414).mul(k)) }
  }
  for (const s of l.lamps ?? []) {
    const outerR = s.r * 1.16 + e
    const masks: N = Fn(() => {
      const out = vec3(0, 0, 0).toVar()
      const on: N = inside(p.z, s.z[0], s.z[1]).toVar()
      If(on.greaterThan(0.001), () => {
        const dx = ax.sub(s.x), dy = p.y.sub(s.y)
        const d2 = dx.mul(dx).add(dy.mul(dy)).toVar()
        If(d2.lessThan(outerR * outerR), () => {
          const d: N = d2.sqrt().toVar()
          out.x.assign(invHermite(d, outerR, inv2e).mul(on))
          If(d.lessThan(s.r + e), () => { out.y.assign(invHermite(d, s.r + e, inv2e).mul(on)) })
          If(d.lessThan(s.r * .74 + e), () => { out.z.assign(invHermite(d, s.r * .74 + e, inv2e).mul(on)) })
        })
      })
      return out
    })().toVar()
    // Chrome halo ring, a dark duct, then the lit lens.
    put(masks.x, 0xe6e9ee, .1, 1)
    put(masks.y, 0x0c0d10, .35, .6)
    const lens: N = masks.z
    put(lens, s.kind === 'head' ? 0xd8dde2 : 0x4a0a06, .12, .2)
    glow = max(glow, s.kind === 'head' ? rgb(0xfff2d2).mul(lens).mul(m.lampU as N).mul(1.6) : rgb(0xff2414).mul(lens))
  }
  const mat = new THREE.MeshPhysicalNodeMaterial({ side: THREE.DoubleSide, clearcoat: .5, clearcoatRoughness: .15 })
  mat.colorNode = color; mat.roughnessNode = min(rough, float(1)); mat.metalnessNode = metal; mat.emissiveNode = glow
  return mat
}

export const body = (m: Mats, spec: BodySpec, livery: Livery) => shadow(new THREE.Mesh(bodyGeometry(spec), skin(m, livery)))
