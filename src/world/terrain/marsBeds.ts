import * as THREE from 'three/webgpu'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import type { HeightSampler } from './sampler'
import { MARS_BEDS, MARS_WIND, marsStrataStep } from './marsRegolith'
import { hash2, smoothstep } from './noise'
import { matchMarsRimNormals } from './marsRunout'
import type { OutcropArchetype, TerrainOutcropping } from './TerrainOutcroppings'

// Leave room for a foreground cliff even if all other silhouettes are visible.
export const MARS_SITE_LIMIT = 14
export const MARS_SKIRT = -0.26
// Fallen stones encode a 0 to 16 metre offset in the lower 15 bits of
// the wall and apron bytes. Standing cap rock always has wall >= 0.9.
export const SCREE_UNITS_PER_METRE = 2048

// Wind-cut shoulders wrap into a narrow keel at the top of a yardang.
const beds = [
  [MARS_SKIRT, 0.98, 0.6], [0.025, 1, 0.83], [0.11, 0.91, 1], [0.16, 0.84, 0.90],
  [0.21, 0.77, 0.67], [0.26, 0.77, 0.96], [0.29, 0.75, 1], [0.32, 0.67, 0.69],
  [0.38, 0.65, 0.80], [0.43, 0.67, 1], [0.47, 0.66, 1], [0.50, 0.59, 0.73],
  [0.58, 0.56, 0.85], [0.65, 0.57, 1], [0.69, 0.56, 1], [0.72, 0.51, 0.78],
  [0.77, 0.50, 0.90], [0.83, 0.48, 0.68], [0.86, 0.49, 0.58], [0.88, 0.54, 0.72],
  [0.92, 0.56, 0.99], [0.965, 0.55, 1], [0.99, 0.51, 1], [1, 0.46, 1],
  [1.01, 0.37, 1], [1.01, 0.27, 1], [1, 0.18, 1], [1.01, 0.09, 1],
]
const courses = [
  beds.map((_, i) => i),
  [0, 1, 3, 4, 5, 7, 9, 10, 11, 13, 14, 15, 18, 19, 21, 22, 24, 26],
  [0, 1, 4, 6, 8, 10, 13, 15, 18, 20, 22, 25],
  [0, 1, 4, 7, 11, 18, 21, 24],
]

const tau = Math.PI * 2

interface SphereTemplate {
  positions: Float32Array
  indices: Uint16Array
}

const sphereTemplates = new Map<number, SphereTemplate>()

function unitSphereTemplate(detail: number): SphereTemplate {
  const cached = sphereTemplates.get(detail)
  if (cached) return cached
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  raw.deleteAttribute('normal')
  const merged = mergeVertices(raw, 1e-4)
  raw.dispose()
  const positions = new Float32Array(merged.getAttribute('position').array)
  const indices = new Uint16Array(merged.index!.array)
  merged.dispose()
  const tpl = { positions, indices }
  sphereTemplates.set(detail, tpl)
  return tpl
}

const screeDip = (seed: number, index: number) =>
  (20 + 40 * hash2(index, 914, seed) / 0x100000000) * Math.PI / 180

// A tumbled stone has its own bedding plane. The same fracture must survive a change of detail.
export function buildMarsScreeBoulderGeometry(seed: number, index: number, detail = 2, large = true): THREE.BufferGeometry {
  // Resolve the chipped lip on the large foreground stones. Broaden that
  // same lip slightly on the coarser mesh so it still spans several vertices.
  const near = detail === 2 && large
  const tpl = unitSphereTemplate(near ? 3 : 1)
  const lip = near ? 0.20 : 0.28
  const rand = (k: number) => hash2(index, 910 + k, seed) / 0x100000000
  const ax = 0.90 + 0.24 * rand(1)
  const ay = 0.86 + 0.14 * rand(2)
  const az = 0.82 + 0.20 * rand(3)
  const dip = screeDip(seed, index)
  const cd = Math.cos(dip), sd = Math.sin(dip)
  const p1 = tau * rand(5), p2 = tau * rand(6), p3 = tau * rand(7)
  const p4 = tau * rand(8), p5 = tau * rand(9), p6 = tau * rand(10)
  const split = (rand(11) - 0.5) * 0.6
  const end = rand(12) < 0.5 ? -1 : 1

  const verts = new Float32Array(tpl.positions.length)
  for (let i = 0; i < tpl.positions.length; i += 3) {
    const ux = tpl.positions[i], uy = tpl.positions[i + 1], uz = tpl.positions[i + 2]
    // Tilted bedding coordinate so subtle strata shoulders wrap across tumbled boulders.
    const by = uy * cd + ux * sd
    const bx = ux * cd - uy * sd
    const lobe = 1.0
      + 0.105 * Math.sin(bx * 1.65 + p1) * Math.cos(uz * 1.45 + by * 1.05 + p2)
      + 0.058 * Math.sin(by * 1.95 + bx * 1.65 + p3)
      + 0.034 * Math.cos(uz * 2.1 - bx * 1.75 + p4)
    const strata = 0.015 * Math.sin(by * 3.8 + 0.3 * Math.sin(bx * 1.6 + p5) + p6)
    let rad = lobe + strata
    if (large) {
      // One side of the upper bed broke away. Round the lip and wear a bite
      // into the end of the joint without cutting a plane through the crown.
      const joint = bx - split + 0.12 * Math.sin(uz * 4 + p3)
      const step = smoothstep(-lip, lip, joint) * smoothstep(0.18, 0.76, by)
      const notch = Math.exp(-5 * joint * joint - 6 * (by - 0.46) ** 2) * Math.max(0, end * uz)
      rad -= 0.17 * step + 0.25 * notch
    }
    // Tuck only the buried lower hemisphere so the exposed crown keeps genuine rounded curvature.
    const sy = uy < 0 ? uy * 0.55 : uy
    verts[i] = ux * ax * rad
    verts[i + 1] = sy * ay * rad
    verts[i + 2] = uz * az * rad
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(verts, 3))
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(tpl.indices), 1))
  g.computeVertexNormals()
  return g
}

