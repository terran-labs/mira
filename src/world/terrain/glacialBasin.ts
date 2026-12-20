import type { TerrainData, TerrainPass } from './generate'
import { alpineRevision, KIND_ALPINE } from './settings'
import { makeGlacialLandform, makeGraniticRelief } from './glacialRelief'
import { buttressHeight, seededBasin, sierraBasinFrame } from './glacialBasinFrame'

export function isSierra({settings}: Pick<TerrainData,'settings'>): boolean {
  return settings.kind === KIND_ALPINE && settings.alpineAscent === 1
    && (settings.alpineRelief === 3 || settings.alpineRelief === 4)
}

/** Only the new lake has freshwater ecology. Earlier worlds keep their solid scenery. */
/** Revision 1 replaces everything outside the lake, its shore and the arrival shelf with
 * the glacial landform. Smaller tiles than the 2048 m default keep the earlier relief. */
export function isGlacialLandform(data: Pick<TerrainData, 'settings' | 'size'>): boolean {
  return isGlacialBasin(data) && alpineRevision(data.settings) >= 1 && data.size >= 2048
}

export function isGlacialBasin(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.alpineRelief === 4 && isSierra(data)
}

const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (lo: number, hi: number, x: number) => {
  const t = clamp((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

function hash(x: number, z: number, seed: number) {
  let n = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(seed, 15731)
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

function noise(x: number, z: number, seed: number, period = 0) {
  const ix = Math.floor(x), iz = Math.floor(z)
  const u = smooth(0, 1, x - ix), v = smooth(0, 1, z - iz)
  const ax = period ? (ix + period) % period : ix
  const az = period ? (iz + period) % period : iz
  const bx = period ? (ax + 1) % period : ax + 1
  const bz = period ? (az + 1) % period : az + 1
  return lerp(lerp(hash(ax, az, seed), hash(bx, az, seed), u),
    lerp(hash(ax, bz, seed), hash(bx, bz, seed), u), v)
}

// Coordinates in metres. Each wall has its own fall line and profile.
const shoulders = [
  [-390, -885, 255, 292, 575, -0.39, 0.72],
  [-532, -1140, 317, 354, 710, -0.43, 0.64],
  [463, -1095, 310, 335, 445, 0.41, 0.70],
  [560, -1340, 350, 350, 529, 0.59, 0.63],
  [231, -1450, 253, 334, 312, -0.28, 0.72],
  [-230, -1730, 378, 405, 329, 0.35, 0.60],
  [-528, -1570, 442, 396, 768, -0.36, 0.67],
  [690, -1680, 474, 426, 584, 0.24, 0.59],
  [-994, 180, 630, 560, 518, -0.32, 0.67],
  [1015, 208, 570, 580, 580, 0.27, 0.70],
  [-495, 935, 542, 502, 537, 0.42, 0.63],
  [680, 1090, 720, 615, 691, -0.24, 0.60],
  [-1497, -817, 779, 862, 848, 0.22, 0.65],
  [1460, -575, 861, 831, 798, -0.38, 0.60],
  [-850, -2100, 845, 759, 936, -0.29, 0.65],
  [655, -2230, 875, 792, 965, 0.35, 0.66],
  [-1255, 1305, 978, 817, 835, -0.33, 0.62],
  [1096, 1855, 1045, 892, 897, 0.26, 0.66],
]

// Crest cross-section behind the valley notch. Broad headwall benches carry
// snow in the distance, with low cols and varied widths between summits.
const cirqueCrest = [
  [-1110,-2230,0], [-755,-2180,798], [-491,-2050,871], [-278,-2130,721],
  [-80,-2230,670], [142,-2340,772], [315,-2400,846], [620,-2330,746], [1000,-2290,0],
]

function cirqueHeight(x: number, z: number, seed: number, alternate: boolean) {
  if (z > -1630 || z < -2960) return 0
  const across = alternate ? x + 218 + (z + 2180) * 0.22 : x
  if (across <= cirqueCrest[0][0] || across >= cirqueCrest[cirqueCrest.length-1][0]) return 0
  let i = 0
  while (across > cirqueCrest[i + 1][0]) i++
  const [ax, az, ah] = cirqueCrest[i], [bx, bz, bh] = cirqueCrest[i + 1]
  const t = smooth(ax, bx, across)
  const fold = noise(across * 0.0067, 39, seed) - 0.5
  const crestZ = lerp(az, bz, t) + fold * 73 + (alternate ? 55 : 0)
  const ledge = noise(across * 0.012, z * 0.017, seed + 59) - 0.5
  const flank = z - crestZ
  const limit = flank > 0 ? 395 : 475
  const r = Math.abs(flank + ledge * 44) / limit
  const apron = 0.27 * (1 - smooth(0.27, 1.03, r))
  const wall = 0.45 * (1 - smooth(0.37, 0.84, r))
  const shelf = 0.28 * (1 - smooth(0.04, 0.26, r))
  const amplitude = lerp(ah, bh, t) * (0.98 + 0.12 * fold)
  const bounds = smooth(-2960, -2840, z) * (1 - smooth(-1735, -1630, z))
  return bounds * (amplitude * (apron + wall + shelf)
    + (ledge * 36 + fold * 46) * (1 - smooth(0.13, 0.91, r)))
}

// Terrain generation must agree bit for bit across JS engines. Use roots
// and arithmetic for fractional powers and the small strike angles.
function norm(x: number, z: number) { return Math.sqrt(x*x+z*z) }
function profilePower(x: number) {
  const square = Math.sqrt(x), fourth = Math.sqrt(square)
  return square * fourth * Math.sqrt(Math.sqrt(fourth))
}

/** A tilted bedrock rib with a broad lee ramp and two broken waterline ledges. */
function skerryHeight(x: number, z: number, seed: number, bed: number): number {
  const dx = x + 43, dz = z + 304
  if (Math.abs(dx) > 31 || Math.abs(dz) > 34) return bed
  return skerryProfile(0.8 * dx - 0.6 * dz, 0.6 * dx + 0.8 * dz, seed, bed)
}

/** A seeded islet (sierraBasinFrame), in local basin coordinates: the same tilted rib,
 * scaled to the islet's radii and turned to its axis. */
function isletHeight(x: number, z: number, islet: { x: number; z: number; along: number; across: number; axis: { x: number; z: number } }, seed: number, bed: number): number {
  const dx = x - islet.x, dz = z - islet.z
  const bound = Math.max(islet.along, islet.across) + 2
  if (Math.abs(dx) > bound || Math.abs(dz) > bound) return bed
  const along = (dx * islet.axis.x + dz * islet.axis.z) * (30 / islet.along)
  const across = (dz * islet.axis.x - dx * islet.axis.z) * (24 / islet.across)
  return skerryProfile(along, across, seed, bed)
}

function skerryProfile(along: number, across: number, seed: number, bed: number): number {
  const reach = norm(along / 30, across / 24)
  if (reach >= 1) return bed

  // Break the edges at scales the native grid can sample. Leave the central
  // rib smooth across both existing krum root footprints.
  const broken = smooth(5, 12, Math.abs(across))
  const edge = across + broken * (noise(along / 7, across / 9, seed + 211) - 0.5) * 4.4
  const flank = smooth(7, 17, edge) + smooth(6, 13, -edge)
  const ends = smooth(6, 23, along) + smooth(8, 20, -along)
  const split = smooth(8, 12, -edge + along * 0.17) * (1 - smooth(2, 8, Math.abs(along + 6)))
  const crown = 3.85 - 0.095 * along + 0.035 * across - 5.9 * flank - 5.15 * ends - 0.72 * split
  // Taper the low submerged apron into the original lake bed before it
  // reaches the outer lake. The water plane and its shoreline still use Y=0.
  return lerp(Math.max(bed, crown), bed, smooth(0.73, 1, reach))
}

/** Cut a longer west rib and a shorter east shelf into the existing inlet flanks. */
function makeInletRibs(seed: number, cell: number) {
  const banks = [
    { x: 24.2, z: -24, length: 11.5, width: 6.8, strike: 0.31, bench: 0.28 },
    { x: 24.8, z: -20, length: 8.8, width: 6.4, strike: -0.19, bench: 0.50 },
  ].map((bank, i) => ({
    ...bank,
    x: bank.x + (hash(i, 111, seed) - 0.5) * 1.6,
    z: bank.z + (hash(i, 113, seed) - 0.5) * 3,
    strike: bank.strike + (hash(i, 117, seed) - 0.5) * 0.16,
  }))
  // The reserved swim and wildlife strip fits in |x| < 17 m here. Keep
  // the adjoining triangles outside the strip, including on coarser grids.
  const inner = 17 + cell * Math.SQRT2
  return (x: number, z: number, ground: number): number => {
    if (Math.abs(x) < inner) return ground
    const bank = banks[x < 0 ? 0 : 1]
    const along = (z - bank.z) / bank.length
    const across = (Math.abs(x) - bank.x - (z - bank.z) * bank.strike) / bank.width
    const edge = Math.max(Math.abs(along), Math.abs(across))
    if (edge >= 1) return ground

    // The crest falls to a submerged toe. An offset fracture leaves a ledge
    // on the channel side and an unbroken tie into the higher woodland.
    const ramp = smooth(-0.87, bank.bench, along)
    const split = 0.52 * (1 - smooth(-0.64, -0.12, across + 0.19 * along))
    const profile = -0.57 + 1.98 * ramp - split * smooth(-0.7, 0.05, along)
    const feather = (1 - smooth(0.30, 1, edge))
      * smooth(-1.6, -0.62, ground) * (1 - smooth(0.78, 1.55, ground))
    // Leave deep water, higher root ground and the existing shallow wet
    // connection intact. A dry cut keeps at least its original planting floor.
    const target = ground < 0
      ? Math.min(profile, Math.max(ground, -0.14))
      : Math.max(profile, Math.min(ground, 0.5))
    return ground + clamp(target - ground, -1.1, 1.1) * feather
  }
}

/** Base valley profile before pad grading, inlet ribs and the outer divide blend. With
 * `rockless`, `wet.inside` reports how far inside the shore a point lies (sierraBasinFrame). */
export function makeSierraBasinShape(seed: number, glacial: boolean, rockless = false, wet = { inside: 0 }, skerry = true) {
  const alternate = seed === 1
  // These are separate glacial basins. The alternate bends the high dividing
  // range northwest and breaks up its right wall into staggered buttresses.
  const profile = (x: number, z: number, i: number) => alternate && z < -400
    ? [x * 1.15 + (z + 550) * 0.19 + (i % 3 - 1) * 66, z * (i % 2 ? 0.84 : 1.12) - 60]
    : [x, z]
  const peaks = shoulders.map(([x,z,rx,rz,h,strike,face], i) => ({
    x: profile(x,z,i)[0] + (hash(i, 0, seed) - 0.5) * 36,
    z: profile(x,z,i)[1] + (hash(i, 1, seed) - 0.5) * 36,
    rx: rx * (alternate && i % 2 ? 0.83 : 1), rz,
    h: h * lerp(0.94, 1.06, hash(i, 2, seed)) * (alternate && i % 3 === 0 ? 0.79 : 1), face,
    c: 1 - strike*strike*(.5 - strike*strike/24), s: strike*(1 - strike*strike*(1/6 - strike*strike/120)), salt: seed + i * 97,
  }))
  return (x: number, z: number) => {
    const launchDistance = norm(x, z)
    const t = clamp((-z - 9) / 351)
    const center = 13 * (noise(t * 4 + 2, 9, seed) - 0.5) * smooth(0, 0.15, t)
      + (alternate ? 25 : -8) * smooth(0.14, 0.4, t) * (1 - smooth(0.55, 0.81, t))
    const radius = 15 + 111 * profilePower(4 * t * (1 - t))
    const scallop = (noise(x * 0.054, z * 0.054, seed + 5) - 0.5) * 5
      + (noise(x * 0.018, z * 0.018, seed + 8) - 0.5) * 13
    const gravelPoint = 4.5 * (1 - smooth(1.7, 5.8, norm(x - 5, z + 8)))
    const shore = Math.min(-z - 9 + scallop * 0.34 - gravelPoint, z + 361 + scallop * 0.65,
      radius - Math.abs(x - center) + scallop)
    // Cirque headlands retain dry crests. The longer tongues curl into the
    // lake and shelter coves on their lee side.
    const left = smooth(-105, -34, x) * (1 - smooth(-35, -15, x))
      * (1 - smooth(13, 43, Math.abs(z + 124 + (x + 67) * 0.41)))
    const right = smooth(27, 91, x) * (1 - smooth(90, 142, x))
      * (1 - smooth(12, 42, Math.abs(z + 248 - (x - 79) * 0.37)))
    const inlet = 18 * (1 - smooth(12, 48, Math.abs(z + 185 - x * 0.11)))
      * smooth(40, 110, Math.abs(x - center))
    const island = glacial ? 0 : 66 * (1 - smooth(0.24, 1, norm((x + 41) / 19, (z + 305 + (x + 41) * 0.36) / 24)))
    const inside = shore + (inlet - 95 * left - 97 * right - island) * smooth(21, 38, launchDistance)
    const floorNoise = noise(x * 0.013, z * 0.013, seed + 12)
    const valleyY = 1.8 + floorNoise * 3.1
      + smooth(28, 300, norm(x * 1.4, z + 95) - 122) * (5 + floorNoise * 23)
      + (noise(x * 0.27, z * 0.27, seed + 28) - 0.5) * 0.65
    // Two lateral moraines pinch the mouth. Their slopes continue below water.
    // Preserve a low shelf out to the deep channel so the water mask and
    // triplanar shore material follow the same contours.
    let moraine=-Infinity
    if (Math.abs(x) < 51 && z < -4 && z > -52) {
      const d = Math.min(norm((x+17+(z+22)*.32)/12,(z+22)/17),
        norm((x-17-(z+16)*.27)/10,(z+16)/12))
      if (d < 1.52) {
        const margin = d + .054 * scallop + .08 * (floorNoise-.5)
        const h = 2.4 - 2.95 * profilePower(Math.max(0,margin)**2)
        moraine = lerp(h,-32, smooth(1.17,1.51,d))
      }
    }
    wet.inside = inside
    if (inside > 0) {
      const bed = Math.max(moraine,-0.105 * Math.min(inside, 7) - smooth(4, 45, inside) * (9 + floorNoise * 15)
        - smooth(0, 8, inside) * noise(x * 0.12, z * 0.12, seed + 9) * 0.65)
      return glacial && skerry ? skerryHeight(x, z, seed, bed) : bed
    }
    const shoreY = Math.max(moraine,lerp(-inside * 0.105, valleyY, smooth(1.2, 24, -inside)))
    if (launchDistance <= 120 || rockless) return shoreY
    let upper = Math.max(0, cirqueHeight(x, z, seed, alternate))
    for (const peak of peaks) {
      const dx = x - peak.x, dz = z - peak.z
      if (Math.abs(dx) > peak.rx * 1.8 || Math.abs(dz) > peak.rz * 1.8) continue
      const u = dx * peak.c + dz * peak.s, v = dz * peak.c - dx * peak.s
      const a = Math.abs(u / peak.rx), b = Math.abs(v / peak.rz)
      const radial = 0.73 * norm(a, b * 0.93) + 0.27 * (a + b * 0.87)
      if (radial > 1.48) continue
      const warp = noise(u * 0.012, v * 0.007, peak.salt) - 0.5
      const crease = noise((u + v * 0.22) * 0.028, v * 0.0055, peak.salt + 16)
      const ravine = smooth(0.54, 0.82, crease) * (0.43 + warp)
      const ledges = noise(u * 0.023 + 6, v * 0.029, peak.salt + 33) - 0.5
      const cut = smooth(0.56,0.79,noise(u * 0.019 - v * 0.003, v * 0.0035, peak.salt + 81))
      const block = noise(u * 0.018, v * 0.017, peak.salt + 37) - 0.5
      const r = radial + warp * 0.15 + block * 0.12 + ravine * 0.21 + cut * 0.12
      const apron = (0.14 + 0.07 * smooth(0.22, 0.78, crease)) * (1 - smooth(0.54, 1.43, r))
      const wall = 0.53 * (1 - smooth(peak.face - 0.23, peak.face + 0.15, r))
      const summit = 0.24 * (1 - smooth(-0.09, 0.56, r))
      const shoulder = noise(u * 0.006 + v * 0.004, v * 0.005, peak.salt + 79)
      const step = r + 0.13 * (shoulder - 0.5)
      const bench = smooth(0.39, 0.56, step) * (1 - smooth(0.66, 0.91, step))
        * smooth(0.25, 0.72, shoulder)
      const rock = (apron + wall + summit + bench * 0.165) * peak.h
      const fractures = smooth(57, 350, rock) * (warp * 55 + ledges * 36 - ravine * 111 - cut * 51)
      upper = Math.max(upper, rock + fractures)
    }
    return shoreY + upper * smooth(2, 43, -inside) * smooth(120, 280, launchDistance)
  }
}

/** A gentle bank toe (revision 1): about 3 m up over the first 14 m from the lake, then
 * easing into the ground behind at grade .55. Distances come from a chamfer transform of the
 * lake on the grid, so headlands and coves get the true run inland. Lowering only, so the
 * waterline and the islets stay put. */
function easeBanks(heights: Float32Array, n: number, cell: number, lake: Uint8Array, free: Float32Array): Float32Array {
  // Exact Euclidean distance from the lake (Felzenszwalb and Huttenlocher): squared
  // distances along each row, then down each column. A chamfer transform's gradient wobbles
  // from cell to cell, which hatched the eased banks in grazing light.
  const far = 1e12, sq = new Float64Array(n * n)
  for (let k = 0; k < n * n; k++) sq[k] = lake[k] ? 0 : far
  const f = new Float64Array(n), out = new Float64Array(n), v = new Int32Array(n), zz = new Float64Array(n + 1)
  const pass = (start: number, stride: number) => {
    for (let q = 0; q < n; q++) f[q] = sq[start + q * stride]
    let k = 0
    v[0] = 0; zz[0] = -Infinity; zz[1] = Infinity
    for (let q = 1; q < n; q++) {
      let s2 = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      while (s2 <= zz[k]) {
        k--
        s2 = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      }
      k++
      v[k] = q; zz[k] = s2; zz[k + 1] = Infinity
    }
    k = 0
    for (let q = 0; q < n; q++) {
      while (zz[k + 1] < q) k++
      out[q] = (q - v[k]) * (q - v[k]) + f[v[k]]
    }
    for (let q = 0; q < n; q++) sq[start + q * stride] = out[q]
  }
  for (let j = 0; j < n; j++) pass(j * n, 1)
  for (let i = 0; i < n; i++) pass(i, n)
  const dist = new Float32Array(n * n)
  for (let k = 0; k < n * n; k++) dist[k] = sq[k] >= far ? 1e9 : Math.sqrt(sq[k]) * cell
  for (let k = 0; k < n * n; k++) {
    const d = dist[k]
    if (lake[k] || !(free[k] > 0) || d >= 80) continue
    const cap = .02 + .21 * Math.min(d, 14) + .55 * Math.max(0, d - 14)
    // Within the toe the bank takes the smooth profile either way: lips and bumps on a
    // headland's waterline become an even slope. Dry ground stays dry (cap is above 0).
    // Behind it the ground is only lowered into the slope.
    const toe = 1 - smooth(10, 16, d)
    const y = heights[k], target = y > cap ? cap : y + (cap - y) * toe
    if (y > 0 && target !== y) heights[k] = Math.fround(y + (target - y) * free[k])
  }
  return dist
}

/** The midpoint of b and c on the cubic through four evenly spaced samples. */
function cubic(a: number, b: number, c: number, d: number): number {
  return (9 * (b + c) - a - d) / 16
}

/** Lower any sample more than `step` metres above a neighbour, so no face is steeper than a
 * deliberate cliff band across one cell. Only lowers, wraps across the tile, and leaves the
 * duplicated last row and column equal to the first. */
function limitSteps(heights: Float32Array, n: number, step: number) {
  const m = n - 1
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (const dir of [1, -1]) {
      for (let k = 0; k < m * m; k++) {
        const idx = dir === 1 ? k : m * m - 1 - k
        const j = Math.floor(idx / m), i = idx - j * m
        const at = j * n + i
        const l = j * n + (i + m - 1) % m, r = j * n + (i + 1) % m
        const u = ((j + m - 1) % m) * n + i, d = ((j + 1) % m) * n + i
        const limit = Math.min(heights[l], heights[r], heights[u], heights[d]) + step
        if (heights[at] > limit) { heights[at] = Math.fround(limit); changed = true }
      }
    }
    if (!changed) break
  }
  for (let j = 0; j < n; j++) heights[j * n + m] = heights[j * n]
  for (let i = 0; i < n; i++) heights[m * n + i] = heights[i]
}

/** Keep metre scale at the water. Fold the outer divide into the available tile,
 * including the opposite flank where adjacent copies of the valley meet. */
export const sierraBasinPass: TerrainPass = {
  name: 'sierraBasin',
  run(data) {
    const { size, resolution: n, cell, layout, heights } = data
    const glacial = isGlacialBasin(data)
    const landform = isGlacialLandform(data)
    const wet = { inside: 0 }
    // At revision 1 the basin stands in its seeded frame: every cell is evaluated in the
    // frame's local coordinates, which are today's fixed ones (sierraBasinFrame.ts).
    // Profiling only (data.timings): never feeds into heights.
    let mark = performance.now()
    const lap = (name: string) => { const now = performance.now(); data.timings[`sierraBasin.${name}`] = now - mark; mark = now }
    const frame = landform && seededBasin(data) ? sierraBasinFrame(data) : null
    lap('frame')
    const shape = makeSierraBasinShape(data.seed, glacial, landform, wet, !frame)
    const islets = frame ? frame.islets.map(i => {
      const at = frame.toLocal(i)
      // Directions back into local axes: the inverse rotation of dirToWorld.
      const h = frame.heading
      return { ...at, along: i.along, across: i.across, axis: { x: -i.axis.x * h.z + i.axis.z * h.x, z: -(i.axis.x * h.x + i.axis.z * h.z) } }
    }) : []
    const inletRibs = glacial ? makeInletRibs(data.seed, cell) : null
    const half = size / 2
    const relief = !landform && data.settings.alpineRelief === 4 ? makeGraniticRelief(data.seed, half) : null
    const rock = landform ? makeGlacialLandform(data.seed, frame ?? undefined, half / 1024) : null
    const stretch = half / 1024
    lap('setup')
    const start = Math.min(346, half * 0.52)
    const scale = Math.max(1, 2650 / half)
    const pad = {x:0, z:24, dirX:0, dirZ:1}
    const spawn = frame ? { x: frame.pad.x, z: frame.pad.z, dirX: frame.pad.dirX, dirZ: frame.pad.dirZ } : pad
    layout.spawns = [spawn]
    layout.routeAnchors = [spawn]
    layout.massif = 0
    layout.peaks = []
    layout.isles = []
    layout.cones = []
    layout.mesas = []
    const sample = (x: number, z: number) => {
      const r = norm(x,z)
      const factor = 1 + (scale - 1) * smooth(start, half, r)
      return shape(x*factor,z*factor) / Math.sqrt(factor * Math.sqrt(factor))
    }
    // The mountains are evaluated on an 8 m lattice (every other sample) and interpolated in
    // between: a quarter of the work. The game draws them at 8 m or coarser beyond 250 m, and
    // the lake, shore and buttress near the player are still built at 4 m.
    let mountains: Float32Array | null = null
    let refined = 0
    if (rock) {
      // First a 16 m lattice; then each 8 m sample is evaluated exactly only where the 16 m
      // lattice bends (a second difference over 2.5 m at a neighbouring node: face breaks,
      // crests, gullies). Elsewhere, including steep but planar faces, interpolation is exact
      // enough, so those samples are filled from the 16 m nodes.
      const m = (n - 1) / 2 + 1, q = (n - 1) / 4 + 1, qm = q - 1
      const coarse = new Float32Array(q * q)
      for (let j = 0; j < q; j++) for (let i = 0; i < q; i++) {
        coarse[j * q + i] = rock((4 * i * cell - half) / stretch, (4 * j * cell - half) / stretch)
      }
      const at = (i: number, j: number) => coarse[((j % qm + qm) % qm) * q + ((i % qm + qm) % qm)]
      const bend = new Uint8Array(q * q)
      for (let j = 0; j < q; j++) for (let i = 0; i < q; i++) {
        const c = 2 * at(i, j)
        bend[j * q + i] = Math.abs(at(i - 1, j) + at(i + 1, j) - c) > 2.5 || Math.abs(at(i, j - 1) + at(i, j + 1) - c) > 2.5 ? 1 : 0
      }
      mountains = new Float32Array(m * m)
      for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
        const i0 = i >> 1, j0 = j >> 1, i1 = i0 + (i & 1), j1 = j0 + (j & 1)
        if (!(i & 1) && !(j & 1)) { mountains[j * m + i] = coarse[j0 * q + i0]; continue }
        if (bend[j0 * q + i0] | bend[j0 * q + i1] | bend[j1 * q + i0] | bend[j1 * q + i1]) {
          mountains[j * m + i] = rock((2 * i * cell - half) / stretch, (2 * j * cell - half) / stretch)
          refined++
        } else {
          // A four-point cubic across the 16 m nodes: smooth across patch edges, so no grid
          // of facets shows in grazing light the way a bilinear fill does.
          const row = (jj: number) => (i & 1) ? cubic(at(i0 - 1, jj), at(i0, jj), at(i0 + 1, jj), at(i0 + 2, jj)) : at(i0, jj)
          mountains[j * m + i] = (j & 1) ? cubic(row(j0 - 1), row(j0), row(j0 + 1), row(j0 + 2)) : row(j0)
        }
      }
      data.timings['sierraBasin.refinedShare'] = refined / (m * m - q * q)
    }
    const lattice = (n - 1) / 2 + 1
    const lat = lattice - 1
    const node = (i: number, j: number) => mountains![((j % lat + lat) % lat) * lattice + ((i % lat + lat) % lat)]
    const mountainAt = (i: number, j: number) => {
      // The same cubic between the 8 m samples.
      const i0 = i >> 1, j0 = j >> 1
      const row = (jj: number) => (i & 1) ? cubic(node(i0 - 1, jj), node(i0, jj), node(i0 + 1, jj), node(i0 + 2, jj)) : node(i0, jj)
      return (j & 1) ? cubic(row(j0 - 1), row(j0), row(j0 + 1), row(j0 + 2)) : row(j0)
    }
    lap('mountains')
    let summit = -Infinity, sx = 0, sz = 0
    const lakeCells = rock ? new Uint8Array(n * n) : null!
    const bankFree = rock ? new Float32Array(n * n) : null!
    for (let j=0;j<n;j++) {
      const zWorld = j*cell - half
      const wz = .5*smooth(.87,1,Math.abs(zWorld)/half)
      const otherZ = zWorld - Math.sign(zWorld)*size
      for (let i=0;i<n;i++) {
        const wx0 = i*cell - half
        // Local basin coordinates (identical to world without a frame).
        let x = wx0, z = zWorld
        if (frame) { const l = frame.toLocal({ x: wx0, z: zWorld }); x = l.x; z = l.z }
        const shapeInlet = z > -38 && z < -9 ? inletRibs : null
        const wx = .5*smooth(.87,1,Math.abs(x)/half)
        const otherX = x - Math.sign(x)*size
        // Keep the outer wall blend off the inlet, lake, launch and wildlife
        // shelf. The isolated rock uses its own profile within the lake.
        const useRelief = relief ? smooth(0, 85, Math.max(Math.abs(x) - 170, -z - 380, z - 85)) : 0
        let y: number
        if (rock) {
          // The lake, its shore and the arrival shelf keep the basin's own ground. The
          // floor beyond eases to a periodic meadow so the tile's seam stays exact.
          // The lake shape reads the frame's stretched coordinates; the meadow and the
          // mountains are world-fixed and periodic.
          const sc = frame ? frame.shapeCoords({ x, z }) : { x, z }
          const core = norm(sc.x, (sc.z + 160) * .75)
          const far = 6 + 16 * noise((wx0 / half + 1) * 4, (zWorld / half + 1) * 4, data.seed + 77, 8)
          const mountain = mountainAt(i, j)
          let floor = far, keep = 1
          if (core < 520) {
            let near = shape(sc.x, sc.z)
            if (wet.inside > 0) for (const islet of islets) near = Math.max(near, isletHeight(x, z, islet, data.seed, near))
            const t = smooth(330, 520, core)
            floor = lerp(near, far, t)
            // Mountain ground eases up from the shore over a run that grows with its height,
            // so the far shore climbs as a slope instead of standing as a wall at the water.
            keep = lerp(smooth(2, Math.min(180, 30 + 2.2 * mountain), -wet.inside), 1, t) * smooth(58, 140, norm(x, z - pad.z))
          }
          y = floor + mountain * keep
          // Mark the lake (islets included) and where the bank may be eased: not the inlet
          // mouth with its animal lanes and shelf, and not the seeded rocky stretches.
          if (core < 520) {
            if (wet.inside > 0) lakeCells[j * n + i] = 1
            else if (!(Math.abs(x) < 45 && z > -80)) {
              const ax = sc.x, az = sc.z + 185, al = norm(ax, az) || 1
              bankFree[j * n + i] = 1 - smooth(.64, .7, noise(ax / al * 2.2 + 5, az / al * 2.2 + 5, data.seed + 313))
            }
          }
        } else if (relief && useRelief === 1) {
          y = relief(x, z)
        } else {
          y = sample(x,z)
          if (wx) y = lerp(y,sample(otherX,z),wx)
          if (wz) {
            const across = sample(x,otherZ)
            y = lerp(y, wx ? lerp(across,sample(otherX,otherZ),wx) : across,wz)
          }
          if (relief && useRelief > 0) y = lerp(y, relief(x, z), useRelief)
        }
        // A low shelf behind the inlet with a smooth transition to the strand.
        const distance = norm(x,z-pad.z)
        if(distance < 53) {
          const falloff = smooth(26, z<pad.z ? 34+19*smooth(-5,16,z) : 53, distance)
          y = lerp(2.45,y,falloff)
        }
        if (shapeInlet && Math.abs(x) >= 20 && Math.abs(x) < 36) y = shapeInlet(x, z, y)
        heights[j*n+i] = y
        if(y>summit){summit=y;sx=wx0;sz=zWorld}
      }
    }
    lap('grid')
    if (rock) {
      const fromWater = easeBanks(heights, n, cell, lakeCells, bankFree)
      lap('banks')
      // The far-shore buttress stands over everything near it, after the shore fade and the
      // bank easing, so neither can soften its face.
      const buttress = frame?.buttress
      if (buttress) {
        const reach = buttress.width / 2 + buttress.depth + 300
        const ci = Math.round((buttress.foot.x + half) / cell), cj = Math.round((buttress.foot.z + half) / cell)
        const span = Math.ceil(reach / cell), m = n - 1
        for (let dj = -span; dj <= span; dj++) for (let di = -span; di <= span; di++) {
          const i = ((ci + di) % m + m) % m, j = ((cj + dj) % m + m) % m
          const wx = i * cell - half, wz = j * cell - half
          const h = buttressHeight(buttress, frame!.toLocal({ x: wx, z: wz }))
          const k = j * n + i
          // Dry land only: the rock rises from the shore and never stands in the lake, so the
          // waterline, the islets and the frame's outline stay put.
          if (!(h > 0) || lakeCells[k]) continue
          // Within 30 m of the water the rock is held to a talus apron (grade .7 from 6 m
          // inland) rather than a scaled fillet, which stood as a fluted wall along the shore.
          // Beyond, the cap rises at grade 5, steeper than the face, so the face keeps its form.
          const d = fromWater[k]
          const y = Math.min(buttress.foot.y + h, .7 * Math.min(Math.max(0, d - 6), 24) + 5 * Math.max(0, d - 30))
          if (y > heights[k]) heights[k] = Math.fround(y)
        }
      }
      lap('buttress')
      limitSteps(heights, n, 60)
      lap('steps')
      summit = -Infinity
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const y = heights[j * n + i]
        if (y > summit) { summit = y; sx = i * cell - half; sz = j * cell - half }
      }
    }
    layout.summitHeight = summit
    layout.spawnRadius = norm(sx,sz-pad.z)
    Object.assign(layout.volcano, {x:sx,z:sz,height:summit,calderaRadius:0,lipHeight:summit,floorHeight:summit})
  }
}