// Intersect rays with the joints bounding a standing yardang.
function jointPlan(site: TerrainOutcropping, seed: number) {
  const rand = (k: number) => hash2(k, 35, seed) / 0x100000000
  const phase = tau * rand(0)
  const count = 5 + Math.floor(rand(1) * 4)
  const planes = Array.from({ length: count }, (_, i) => {
    const a = phase + tau * (i + 0.52 * (rand(i + 2) - 0.5)) / count
    const reach = 0.63 + rand(i + 12) * 0.32
    return { x: Math.cos(a) / reach, z: Math.sin(a) / reach }
  })
  const yardang = site.archetype === 2
  const collapse = yardang ? Math.PI * (rand(21) > 0.5 ? 1.5 : 0.5) : phase
  const flank = collapse + 1.36 + rand(22) * 2.2
  const spread = 4 + 9 * rand(23), second = rand(24) * 0.95
  const head = 0.23 + 0.19 * rand(25)
  const tilt = (rand(29) - 0.5) * 0.14
  function section(angle: number) {
    const u = Math.cos(angle), v = Math.sin(angle)
    let support = 0.9
    for (const p of planes) {
      const d = p.x * u + p.z * v
      const t = Math.max(0, 0.17 - Math.abs(d - support))
      support = Math.max(d, support) + t * t / 0.68
    }
    const bay = Math.max(Math.exp(spread * (Math.cos(angle - collapse) - 1)),
      second * Math.exp(11 * (Math.cos(angle - flank) - 1)))
    const toe = Math.min(1.14, 0.19 + 0.77 / support + 0.13 * bay)
    return { u, v, bay, toe, support }
  }
  return { phase, collapse, flank, head, tilt, section }
}

/** Smooth minimum of two positive distances so main mesa and outlier aprons join seamlessly. */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(0, k - Math.abs(a - b)) / k
  return Math.min(a, b) - h * h * k * 0.25
}

/** Distance from point (px, pz) to closed polygon segment loop, returning 0 inside the loop. */
function distOutsidePoly(px: number, pz: number, poly: readonly [number, number][]): number {
  let inside = false
  let minSq = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j]
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside
    const dx = xj - xi, dz = zj - zi
    const lenSq = dx * dx + dz * dz
    const t = lenSq > 1e-10 ? THREE.MathUtils.clamp(((px - xi) * dx + (pz - zi) * dz) / lenSq, 0, 1) : 0
    const qx = px - (xi + t * dx), qz = pz - (zi + t * dz)
    const dSq = qx * qx + qz * qz
    if (dSq < minSq) minSq = dSq
  }
  return inside ? 0 : Math.sqrt(minSq)
}

/** Distance from point (px, pz) to a line segment (ax, az)-(bx, bz). */
function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az
  const lenSq = dx * dx + dz * dz
  const t = lenSq > 1e-10 ? THREE.MathUtils.clamp(((px - ax) * dx + (pz - az) * dz) / lenSq, 0, 1) : 0
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz))
}

interface MesaRingSpec {
  h: number
  rScale: number
  ribAmp: number
  ledgeJut: number
  light: number
  cap: number
}

// Monument Valley / Gale Crater sedimentary mesa profile:
// Broad flared basal rock pediment emerging from a graceful concave talus skirt ->
// tall, near-vertical craggy fractured cliff walls with one lower-mid undercut overhang and
// natural tapering sandstone benches (zero stacked horizontal sawtooth folds) ->
// crisp weathered sandstone caprock rim and stratified plateau.
const MESA_RINGS_LOD0: readonly MesaRingSpec[] = [
  { h: 0.00, rScale: 1.24, ribAmp: 0.028, ledgeJut: 0.00, light: 0.54, cap: 0 },
  { h: 0.14, rScale: 1.11, ribAmp: 0.044, ledgeJut: 0.00, light: 0.76, cap: 0 },
  { h: 0.25, rScale: 1.01, ribAmp: 0.056, ledgeJut: 0.012, light: 0.90, cap: 0 },
  { h: 0.34, rScale: 0.96, ribAmp: 0.062, ledgeJut: 0.018, light: 0.95, cap: 0 },
  // Primary recessed shale parting + genuine overhanging sandstone bench
  { h: 0.37, rScale: 0.915, ribAmp: 0.056, ledgeJut: -0.024, light: 0.48, cap: 0 },
  { h: 0.415, rScale: 0.910, ribAmp: 0.058, ledgeJut: -0.020, light: 0.56, cap: 0 },
  { h: 0.44, rScale: 0.945, ribAmp: 0.066, ledgeJut: 0.032, light: 0.96, cap: 0 },
  { h: 0.55, rScale: 0.920, ribAmp: 0.064, ledgeJut: 0.010, light: 0.94, cap: 0 },
  // Subtle mid bedding step (tapering inward naturally, not a deep sawtooth fold)
  { h: 0.58, rScale: 0.892, ribAmp: 0.058, ledgeJut: -0.010, light: 0.64, cap: 0 },
  { h: 0.62, rScale: 0.888, ribAmp: 0.060, ledgeJut: 0.006, light: 0.84, cap: 0 },
  { h: 0.66, rScale: 0.882, ribAmp: 0.062, ledgeJut: 0.014, light: 0.95, cap: 0 },
  { h: 0.77, rScale: 0.862, ribAmp: 0.060, ledgeJut: 0.008, light: 0.94, cap: 0 },
  // Subtle upper bedding recess + crisp resistant caprock cornice
  { h: 0.80, rScale: 0.842, ribAmp: 0.054, ledgeJut: -0.010, light: 0.64, cap: 0 },
  { h: 0.83, rScale: 0.844, ribAmp: 0.056, ledgeJut: 0.004, light: 0.84, cap: 0 },
  { h: 0.86, rScale: 0.854, ribAmp: 0.060, ledgeJut: 0.014, light: 0.97, cap: 0 },
  { h: 0.955, rScale: 0.844, ribAmp: 0.056, ledgeJut: 0.006, light: 0.96, cap: 0.35 },
  { h: 0.988, rScale: 0.826, ribAmp: 0.048, ledgeJut: 0.002, light: 0.98, cap: 0.90 },
  { h: 1.00, rScale: 0.785, ribAmp: 0.042, ledgeJut: 0.00, light: 0.95, cap: 1.00 },
]

const MESA_RINGS_LOD1: readonly MesaRingSpec[] = [
  { h: 0.00, rScale: 1.24, ribAmp: 0.026, ledgeJut: 0.00, light: 0.54, cap: 0 },
  { h: 0.24, rScale: 1.03, ribAmp: 0.050, ledgeJut: 0.01, light: 0.86, cap: 0 },
  { h: 0.40, rScale: 0.915, ribAmp: 0.054, ledgeJut: -0.018, light: 0.54, cap: 0 },
  { h: 0.45, rScale: 0.942, ribAmp: 0.058, ledgeJut: 0.024, light: 0.95, cap: 0 },
  { h: 0.60, rScale: 0.890, ribAmp: 0.054, ledgeJut: -0.008, light: 0.72, cap: 0 },
  { h: 0.66, rScale: 0.882, ribAmp: 0.056, ledgeJut: 0.010, light: 0.95, cap: 0 },
  { h: 0.81, rScale: 0.844, ribAmp: 0.052, ledgeJut: -0.008, light: 0.74, cap: 0 },
  { h: 0.86, rScale: 0.854, ribAmp: 0.054, ledgeJut: 0.010, light: 0.96, cap: 0 },
  { h: 0.975, rScale: 0.832, ribAmp: 0.046, ledgeJut: 0.002, light: 0.98, cap: 0.90 },
  { h: 1.00, rScale: 0.785, ribAmp: 0.038, ledgeJut: 0.00, light: 0.95, cap: 1.00 },
]

const MESA_RINGS_LOD2: readonly MesaRingSpec[] = [
  { h: 0.00, rScale: 1.24, ribAmp: 0.024, ledgeJut: 0, light: 0.55, cap: 0 },
  { h: 0.30, rScale: 0.99, ribAmp: 0.042, ledgeJut: 0, light: 0.88, cap: 0 },
  { h: 0.58, rScale: 0.90, ribAmp: 0.044, ledgeJut: 0, light: 0.84, cap: 0 },
  { h: 0.84, rScale: 0.86, ribAmp: 0.042, ledgeJut: 0, light: 0.92, cap: 0 },
  { h: 0.975, rScale: 0.835, ribAmp: 0.036, ledgeJut: 0, light: 0.98, cap: 0.90 },
  { h: 1.00, rScale: 0.78, ribAmp: 0.028, ledgeJut: 0, light: 0.96, cap: 0.92 },
]

const MESA_RINGS_LOD3: readonly MesaRingSpec[] = [
  { h: 0.00, rScale: 1.24, ribAmp: 0.020, ledgeJut: 0, light: 0.55, cap: 0 },
  { h: 0.36, rScale: 0.96, ribAmp: 0.034, ledgeJut: 0, light: 0.86, cap: 0 },
  { h: 0.78, rScale: 0.87, ribAmp: 0.034, ledgeJut: 0, light: 0.92, cap: 0 },
  { h: 0.975, rScale: 0.83, ribAmp: 0.028, ledgeJut: 0, light: 0.98, cap: 0.90 },
  { h: 1.00, rScale: 0.77, ribAmp: 0.020, ledgeJut: 0, light: 0.96, cap: 0.92 },
]

const MESA_RINGS: readonly (readonly MesaRingSpec[])[] = [
  MESA_RINGS_LOD0, MESA_RINGS_LOD1, MESA_RINGS_LOD2, MESA_RINGS_LOD3,
]

export function marsBeds(site: TerrainOutcropping, sampler: HeightSampler, lod: OutcropArchetype): THREE.BufferGeometry {
  const seed = hash2(Math.round(site.x * 128), Math.round(site.z * 128), sampler.data.seed)
  const plan = jointPlan(site, seed)
  const yardang = site.archetype === 2
  const vertices: number[] = [], surface: number[] = [], indices: number[] = []

  function point(x: number, y: number, z: number, light: number, wall: number, apron = 0, cap = 0) {
    vertices.push(x, y, z)
    // Four normalized bytes keep material masks smaller than the old float pair.
    surface.push(
      Math.round(255 * THREE.MathUtils.clamp(light, 0, 1)),
      Math.round(255 * THREE.MathUtils.clamp(wall, 0, 1)),
      Math.round(255 * THREE.MathUtils.clamp(apron, 0, 1)),
      Math.round(255 * THREE.MathUtils.clamp(cap, 0, 1)),
    )
  }

  // One welded closed tube surface per shell. The two pole hubs close bottom and top.
  function close(first: number, n: number, splitTop = false) {
    const bottom = vertices.length / 3 - (splitTop ? 1 : 2), last = bottom - n
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      indices.push(bottom, first + i, first + j)
      if (!splitTop) indices.push(bottom + 1, last + j, last + i)
      for (let k = first; k < last; k += n) {
        const a = k + i, b = k + j
        indices.push(a, a + n, b, b, a + n, b + n)
      }
    }
  }

  const cos = Math.cos(site.yaw), sin = Math.sin(site.yaw)
  const ground = (x: number, z: number) => (sampler.heightAt(
    site.x + x * site.sx * cos + z * site.sz * sin,
    site.z + z * site.sz * cos - x * site.sx * sin,
  ) - site.y) / site.sy
  const floor = (site.skirtBottomY - site.y) / site.sy
  let wallEnd = 0
  const rimVertices: number[] = []

  // Append one sculpted wind-worn Martian boulder buried smoothly into the local sand surface.
  function emitScreeBoulder(
    cx: number, cz: number,
    worldRadius: number, worldHeight: number,
    yaw: number,
    detail: number,
    boulderIndex: number,
    large: boolean,
    surfaceAt: (lx: number, lz: number) => number,
    strataPhase: number,
  ) {
    const boulder = buildMarsScreeBoulderGeometry(seed, boulderIndex, detail, large)
    const dip = screeDip(seed, boulderIndex)
    const dx = Math.sin(dip), dy = Math.cos(dip) - 1
    const bPos = boulder.getAttribute('position')
    const bIdx = boulder.index!.array
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const centerSand = surfaceAt(cx, cz)
    const rLx = worldRadius / site.sx, rLz = worldRadius / site.sz
    const downSand = Math.min(
      centerSand,
      surfaceAt(cx + rLx, cz), surfaceAt(cx - rLx, cz),
      surfaceAt(cx, cz + rLz), surfaceAt(cx, cz - rLz),
    )
    const hLocal = worldHeight / site.sy
    // Anchor deeply into the downhill sand slope so the boulder never hovers on steep talus.
    const baseY = downSand + hLocal * 0.06
    const first = vertices.length / 3
    for (let v = 0; v < bPos.count; v++) {
      const lx0 = bPos.getX(v) * worldRadius
      const ly0 = bPos.getY(v) * worldHeight
      const lz0 = bPos.getZ(v) * worldRadius
      const wx = (c * lx0 - s * lz0) / site.sx
      const wz = (s * lx0 + c * lz0) / site.sz
      const px = cx + wx, pz = cz + wz
      const py = baseY + ly0 / site.sy
      const localSand = surfaceAt(px, pz)
      const aboveFrac = smoothstep(-0.08, 0.24, (py - localSand) / Math.max(hLocal, 1e-4))
      // The shader adds this offset to world Y. Rotate the plane in metres
      // before yaw, even below the sand. Resetting the phase at the collar
      // squeezed several beds into a single triangle along the contact.
      const light = 0.84 + 0.16 * aboveFrac
      const offset = 7 + 2 * strataPhase + lx0 * dx + ly0 * dy
      // Bare stone (w = 1) with y below the summit range uses y,z as
      // a 15-bit height. A single byte would quantize fine beds to 6 cm.
      const code = THREE.MathUtils.clamp(Math.round(offset * SCREE_UNITS_PER_METRE), 0, 32767)
      point(px, py, pz, light, (code >> 8) / 255, (code & 255) / 255, 1)
    }
    for (let k = 0; k < bIdx.length; k++) indices.push(first + bIdx[k])
    boulder.dispose()
  }

  if (yardang) {
    const n = [32, 28, 16, 12][lod]
    const sides = Array.from({ length: n }, (_, i) => {
      const angle = tau * i / n + plan.phase
      const { u, v, bay, toe, support } = plan.section(angle)
      const ankle = ground(u * toe, v * toe)
      return { angle, u, v, bay, support, ankle }
    })
    for (const row of courses[lod]) {
      const [h, radius, light] = beds[row]
      const level = Math.max(0, Math.min(h, 1))
      // Crisp wind-scoured horizontal bed flutes along the streamlined yardang flanks.
      const strataFlute = (marsStrataStep((site.y + level * site.sy) * MARS_BEDS.perMetre) - 0.5) * 0.085 * smoothstep(0.05, 0.25, level) * (1 - smoothstep(0.84, 1.0, level))
      for (const { angle, u, v, bay, support, ankle } of sides) {
        const joint = angle + plan.phase
        const rib = Math.sin(8 * joint + h) + 0.54 * Math.cos(13 * angle - 1.6 * h)
        const wash = 0.028 * Math.sin(5 * joint + 17 * h) + 0.026 * rib + strataFlute
        // Local X follows the wind. The prow erodes back more slowly than
        // the tail. The shoulders slope down from a narrow dorsal keel.
        const bed = level + plan.tilt * Math.sin(Math.PI * level)
        const r = Math.min(1.06, radius * ((1 - 0.26 * level * bay) / support + wash))
        const x = u * r - plan.head * level
        const z = v * r * (1 - 0.58 * u * r) * (1 - 0.53 * level)
        const relief = (0.035 * Math.sin(4 * angle + 3 * h) + 0.020 * rib) * Math.min(1, radius * 2)
        const height = (bed + relief) * Math.max(0.18, 1 - 0.49 * (x + plan.head) - 0.44 * Math.abs(z))
        point(x, row ? height + ankle * (1 - level) : floor, z, light, smoothstep(0, 0.18, h), 0, smoothstep(0.14, 0.45, h) * 0.65)
      }
    }
    point(0, floor - 0.03, 0, 0.6, 0)
    point(-plan.head, 1.006, 0, 1, 1, 0, 0.65)
    close(0, n)

    // Scatter sculpted wind-worn sandstone boulders down the two yardang chutes.
    const boulderCount = lod < 2 ? 8 : 0
    for (let i = 0; i < boulderCount; i++) {
      const rand = (j: number) => hash2(i, j, seed) / 0x100000000
      const big = i < 4
      const a = (i % 2 ? plan.collapse : plan.flank) + (rand(1) - 0.5) * 1.45
      const { u, v, toe } = plan.section(a)
      const d = Math.min(1.08, toe + rand(2) * (big ? 0.14 : 0.26))
      const x = u * d, z = v * d * (1 - 0.44 * u)
      const span = (big ? 0.075 + 0.065 * rand(3) : 0.038 + 0.038 * rand(3)) * Math.sqrt(site.sx * site.sz)
      if (Math.hypot(x * site.sx, z * site.sz) + span * 1.45 > site.radius) continue
      const yaw = a + rand(4) * tau
      const bh = span * (0.42 + 0.24 * rand(5))
      const detail = lod === 0 && big ? 2 : 1
      emitScreeBoulder(x, z, span, bh, yaw, detail, i, big, ground, 0.2 + 0.5 * rand(6))
    }
  } else {
    const unit = (i: number) => hash2(i, 84, seed) / 0x100000000
    const wear = unit(202)
    const original = site.archetype === 1 ? 1 : 0.74 + 0.22 * unit(26)
    const height = Math.min(site.radius / 2.04, site.sy * original * (1 - 0.24 * smoothstep(0.69, 1, wear)))
    const summit = height / site.sy
    const dipX = (unit(16) - 0.5) * 0.048, dipZ = (unit(17) - 0.5) * 0.044
    const dip = (x: number, z: number) => dipX * x + dipZ * z
    const toLocalX = (x: number) => x * height / site.sx
    const toLocalZ = (z: number) => z * height / site.sz

    // Organic asymmetric mesa elongation and craggy multi-lobed promontory/couloir plan.
    // Replaces both 90-degree crates and soft amoeba contours with Monument Valley ridge geology.
    const ex = 1.02 + 0.14 * unit(26)
    const ez = 0.80 + 0.14 * unit(28)
    const p0 = tau * unit(30), p1 = tau * unit(31), p2 = tau * unit(32)
    const p3 = tau * unit(33), p4 = tau * unit(34), p5 = tau * unit(35)
    const gullyCount = 3 + (unit(36) < 0.45 ? 1 : 0)
    const gullies = Array.from({ length: gullyCount }, (_, i) => ({
      angle: p0 + (tau * (i + 0.38 * (unit(40 + i) - 0.5))) / gullyCount,
      width: 0.24 + 0.13 * unit(50 + i),
      depth: 0.17 + 0.13 * unit(60 + i),
    }))

    // Angular-organic promontory contour: ridged weathered spurs and deep eroded couloirs
    // without either 90-degree Cartesian crate corners or chubby round blobs.
    const ridgeWave = (x: number) => 1 - 2 * Math.abs(Math.sin(x))
    const mesaRadius = (angle: number) => {
      const aw = angle + 0.24 * Math.sin(2 * angle + p0) + 0.13 * Math.cos(3 * angle + p1)
      let r = 0.77
        + 0.14 * Math.cos(2 * aw + p2)
        + 0.11 * ridgeWave(1.5 * aw + p3)
        + 0.065 * ridgeWave(2.5 * aw + p4)
        + 0.04 * Math.cos(5 * aw + p5)
      for (const g of gullies) {
        const da = Math.atan2(Math.sin(angle - g.angle), Math.cos(angle - g.angle))
        r -= g.depth * Math.exp(-(da * da) / (2 * g.width * g.width))
      }
      return THREE.MathUtils.clamp(r, 0.50, 0.96)
    }

    const mesaPoint = (angle: number, rMul: number, ribShift = 0): [number, number] => {
      const r = mesaRadius(angle) * rMul + ribShift
      return [Math.cos(angle) * r * ex, Math.sin(angle) * r * ez]
    }

    // Pick the strongest promontory angle for a craggy fluted outlier spire
    // bridged to the main mesa by a continuous low talus saddle (zero floating pillars).
    let bestAngle = 0, bestRadius = -1
    for (let k = 0; k < 32; k++) {
      const a = (tau * k) / 32
      const r = mesaRadius(a)
      if (r > bestRadius) { bestRadius = r; bestAngle = a }
    }
    const outlierAngle = bestAngle + (unit(65) - 0.5) * 0.20
    const promTip = mesaPoint(outlierAngle, 0.92)
    const outRad = 0.145 + 0.038 * unit(67)
    const rawOutDist = bestRadius * 1.15 + 0.10 + 0.06 * unit(66)
    const maxOutDist = (1.46 - outRad * 1.55) / Math.max(ex, ez)
    const outDist = Math.min(rawOutDist, maxOutDist)
    const outX = Math.cos(outlierAngle) * outDist * ex
    const outZ = Math.sin(outlierAngle) * outDist * ez
    const outSummit = summit * (0.64 + 0.18 * unit(68))
    const op1 = tau * unit(69), op2 = tau * unit(70)
    const outlierRadius = (a: number) => outRad * (
      1.0 + 0.18 * ridgeWave(a + op1) + 0.13 * Math.sin(3 * a + op2) + 0.08 * ridgeWave(2.5 * a - op1)
    )

    // --- 1. Main Organic Craggy Layered Mesa Shell ---
    const mainSegs = [52, 26, 14, 10][lod]
    const ringSpecs = MESA_RINGS[lod]
    const mainFirst = vertices.length / 3
    const shoulder = unit(74) < 0.5 ? 1 : -1

    for (let ri = 0; ri < ringSpecs.length; ri++) {
      const spec = ringSpecs[ri]
      const strataJut = spec.h > 0.05 && spec.h < 0.96
        ? (marsStrataStep((site.y + spec.h * height) * MARS_BEDS.perMetre) - 0.5) * 0.026
        : 0
      const bedStep = Math.floor(spec.h * 6)
      for (let j = 0; j < mainSegs; j++) {
        const a = (tau * j) / mainSegs
        // Crisp ridged vertical rock buttress fins and angular sandstone ribs (zero pillowy smoothness).
        const fluted = ridgeWave(3.5 * a + p2 + bedStep * 0.18) * 0.52
          + ridgeWave(5.5 * a - p4 - bedStep * 0.24) * 0.32
          + Math.sin(13 * a + p1 + ri * 0.28) * 0.16
        // Modulate overhang ledges unevenly around the perimeter so overhangs jut out along
        // promontories and step cleanly instead of forming uniform horizontal rubber tires.
        const localLedge = spec.ledgeJut * (0.45 + 0.55 * Math.sin(2 * a + p3 + bedStep * 1.1))
        const rib = fluted * spec.ribAmp + localLedge
        const [x, z] = mesaPoint(a, spec.rScale, rib + strataJut)
        const collapse = 0.088 * smoothstep(0.18, 0.72, shoulder * x) * smoothstep(0.55, 1, spec.h)
        const stepShelf = 0.014 * ridgeWave(3 * x + 2.5 * z + p3) + 0.008 * Math.sin(x * 13 - z * 11)
        const y = spec.h === 0 ? floor : (spec.h + dip(x, z) + stepShelf - collapse) * summit
        // Deepen shade inside gully hollows and vertical flute crevices for authentic canyon relief.
        let gullyShade = 1 - Math.max(0, -fluted) * 0.16
        for (const g of gullies) {
          const da = Math.atan2(Math.sin(a - g.angle), Math.cos(a - g.angle))
          gullyShade -= 0.14 * Math.exp(-(da * da) / (2 * g.width * g.width))
        }
        point(toLocalX(x), y, toLocalZ(z), spec.light * gullyShade, spec.cap > 0.5 ? 0.90 : 1, 0, spec.cap)
      }
    }

    // Craggy terraced sedimentary caprock plateau: exposed rocky rim benches and wind-scoured
    // ironstone strata bands (varying bed.z with cover = 1 so aerial views show concentric layered
    // sedimentary rock beds across the mesa roof rather than a uniform tan top).
    const capInnerRings: readonly [number, number][] = lod === 0
      ? [[0.64, 0.028], [0.44, 0.068], [0.22, 0.054]]
      : lod === 1
        ? [[0.56, 0.036], [0.28, 0.058]]
        : []
    for (let ci = 0; ci < capInnerRings.length; ci++) {
      const [frac, baseRise] = capInnerRings[ci]
      for (let j = 0; j < mainSegs; j++) {
        const a = (tau * j) / mainSegs
        const jagged = 1 + 0.12 * ridgeWave(2 * a + p4 + ci) + 0.07 * Math.cos(5 * a + p1 - ci)
        const [x, z] = mesaPoint(a, frac * jagged)
        const collapse = 0.084 * smoothstep(0.18, 0.72, shoulder * x)
        const crag = 0.032 * ridgeWave(2.8 * x - 2.2 * z + p2) + 0.018 * Math.sin(x * 9.5 + z * 8.4 + p5)
        const y = (1.0 + baseRise + dip(x, z) + crag - collapse) * summit
        const terraceShade = ci === 1 ? 0.78 : 0.92
        const strataShift = THREE.MathUtils.clamp(0.14 + 0.24 * ci + 0.14 * Math.sin(3 * a + p2), 0.05, 0.85)
        point(toLocalX(x), y, toLocalZ(z), terraceShade, 1, strataShift, 1)
      }
    }
    point(0, floor - 0.03, 0, 0.5, 1, 0, 0)
    const hubRise = lod < 2 ? 0.074 : 0.024
    point(0, (1.0 + hubRise + dip(0, 0)) * summit, 0, 0.88, 1, 0.62, 1)
    close(mainFirst, mainSegs)

    // --- 2. Connected Craggy Fluted Outlier Spire ---
    const outSegs = [18, 10, 8, 6][lod]
    const outSpecs: readonly [number, number, number, number][] = lod === 0
      ? [
          [0.00, 1.38, 0.55, 0], [0.20, 1.16, 0.78, 0], [0.40, 1.00, 0.92, 0],
          [0.45, 0.93, 0.54, 0], [0.51, 0.96, 0.95, 0], [0.72, 0.88, 0.94, 0],
          [0.77, 0.82, 0.56, 0], [0.83, 0.85, 0.96, 0], [0.96, 0.80, 0.98, 0.90],
          [1.00, 0.68, 0.96, 0.92],
        ]
      : lod === 1
        ? [[0.00, 1.38, 0.55, 0], [0.34, 1.06, 0.86, 0], [0.64, 0.91, 0.88, 0], [0.92, 0.82, 0.96, 0.90], [1.00, 0.68, 0.96, 0.92]]
        : [[0.00, 1.38, 0.55, 0], [0.45, 0.98, 0.88, 0], [0.90, 0.82, 0.96, 0.90], [1.00, 0.66, 0.96, 0.92]]

    const outFirst = vertices.length / 3
    for (let ri = 0; ri < outSpecs.length; ri++) {
      const [h, rs, light, cap] = outSpecs[ri]
      for (let j = 0; j < outSegs; j++) {
        const a = (tau * j) / outSegs
        const r = outlierRadius(a) * rs * (1 + 0.06 * ridgeWave(2 * a + ri * 0.4 + op2))
        const x = outX + Math.cos(a) * r
        const z = outZ + Math.sin(a) * r
        const y = h === 0 ? floor : (h + dip(x, z) * 0.8 + 0.01 * Math.sin(a * 3 + op1)) * outSummit
        point(toLocalX(x), y, toLocalZ(z), light, cap > 0.5 ? 0.90 : 1, 0, cap)
      }
    }
    point(toLocalX(outX), floor - 0.03, toLocalZ(outZ), 0.5, 1, 0, 0)
    point(toLocalX(outX), (1.035 + dip(outX, outZ) * 0.8) * outSummit, toLocalZ(outZ), 0.95, 0.92, 0, 0.92)
    close(outFirst, outSegs)
    wallEnd = indices.length

    // --- 3. Wide Graceful Concave Flared Talus Skirt & Wind-Drifted Sand Apron ---
    const polyN = 44
    const mainBasePoly: [number, number][] = Array.from({ length: polyN }, (_, k) =>
      mesaPoint((tau * k) / polyN, 0.96))
    const outPolyN = 14
    const outBasePoly: [number, number][] = Array.from({ length: outPolyN }, (_, k) => {
      const a = (tau * k) / outPolyN
      const r = outlierRadius(a) * 0.96
      return [outX + Math.cos(a) * r, outZ + Math.sin(a) * r]
    })

    // Transform world MARS_WIND into mesa-local XZ so leeward sand ramps drift naturally downwind.
    const windLocalX = MARS_WIND[0] * cos - MARS_WIND[1] * sin
    const windLocalZ = MARS_WIND[0] * sin + MARS_WIND[1] * cos

    const evalApron = (x: number, z: number) => {
      const px = toLocalX(x), pz = toLocalZ(z)
      const land = ground(px, pz)
      const dMain = distOutsidePoly(x, z, mainBasePoly)
      const dOut = distOutsidePoly(x, z, outBasePoly)
      const dSaddle = distToSegment(x, z, promTip[0], promTip[1], outX, outZ)
      const dRock = smin(dMain, dOut, 0.22)
      const a = Math.atan2(z / ez, x / ex)
      const rNorm = Math.hypot(x, z)
      const windDot = rNorm > 1e-4 ? (x * windLocalX + z * windLocalZ) / rNorm : 0
      const leeward = smoothstep(-0.25, 0.85, windDot)

      let gullyFan = 0
      for (const g of gullies) {
        const da = Math.atan2(Math.sin(a - g.angle), Math.cos(a - g.angle))
        gullyFan = Math.max(gullyFan, Math.exp(-(da * da) / (2 * (g.width * 1.3) ** 2)))
      }

      // Wide sweeping concave skirt (~0.78..1.04 * height) that stays low and graceful at the toe
      // while rising smoothly ~22%-28% up the cliff foot so the rock walls dominate the skyline.
      const maxEdge = Math.max(0.26, 1.94 - rNorm + dRock)
      const reach = Math.min(maxEdge, 0.78 + 0.16 * leeward + 0.12 * gullyFan)
      const u = THREE.MathUtils.clamp(dRock / Math.max(reach, 0.22), 0, 1)
      const mainProfile = Math.pow(1 - u, 2.75) * (1 + 0.25 * u)

      const saddleU = THREE.MathUtils.clamp(dSaddle / 0.46, 0, 1)
      const saddleProfile = Math.pow(1 - saddleU, 2.5) * 0.68

      const profile = Math.max(mainProfile, saddleProfile)
      const fanRib = (0.018 * Math.sin(a * 11 + p3) + 0.012 * Math.cos(a * 17 - p5)) * (1 - u) * Math.sin(Math.PI * u)
      const peakFrac = 0.21 + 0.055 * gullyFan + 0.035 * leeward
      const rise = Math.max(0, profile * peakFrac + fanRib)
      const edgeFade = 1 - smoothstep(1.56, 1.93, rNorm)
      const finalRise = rise * edgeFade
      return { px, pz, land, y: land + finalRise * summit, profile: profile * edgeFade, rise: finalRise }
    }

    const apronSegs = [56, 28, 14, 10][lod]
    const apronFrac: readonly number[] = lod === 0
      ? [1.0, 0.88, 0.76, 0.65, 0.55, 0.45, 0.36, 0.27, 0.18, 0.09]
      : lod === 1
        ? [1.0, 0.82, 0.65, 0.48, 0.32, 0.16]
        : lod === 2
          ? [1.0, 0.74, 0.48, 0.22]
          : [1.0, 0.66, 0.32]

    // Trace the combined outer envelope of the mesa + outlier along each ray so apron rings
    // hug the organic contour and concentrate detail across the visible flared talus slope.
    const apronOuter = 1.94
    const foot = vertices.length / 3
    for (let row = 0; row < apronFrac.length; row++) {
      const f = apronFrac[row]
      const perimeter = row === 0
      for (let j = 0; j < apronSegs; j++) {
        const a = (tau * j) / apronSegs
        const x = apronOuter * f * Math.cos(a)
        const z = apronOuter * f * Math.sin(a)
        const sample = evalApron(x, z)
        const sandBlend = perimeter ? 0 : smoothstep(0.01, 0.52, sample.profile)
        const collarRock = perimeter ? 0 : smoothstep(0.68, 0.98, sample.profile) * 0.22
        const y = perimeter ? sample.land - 0.045 * summit : sample.y - 0.008 * summit * (1 - sandBlend)
        if (perimeter || sandBlend < 0.98) rimVertices.push(vertices.length / 3)
        // Outer and mid apron keep bed.y = 0, bed.w = 0, bed.z = sandBlend so the ground clipmap
        // renders exact wind-rippled Martian dune sand right up the concave ramp into the rock foot.
        const light = 1 - 0.11 * smoothstep(0.45, 0.96, sample.profile)
        point(sample.px, y, sample.pz, light, collarRock * 0.4, sandBlend, collarRock)
      }
    }
    // Keep the buried apron hub distinct from the main mesa bottom hub (floor - 0.03)
    // so Rapier FIX_INTERNAL_EDGES preserves an exact 1:1 collider vertex count.
    point(0, floor - 0.05, 0, 0.55, 0)
    const centerSample = evalApron(0, 0)
    point(0, centerSample.y, 0, 0.88, 0.1, 1, 0.2)
    close(foot, apronSegs)

    // --- 4. Wind-Worn Sculpted Sandstone Scree Boulders ---
    // Nestled and partially buried across the flared talus chutes and cliff toes.
    const apronHeightAtLocal = (lx: number, lz: number) => {
      const hx = lx * site.sx / height, hz = lz * site.sz / height
      const s = evalApron(hx, hz)
      return Math.max(s.land, s.y)
    }

    const boulderTotal = lod < 2 ? 16 : 0
    for (let i = 0; i < boulderTotal; i++) {
      const rand = (k: number) => hash2(i, 820 + k, seed) / 0x100000000
      const hero = i < 6
      // Distribute boulders evenly around all gully chutes and around the apron perimeter so
      // every cliff approach encounters natural wind-worn sandstone scree nestled into the sand.
      const angle = i < 8
        ? gullies[i % gullies.length].angle + (rand(1) - 0.5) * 0.72
        : (tau * (i - 8) / 8) + (rand(1) - 0.5) * 0.45
      const [wxWall, wzWall] = mesaPoint(angle, 1.00)
      const dirX = Math.cos(angle), dirZ = Math.sin(angle)
      const runOut = hero ? (0.14 + 0.28 * rand(2)) : (0.20 + 0.44 * rand(2))
      const hx = wxWall + dirX * runOut
      const hz = wzWall + dirZ * runOut
      const bRadius = (hero ? (0.105 + 0.068 * rand(3)) : (0.052 + 0.044 * rand(3))) * height
      if (Math.hypot(hx, hz) + (bRadius * 1.45) / height > 1.90) continue
      const bHeight = bRadius * (0.72 + 0.28 * rand(4))
      const yaw = angle + (rand(5) - 0.5) * tau
      const detail = lod === 0 && hero ? 2 : 1
      const strataPhase = 0.15 + 0.65 * rand(6)
      emitScreeBoulder(toLocalX(hx), toLocalZ(hz), bRadius, bHeight, yaw, detail, i, hero, apronHeightAtLocal, strataPhase)
    }
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('marsBed', new THREE.Uint8BufferAttribute(surface, 4, true))
  g.setIndex(indices)
  g.computeVertexNormals()
  if (wallEnd) shadeOverhangs(g, site, wallEnd)
  if (rimVertices.length) matchMarsRimNormals(g, rimVertices, site, sampler)
  return g
}

// Give the underside of recessed shale partings clean downward-biased normals without pinching
// adjacent cliff faces or producing grazing specular artefacts on ledge lips.
function shadeOverhangs(g: THREE.BufferGeometry, site: TerrainOutcropping, end: number) {
  const p = g.getAttribute('position'), normal = g.getAttribute('normal'), index = g.index!.array
  const sum = new Map<number, THREE.Vector3>()
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < end; i += 3) {
    a.fromBufferAttribute(p, index[i])
    b.fromBufferAttribute(p, index[i + 1])
    c.fromBufferAttribute(p, index[i + 2])
    if (Math.max(a.y, b.y, c.y) <= 0) continue
    const face = b.sub(a).cross(c.sub(a))
    if (face.y >= 0 || -face.y / site.sy < Math.hypot(face.x / site.sx, face.z / site.sz) * 0.8) continue
    for (let k = i; k < i + 3; k++) {
      const v = index[k], n = sum.get(v)
      if (n) n.add(face)
      else sum.set(v, face.clone())
    }
  }
  const scale = new THREE.Vector3(site.sx, site.sy, site.sz)
  for (const n of sum.values()) n.divide(scale).normalize()
  for (let i = 0; i < end; i += 3) {
    if (!sum.has(index[i]) && !sum.has(index[i + 1]) && !sum.has(index[i + 2])) continue
    a.fromBufferAttribute(p, index[i])
    b.fromBufferAttribute(p, index[i + 1])
    c.fromBufferAttribute(p, index[i + 2])
    const face = b.sub(a).cross(c.sub(a)).divide(scale).normalize()
    for (let k = i; k < i + 3; k++) {
      const n = sum.get(index[k])
      if (!n) continue
      const dot = n.dot(face)
      if (dot < 0.5) n.addScaledVector(face, 0.58 - dot).normalize()
    }
  }
  for (const [v, n] of sum) {
    n.multiply(scale).normalize()
    normal.setXYZ(v, n.x, n.y, n.z)
  }
}
