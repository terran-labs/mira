import type { SierraBasinFrame } from './glacialBasinFrame'

const clamp = (x: number) => Math.min(1, Math.max(0, x))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

function random(x: number, z: number, seed: number) {
  let key = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(seed, 15731)
  key = Math.imul(key ^ (key >>> 13), 1274126177)
  return ((key ^ (key >>> 16)) >>> 0) / 4294967296
}

// The tile is [-1, 1) in both axes. Wrap before adding seed and strike offsets
// so the two copies of each endpoint run through the same arithmetic.
const wrap = (x: number) => x - 2 * Math.floor((x + 1) * .5)
const cycle = (i: number, period: number) => period ? ((i % period) + period) % period : i

function noise(x: number, z: number, seed: number, periodX: number, periodZ = 0) {
  const i = Math.floor(x), j = Math.floor(z)
  const u = smooth(0, 1, x - i), v = smooth(0, 1, z - j)
  const a = cycle(i, periodX), b = cycle(i + 1, periodX)
  const c = cycle(j, periodZ), d = cycle(j + 1, periodZ)
  return mix(mix(random(a, c, seed), random(b, c, seed), u),
    mix(random(a, d, seed), random(b, d, seed), u), v)
}

type Crest = readonly [station: number, offset: number, height: number]

function connected(a: number, b: number) {
  // Rounded junction between separate drainage faces, without an elevated
  // skirt where both contributions have already tapered out.
  const width = 60 * smooth(0, 95, a) * smooth(0, 95, b)
  const overlap = width - Math.abs(a - b)
  return Math.max(a, b) + (overlap > 0 ? overlap * overlap / (4 * width) : 0)
}

// Lake-facing shoulders differ in length and crest height. The western crest
// reads as one broad wall. Its opposite shoulder steps down into the saddle.
const cirqueWest: readonly Crest[] = [
  [-1, .66, 238], [-.86, .57, 340], [-.73, .45, 578], [-.57, .39, 561],
  [-.44, .48, 442], [-.32, .61, 206], [-.08, .76, 100], [.18, .70, 176],
  [.40, .62, 405], [.66, .57, 351], [.84, .63, 215], [1, .66, 238],
]
const cirqueEast: readonly Crest[] = [
  [-1, .64, 270], [-.87, .59, 433], [-.70, .53, 397], [-.56, .62, 265],
  [-.37, .73, 158], [-.11, .73, 190], [.14, .68, 267], [.36, .60, 337],
  [.55, .49, 493], [.72, .59, 362], [.86, .65, 220], [1, .64, 270],
]
// Bring the eastern buttress forward for the narrow lake view, leaving
// the drainage west of its broad crown recessed.
const cirqueRear: readonly Crest[] = [
  [-1, .85, 227], [-.66, .86, 402], [-.45, .85, 491], [-.25, .91, 347],
  [-.07, .94, 195], [.015, .90, 258], [.105, .82, 466], [.23, .81, 494],
  [.31, .86, 403], [.44, .90, 343], [.59, .87, 309], [1, .85, 227],
]

function rearCragRim(seed: number): readonly Crest[] {
  const rim: readonly Crest[] = [
    cirqueRear[5], cirqueRear[6],
    [.155, .846, 433], [.195, .825, 475], cirqueRear[7],
    [.275, .850, 421], cirqueRear[8], cirqueRear[9],
  ]
  return rim.map<Crest>(([station, offset, height], i) => {
    if (i === 0 || i === rim.length - 1) return rim[i]
    const gap = Math.min(station - rim[i - 1][0], rim[i + 1][0] - station)
    // Move each secondary station by less than a fifth of its closer gap.
    // The inherited main crown and both ends anchor the silhouette.
    const stagger = station === .23 ? 0 : gap * .36 * (random(i, 73, seed) - .5)
    const setback = .032 * (random(i, 127, seed) - .5)
    return [station + stagger, offset + setback, height]
  })
}

function crestSegment(line: readonly Crest[], station: number): number {
  let i = 0
  while (i < line.length - 2 && station > line[i + 1][0]) i++
  return i
}

function sculptCirqueWall(
  across: number, along: number, seed: number, line: readonly Crest[], frontWidth: number, wall: number,
  rim?: readonly Crest[],
) {
  const station = wrap(along)
  const phase = (station + 1) * .5
  const i = crestSegment(line, station)
  const [a, offsetA, heightA] = line[i], [b, offsetB, heightB] = line[i + 1]
  const t = smooth(a, b, station)
  const crestBend = noise(phase * 7, 13, seed, 7) - .5
  const cross = wrap(across - mix(offsetA, offsetB, t) - crestBend * .070)
  const width = mix(frontWidth, .36, smooth(-.055, .055, cross))
  const flank = Math.abs(cross) / width
  if (flank >= 1.23) return 0

  // Rounded crest, abrupt front ramparts and one broad debris slope. The
  // joint field cuts back individual sections of wall and dies at the crest.
  const ribs = noise(phase * 23 + cross * 3, cross * 4.2, seed + 59, 23)
  const recess = smooth(.48, .84, ribs)
  const r = flank + recess * .15 * smooth(.13, .37, flank)
  const crown = .24 * (1 - smooth(.05, .42, r))
  const cap = (wall + .12) * (1 - smooth(.49, .60, r))
  const ledge = (.28 - wall) * (1 - smooth(.70, .83, r))
  const talus = .36 * (1 - smooth(.65, 1.21, flank + crestBend * .028))
  const lip = smooth(.27, .42, flank) * (1 - smooth(.83, 1.11, flank))
  const height = mix(heightA, heightB, t) * (1 + crestBend * .11)
  const original = Math.max(0, height * (crown + cap + ledge + talus) - recess * lip * 38)
  if (!rim || station <= .055 || station >= .44 || flank >= .90) return original

  // Sculpt the upper eastern buttress only. Blend into the original talus,
  // rear flank and saddle before any change reaches their edges.
  const cragWeight = smooth(.055, .092, station) * (1 - smooth(.33, .44, station)) *
    (1 - smooth(.69, .90, flank)) * (1 - smooth(.12, .28, cross))
  const j = crestSegment(rim, station)
  const [ra, oa, ha] = rim[j], [rb, ob, hb] = rim[j + 1]
  const rt = smooth(ra, rb, station)
  const cragCross = wrap(across - mix(oa, ob, rt) - crestBend * .070)
  const cragFlank = Math.abs(cragCross) / mix(frontWidth, .36, smooth(-.055, .055, cragCross))
  const panel = noise(phase * 13, 27, seed + 107, 13) - .5
  const face = cragFlank + recess * .11 * smooth(.14, .40, cragFlank)
  const upper = .24 * (1 - smooth(.105 + panel * .09, .29 + panel * .11, face))
  const wallBreak = .49 + panel * .11
  const upright = (wall + .12) * (1 - smooth(wallBreak - .024, wallBreak + .052, face))
  const shelfBreak = .72 + panel * .09 + .075 * recess
  const stepped = 1 - smooth(shelfBreak - .032, shelfBreak + .058, face)
  const apron = 1 - smooth(.55, .91, face)
  const shoulder = (.28 - wall) * mix(apron, stepped, smooth(.28, .72, ribs))
  const cragTalus = .36 * (1 - smooth(.66, 1.21, cragFlank + crestBend * .028))
  const rimHeight = Math.min(height, mix(ha, hb, rt) * (1 + crestBend * .11))
  const remnant = Math.max(0, rimHeight * (upper + upright + shoulder + cragTalus) - recess * lip * 31)
  return mix(original, remnant, cragWeight)
}

/** Recess the lower face around inherited ribs and leave debris fans between the cuts. */
function makeWallCuts(line: readonly Crest[], frontWidth: number, seed: number) {
  const count = 10
  const joints = Array.from({ length: count + 1 }, (_, i) => {
    if (i === 0 || i === count) return i
    return i + (random(i, 201, seed) - .5) * .58
  })
  const panels = Array.from({ length: count }, (_, i) => ({
    offset: (random(i, 203, seed) - .5) * .26,
    strike: (random(i, 205, seed) - .5) * .48,
    breakAt: .47 + random(i, 207, seed) * .20,
    cut: 15 + random(i, 211, seed) * 17,
    apron: 11 + random(i, 213, seed) * 16,
    spread: .10 + random(i, 217, seed) * .16,
    toe: 1.02 + random(i, 219, seed) * .15,
  }))
  return (across: number, along: number, weight: number): number => {
    if (weight <= 0) return 0
    const station = wrap(along)
    const phase = (station + 1) * .5
    const crest = crestSegment(line, station)
    const [a, offsetA] = line[crest], [b, offsetB] = line[crest + 1]
    const bend = noise(phase * 7, 13, seed, 7) - .5
    const cross = wrap(across - mix(offsetA, offsetB, smooth(a, b, station)) - bend * .070)
    const width = mix(frontWidth, .36, smooth(-.055, .055, cross))
    const flank = Math.abs(cross) / width
    if (flank < .40 || flank >= 1.22) return 0

    const position = phase * count
    let i = Math.min(count - 1, Math.floor(position))
    if (position < joints[i]) i--
    else if (i + 1 < count && position >= joints[i + 1]) i++
    const panel = panels[i]
    const t = (position - joints[i]) / (joints[i + 1] - joints[i])
    const edge = smooth(0, .24, t) * (1 - smooth(.76, 1, t))
    const axis = t - .5 - panel.offset - (flank - .70) * panel.strike

    // The ledge breaks across the fall line. Bend the scar and let it die
    // against the remaining rock instead of drawing it along the whole wall.
    const step = panel.breakAt + axis * panel.strike
    const head = smooth(step, step + .16, flank) * (1 - smooth(step + .18, step + .36, flank))
    const face = head * (1 - smooth(.12, .43, Math.abs(axis))) * panel.cut

    // Preserve a broad, tapering core of debris. Unequal channels carve the
    // edges and break the otherwise continuous foot of the wall.
    const fall = smooth(.68, 1.13, flank)
    const fanWidth = .17 + panel.spread * fall
    const fan = clamp(1 - Math.abs(axis - panel.strike * .40 * fall) / fanWidth)
    const toe = panel.toe - .10 * (1 - fan)
    const skirt = smooth(.72, .91, flank) * (1 - smooth(toe - .14, toe + .06, flank))
    const apron = skirt * (1 - .88 * fan) * panel.apron
    const lowerFace = smooth(.40, .52, flank) * (1 - smooth(1.13, 1.22, flank))
    return (face + apron) * edge * lowerFace * weight * mix(1, .58, smooth(.035, .16, cross))
  }
}

/** The glacial relief at the native collision spacing. The basin pass
 * retains the original inlet, wildlife ground and arrival shelf. */
export function makeGraniticRelief(seed: number, half: number) {
  const shift = (random(11, 31, seed) - .5) * .095
  const bend = (random(19, 27, seed) - .5) * .14
  const heightScale = .84 + .16 * Math.sqrt(half / 1024)
  const westHeight = .92 + .18 * random(11, 19, seed)
  const eastHeight = .89 + .22 * random(11, 21, seed)
  const rim = rearCragRim(seed + 419)
  const westCut = makeWallCuts(cirqueWest, .35, seed)
  const eastCut = makeWallCuts(cirqueEast, .29, seed + 173)
  const rearCut = makeWallCuts(cirqueRear, .25, seed + 419)
  return (x: number, z: number): number => {
    const u = wrap(x / half), v = wrap(z / half)
    const west = sculptCirqueWall(-u + shift, v + bend, seed, cirqueWest, .35, .26) * westHeight
    const east = sculptCirqueWall(u - shift, v - bend * .76, seed + 173, cirqueEast, .29, .14) * eastHeight
    const rear = sculptCirqueWall(-v, u - bend, seed + 419, cirqueRear, .25, .17, rim)
    // Keep the connecting valley open where the side-wall toes and their
    // wrapped copies meet. The rear range supplies the lower skyline here.
    const alongSaddle = 1 - smooth(.27, .51, Math.abs(wrap(v + .80)))
    const acrossSaddle = 1 - smooth(.07, .24, Math.abs(wrap(u - shift * .55)))
    const saddle = alongSaddle * acrossSaddle
    const flank = connected(west, east) * (1 - saddle)
    const px = (u + 1) * .5, pz = (v + 1) * .5
    const meadow = 12 + 17 * noise(px * 8, pz * 8, seed + 33, 8, 8)
      + 5 * noise(px * 24, pz * 24, seed + 99, 24, 24)
    const original = meadow + connected(flank, rear) * heightScale
    const strongest = Math.max(west * (1 - saddle), east * (1 - saddle), rear)
    // Recess only established lower slopes. The valley floor and all heights
    // above 330 m keep their original samples, and no cut can add height.
    if (strongest <= 16 || original >= 330 || saddle >= .58) return original
    const lowerWall = smooth(16, 47, strongest) * (1 - smooth(235, 330, original))
      * (1 - smooth(.08, .58, saddle))
    const cut = Math.max(
      westCut(-u + shift, v + bend, smooth(.66, 1, west * (1 - saddle) / strongest)),
      eastCut(u - shift, v - bend * .76, smooth(.66, 1, east * (1 - saddle) / strongest)),
      rearCut(-v, u - bend, smooth(.66, 1, rear / strongest)),
    )
    return original - Math.min(cut * lowerWall, (strongest - 16) * .55)
  }
}

// ---------------------------------------------------------------------------------------
// Glacial landform, Alpine revision 1 (#762)
// ---------------------------------------------------------------------------------------
// Granite mountains around an irregular valley the ice left behind. Two or three chains of
// ridges, linked by passes and buttressed by foothills, carry the massifs; the highest, most
// serrated chain stands farthest from the lake as the backdrop. Each massif is bounded by a
// few large faces struck along the joint sets drawn by the Sierra stone shader
// (sierraJointInputs), so its big planes and the shader's cracks agree. A face is sheer from
// talus to crest, stepped by ledges, broken scree, or a ramp a vehicle can climb to a
// shoulder; summits tilt towards a long back slope and carry their own relief. Gullies cut
// the faces, moraines spread from the wall feet, and the valley floor rolls with knolls,
// benches, hollows and stream courses. All work is in metres on the nominal 2048 m tile.

type Pt = { x: number; z: number }
const enum Face { Sheer, Stepped, Ramp, Scree }
interface Plane {
  nx: number; nz: number; d: number; kind: Face
  apron: number; grade: number; ledges: { at: number; width: number }[]
  /** Ramp faces: a tongue at a driving grade up to a shoulder, then the upper slope. */
  bench?: { height: number; width: number; grade: number }
  /** Gullies and chimneys: slots cut back into the face from talus to crest. */
  slots: { at: number; width: number; depth: number }[]
  /** The face bows out by about span^2 / 8 bow over its width and wanders along it. */
  bow: number; wander: number; salt: number
  /** Tabulated noise along the face, built on first use. */
  wanderAt?: (along: number) => number; gradeAt?: (along: number) => number; ribAt?: (along: number) => number
}

const FACE_SPAN = 1100
function gradeNoise(p: Plane, along: number) {
  p.gradeAt ??= tabulate(u => noise(u / 170 + 31, p.salt * .37, p.salt, 0), -FACE_SPAN, FACE_SPAN)
  return p.gradeAt(along)
}

/** Angular vertical dihedral rib/flute relief along a granite cliff face (revision 1 Yosemite massing). */
function ribRelief(p: Plane, along: number) {
  p.ribAt ??= tabulate(u => {
    const a = 1 - 2 * Math.abs(noise(u / 74 + 17, p.salt * .19, p.salt + 41, 0) - .5)
    const b = 1 - 2 * Math.abs(noise(u / 34 + 9, p.salt * .53, p.salt + 89, 0) - .5)
    // Sharp protruding vertical granite ribs separated by deep V-creased dihedral clefts.
    return (a * a * .68 + b * b * .32) - .46
  }, -FACE_SPAN, FACE_SPAN)
  return p.ribAt(along)
}
interface Massif {
  x: number; z: number; reach: number; planes: Plane[]
  top: number; tilt: Pt; relief: number
  horn?: { x: number; z: number; h: number; faces: { nx: number; nz: number; grade: number }[] }
  skirt: { height: number; reach: number }
  notch: { depth: number; axis: Pt; salt: number; width?: number }
  corner: number
  dome?: { ux: number; uz: number; ru: number; rv: number; h: number; shells: number; pluck: number }
  /** A ridgeline arm: level across, falling along dir at a driving grade. */
  slope?: { dir: Pt; start: number; grade: number; half: number }
  salt: number
}
interface Chain {
  pts: Pt[]; cum: number[]; closed: boolean
  /** Per segment: start x, z, wrapped delta x, z, squared length. */
  segs: Float64Array
  /** For each 32 m lattice cell, the only segments that can be nearest within it. */
  cellStart: Int32Array; cellSegs: Int32Array
  crest: (s: number) => number
  teeth: (s: number) => number
  /** 0 on a rough flank, 1 across a pass where the saddle is drivable. */
  pass: (s: number) => number
  flank: number; crestWidth: number; foot: { height: number; reach: number }
  sheerSide: number; salt: number
  /** Tallest a tooth can stand above the crest. */
  serration: number
  /** A few gullies (depth > 0) and buttresses (depth < 0) down the flanks, at irregular
   * spacing and of very different widths: the flank's large structure, sorted by station. */
  features: { at: number; width: number; depth: number }[]
  /** Noise along the chain at roughly this wavelength, seamless round a closed chain. */
  along: (s: number, wavelength: number, row: number, extra: number) => number
}
interface Moraine { a: Pt; b: Pt; c: Pt; height: number; width: number }

const NOMINAL_HALF = 1024
const TILE = 2 * NOMINAL_HALF
/** Nearest copy of an offset on the wrapped nominal tile. */
const image = (d: number) => d - TILE * Math.floor((d + NOMINAL_HALF) / TILE)
const norm2 = (x: number, z: number) => Math.sqrt(x * x + z * z)
const unit = (x: number, z: number): Pt => { const l = norm2(x, z) || 1; return { x: x / l, z: z / l } }

// Horizontal normals of the shader's two joint sets: side (8, 32) and (-8, 8), rear (32, -8)
// and (8, 8). Faces strike along these joints, with both signs.
const JOINTS: Pt[] = [unit(8, 32), unit(-8, 8), unit(32, -8), unit(8, 8)]

/** A 1D function sampled every `step` metres over [lo, hi] and read back by linear
 * interpolation: the noise along a face or a chain, built once instead of per sample. */
function tabulate(fn: (u: number) => number, lo: number, hi: number, step = 2) {
  const count = Math.ceil((hi - lo) / step) + 2, table = new Float64Array(count)
  for (let i = 0; i < count; i++) table[i] = fn(lo + i * step)
  return (u: number) => {
    const f = (u - lo) / step, i = Math.max(0, Math.min(count - 2, Math.floor(f))), w = Math.min(1, Math.max(0, f - i))
    return table[i] + (table[i + 1] - table[i]) * w
  }
}

/** Height a plane allows at inward distance t (negative outside it, over its talus). */
function planeHeight(p: Plane, t: number, along: number): number {
  for (const slot of p.slots) {
    // Crisp V-shaped dihedral chimney cut back into the cliff face.
    const k = 1 - smooth(slot.width * .12, slot.width * .46 + 4, Math.abs(along - slot.at))
    t -= slot.depth * k * k
  }
  if (p.kind === Face.Ramp) {
    const b = p.bench!
    // Below the bench the ramp climbs at its driving grade; past the bench the upper slope
    // takes over. The ramp line does not continue upward, or it would cap the whole mass.
    if (t < 0) return Math.max(0, b.height + t * p.grade)
    return Math.max(b.height, b.height + (t - b.width) * b.grade)
  }
  // Vertical Yosemite granite ribs & dihedral flutes projecting boldly from sheer/stepped faces.
  if (p.kind === Face.Sheer || p.kind === Face.Stepped) {
    t += 22 * ribRelief(p, along) * smooth(-p.apron * .25, 20, t)
  }
  const apronH = .42 * p.apron
  if (t < -p.apron) return 0
  if (t < 0) { const u = 1 + t / p.apron; return apronH * u * Math.sqrt(u) }
  const grade = p.grade * (.72 + .62 * gradeNoise(p, along))
  if (p.kind === Face.Scree) return apronH + t * grade
  let h = apronH + t * grade
  // A ledge at height L of width W: min(f(t), max(L, f(t - W))).
  for (const ledge of p.ledges) h = Math.min(h, Math.max(ledge.at, apronH + (t - ledge.width) * grade))
  return h
}

/** Closest point on a chain: distance, arc length and which side. */
const LATTICE = 64, LATTICE_CELL = TILE / LATTICE

function latticeCell(x: number, z: number) {
  const i = Math.min(LATTICE - 1, Math.floor((image(x) + NOMINAL_HALF) / LATTICE_CELL))
  const j = Math.min(LATTICE - 1, Math.floor((image(z) + NOMINAL_HALF) / LATTICE_CELL))
  return j * LATTICE + i
}

function segmentDistance2(g: Float64Array, i: number, x: number, z: number) {
  const o = i * 5
  const qx = image(x - g[o]), qz = image(z - g[o + 1])
  const dx = g[o + 2], dz = g[o + 3], den = g[o + 4]
  const t = den > 0 ? clamp((qx * dx + qz * dz) / den) : 0
  const ex = qx - dx * t, ez = qz - dz * t
  return ex * ex + ez * ez
}

/** Candidate lists: a segment farther from a cell's centre than the nearest one plus the
 * cell's diagonal can never be the nearest anywhere in that cell. */
function buildLattice(g: Float64Array) {
  const segments = g.length / 5, lists: number[][] = []
  // Wide enough to include every segment the distance blend in onChain can reach.
  const slack = LATTICE_CELL * Math.SQRT2 + CHAIN_BLEND
  for (let j = 0; j < LATTICE; j++) for (let i = 0; i < LATTICE; i++) {
    const x = -NOMINAL_HALF + (i + .5) * LATTICE_CELL, z = -NOMINAL_HALF + (j + .5) * LATTICE_CELL
    const d = new Float64Array(segments)
    let min = Infinity
    for (let k = 0; k < segments; k++) { d[k] = Math.sqrt(segmentDistance2(g, k, x, z)); if (d[k] < min) min = d[k] }
    const list: number[] = []
    for (let k = 0; k < segments; k++) if (d[k] <= min + slack) list.push(k)
    lists.push(list)
  }
  const cellStart = new Int32Array(LATTICE * LATTICE + 1)
  for (let c = 0; c < lists.length; c++) cellStart[c + 1] = cellStart[c] + lists[c].length
  const cellSegs = new Int32Array(cellStart[lists.length])
  lists.forEach((list, c) => cellSegs.set(list, cellStart[c]))
  return { cellStart, cellSegs }
}

const nearest = { d: 0, s: 0, side: 1, lean: 0 }

/** The nearest point on a chain, written into one shared result to keep sampling allocation
 * free. Read its fields before the next call. */
function onChain(c: Chain, x: number, z: number) {
  let best = Infinity, s = 0, side = 1, lean = 0, count = 0
  const g = c.segs, cell = latticeCell(x, z)
  for (let n = c.cellStart[cell], end = c.cellStart[cell + 1]; n < end; n++) {
    const i = c.cellSegs[n]
    const o = i * 5
    const qx = image(x - g[o]), qz = image(z - g[o + 1])
    const dx = g[o + 2], dz = g[o + 3], den = g[o + 4]
    const t = den > 0 ? clamp((qx * dx + qz * dz) / den) : 0
    const ex = qx - dx * t, ez = qz - dz * t, d2 = ex * ex + ez * ez
    segmentStations[count] = c.cum[i] + t * (c.cum[i + 1] - c.cum[i])
    segmentDistances[count++] = d2
    if (d2 < best) {
      best = d2
      s = c.cum[i] + t * (c.cum[i + 1] - c.cum[i])
      const cross = dx * ez - dz * ex
      side = cross >= 0 ? 1 : -1
      // Signed sine of the angle off the segment: 0 straight off its end, so a flank that
      // differs by side changes smoothly round the chain's ends instead of along a line.
      lean = d2 > 0 && den > 0 ? cross / Math.sqrt(den * d2) : 0
    }
  }
  // The polyline's distance field creases wherever the nearest segment changes, every
  // vertex along a bend. On a flank those creases read as an even comb of folds, so blend
  // the segments within CHAIN_BLEND of the nearest with a polynomial smooth minimum.
  const nearestD = Math.sqrt(best)
  let second = Infinity, ties = 0
  for (let k = 0; k < count; k++) {
    const dk = segmentDistances[k]
    if (dk === best) { if (++ties > 1) second = best }
    else if (dk < second) second = dk
  }
  if (!(Math.sqrt(second) - nearestD < CHAIN_BLEND)) {
    nearest.d = nearestD; nearest.s = s; nearest.side = side; nearest.lean = lean
    return nearest
  }
  let d = nearestD, self = false
  for (let k = 0; k < count; k++) {
    if (!self && segmentDistances[k] === best) { self = true; continue }
    const di = Math.sqrt(segmentDistances[k])
    const h = CHAIN_BLEND - Math.abs(d - di)
    if (h > 0) d = Math.min(d, di) - h * h / (4 * CHAIN_BLEND)
  }
  // The station jumps at the same creases; take a blend of the near segments' stations,
  // weighted like the distance blend, unwrapped across a closed chain's closing point.
  const length = c.cum[c.cum.length - 1]
  let weight = 0, sum = 0
  for (let k = 0; k < count; k++) {
    const gap = Math.sqrt(segmentDistances[k]) - nearestD
    if (gap >= CHAIN_BLEND) continue
    const w = (CHAIN_BLEND - gap) * (CHAIN_BLEND - gap)
    let sk = segmentStations[k]
    if (c.closed) sk += length * Math.round((s - sk) / length)
    weight += w; sum += w * sk
  }
  if (weight > 0) s = sum / weight
  if (c.closed) s -= length * Math.floor(s / length)
  nearest.d = Math.max(0, d); nearest.s = s; nearest.side = side; nearest.lean = lean
  return nearest
}

const CHAIN_BLEND = 14
const segmentDistances = new Float64Array(512)
const segmentStations = new Float64Array(512)

const scratch = new Float64Array(16)

/** `frame` places the composition round a seeded basin (sierraBasinFrame); without one the
 * basin stands at today's fixed coordinates. `stretch` is world metres per nominal metre. */
export function makeGlacialLandform(seed: number, frame?: SierraBasinFrame, stretch = 1) {
  const r = (i: number, j = 0) => random(i, j + 7001, seed)
  let salt = 100
  const next = () => r(salt++)
  const pn = (x: number, z: number, k: number, extra: number) =>
    noise(((x / NOMINAL_HALF) + 1) * .5 * k, ((z / NOMINAL_HALF) + 1) * .5 * k, seed + extra, k, k)
  const nominal = (p: Pt): Pt => ({ x: image(p.x / stretch), z: image(p.z / stretch) })
  const lake = frame ? nominal(frame.lake.centre) : { x: 0, z: -185 }
  const fromLake = frame
    ? (x: number, z: number) => {
      // Distance on the lake's ellipse, which lies along the turned basin axis. Take the
      // nearest of the neighbouring tile copies in that metric: picking the copy by world
      // axes first leaves a straight step 1024 m from the lake, a ruler-straight wall.
      const span = TILE * stretch, hx = frame.heading.x, hz = frame.heading.z
      const centre = frame.lake.centre
      let dx = x * stretch - centre.x, dz = z * stretch - centre.z
      dx -= span * Math.floor((dx + span / 2) / span); dz -= span * Math.floor((dz + span / 2) / span)
      let best = Infinity
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const ox = dx + i * span, oz = dz + j * span
        const lx = -ox * hz + oz * hx, lz = -(ox * hx + oz * hz)
        const e = lx * lx + lz * .72 * lz * .72
        if (e < best) best = e
      }
      return Math.sqrt(best) / stretch
    }
    : (x: number, z: number) => norm2(image(x - lake.x), image(z - lake.z) * .72)
  const jitter = (n: Pt, j: number) => unit(n.x - n.z * j, n.z + n.x * j)
  // Players arrive looking north across the lake (the darkroom's lake pose looks along VIEW).
  /** A point `dist` out from the lake in world direction `dir`, measured on the lake's own
   * ellipse (long along the basin axis). Without a frame the axis is world z. */
  const aroundLake = (dir: Pt, dist: number): Pt => {
    if (!frame) return { x: lake.x + dir.x * dist, z: lake.z + dir.z * dist / .72 }
    const h = frame.heading
    // Local components of the world direction, scaled along the axis, then back to world.
    const lx = -dir.x * h.z + dir.z * h.x, lz = -(dir.x * h.x + dir.z * h.z) / .72
    const back = frame.dirToWorld({ x: lx, z: lz })
    return { x: image(lake.x + back.x * dist), z: image(lake.z + back.z * dist) }
  }
  const VIEW = frame ? unit(frame.view.dirX, frame.view.dirZ) : unit(156.9, -865.9)
  const eye = frame ? nominal(frame.view.eye) : { x: 1.7, z: -4.2 }
  const bearing = (tan: number) => unit(VIEW.x - VIEW.z * tan, VIEW.z + VIEW.x * tan)
  const facing = (to: Pt) => {
    let best = JOINTS[0], score = -2
    for (const j of JOINTS) for (const n of [j, { x: -j.x, z: -j.z }]) {
      const d = n.x * to.x + n.z * to.z
      if (d > score) { score = d; best = n }
    }
    return best
  }

  let faceFeatures = 0
  const makePlane = (n: Pt, d: number, kind: Face): Plane => {
    const plane: Plane = {
      nx: n.x, nz: n.z, d, kind,
      apron: kind === Face.Ramp ? 0 : 50 + 90 * next(),
      grade: kind === Face.Ramp ? .25 + .05 * next() : kind === Face.Scree ? 1.4 + .8 * next() : 2.8 + 1.6 * next(),
      ledges: [], slots: [], bow: 1 / (1400 + 2600 * next()), wander: 14 + 30 * next(), salt: (seed + 7800 + salt) | 0,
    }
    if (kind === Face.Ramp) plane.bench = { height: 60 + 60 * next(), width: 40 + 50 * next(), grade: .26 + .1 * next() }
    if (kind === Face.Stepped) {
      const count = 2 + Math.floor(next() * 2)
      for (let k = 0; k < count; k++) plane.ledges.push({ at: 55 + (k + .25 + .4 * next()) * (250 / count), width: 10 + 24 * next() })
    } else if (kind === Face.Sheer) {
      // One crisp mid-to-upper horizontal exfoliation bench on sheer faces so cliffs carry architectural shelves.
      plane.ledges.push({ at: 155 + 95 * r(32100 + faceFeatures), width: 11 + 14 * r(32200 + faceFeatures) })
    }
    if (kind === Face.Sheer || kind === Face.Stepped || kind === Face.Scree) {
      const gullies = Math.floor(next() * 3.4)
      // Keep the draws (each world's composition depends on their order) but give the
      // features very different widths and depths, some standing out as buttresses.
      for (let k = 0; k < gullies; k++) {
        const at = (next() - .5) * d * 1.4, u = next(), v = next(), w = r(31000 + faceFeatures++)
        plane.slots.push({ at, width: 50 + 130 * u * u, depth: w < .7 ? 10 + 40 * v : -(8 + 20 * v) })
      }
    }
    return plane
  }

  /** A massif footprint: a sheer front, a long back ramp to a shoulder, two flanks and
   * sometimes a dihedral corner. Its summit tilts towards the back ramp. */
  const massif = (x: number, z: number, front: Pt, long: number, wide: number, top: number, sheer: number, backRamp: boolean): Massif => {
    const side = { x: -front.z, z: front.x }
    const flank = () => next() < sheer ? (next() < .5 ? Face.Sheer : Face.Stepped) : Face.Scree
    const planes = [
      makePlane(jitter(front, (next() - .5) * .14), long * (.8 + .3 * next()), next() < .6 ? Face.Sheer : Face.Stepped),
      makePlane(jitter({ x: -front.x, z: -front.z }, (next() - .5) * .14), long * (.9 + .3 * next()), backRamp ? Face.Ramp : flank()),
      makePlane(jitter(side, (next() - .5) * .2), wide * (.8 + .4 * next()), flank()),
      makePlane(jitter({ x: -side.x, z: -side.z }, (next() - .5) * .2), wide * (.8 + .4 * next()), flank()),
    ]
    if (next() < .6) {
      const s = next() < .5 ? side : { x: -side.x, z: -side.z }
      const c = unit(front.x + s.x, front.z + s.z)
      planes.push(makePlane(jitter(c, (next() - .5) * .25), (long + wide) * .5 * (.75 + .3 * next()), flank()))
    }
    const tilt = .08 + .22 * next()
    return {
      x, z, reach: Math.min(1000 - Math.max(long, wide) * 1.4, Math.max(long, wide) * 1.7 + 160 + (backRamp ? 480 : 0)), planes,
      top, tilt: { x: front.x * tilt, z: front.z * tilt }, relief: 40 + 50 * next(),
      skirt: { height: 35 + 55 * next(), reach: Math.max(long, wide) * (.8 + .6 * next()) },
      notch: { depth: next() < .85 ? 24 + 38 * next() : 14 * next(), axis: side, salt: 7300 + salt },
      // Crisp dihedral cleavage corners between intersecting granite joint faces (less rounded pillowing).
      corner: 12 + 22 * next(), salt: 7400 + salt,
    }
  }

  const massifs: Massif[] = []
  const placed: { x: number; z: number; radius: number }[] = []
  const fits = (x: number, z: number, radius: number, gap: number) =>
    !placed.some(p => norm2(image(x - p.x), image(z - p.z)) < p.radius + radius + gap)

  // --- The composed arrival view. Each world opens on one of four compositions, on its own
  // side and at its own distances, so two worlds never greet a player with the same view:
  // a great wall ahead with a flank; an open valley between two flanks with the backdrop
  // through it; a great dome ahead; or a horn standing far ahead over a low shoulder.
  let sideSign = next() < .5 ? -1 : 1
  // With a far-shore buttress framing one side of the view, stand the dominant massif to the
  // other side so the snow peaks rise clear behind it, and put the edge flank on the
  // buttress's side. bearing(+tan) turns towards (-VIEW.z, VIEW.x).
  const buttress = frame?.buttress
  if (buttress) {
    const foot = nominal(buttress.foot)
    const across = image(foot.x - eye.x) * -VIEW.z + image(foot.z - eye.z) * VIEW.x
    sideSign = across > 0 ? -1 : 1
  }
  const opening = Math.floor(next() * 4)
  const dome = (at: Pt, toward: Pt, radius: number, h: number): Massif => ({
    x: at.x, z: at.z, reach: radius * 1.5 + 100, planes: [], top: 1e4, tilt: { x: 0, z: 0 }, relief: 0,
    skirt: { height: 40 + 30 * next(), reach: radius * .9 }, notch: { depth: 0, axis: { x: 1, z: 0 }, salt: 0 }, corner: 0, salt: 7500 + massifs.length,
    dome: { ux: toward.x, uz: toward.z, ru: radius, rv: radius * (.75 + .25 * next()), h, shells: 3 + Math.floor(next() * 2), pluck: .3 + .25 * next() },
  })
  // The game draws this view from point samples 16 to 32 m apart on a phone (clipmap.ts), and
  // nothing past 1024 m. So the world's dominant massif stands dead ahead, its face 480 to
  // 700 m out and 450 to 700 m tall, as a big simple mass whose faces are hundreds of metres
  // across. One nearer wall stands on a flank; the serrated range behind is backdrop only.
  type Kind = 'wall' | 'dome' | 'block' | 'horn'
  const hornOn = (m: Massif, x: number, z: number, h: number) => {
    const hornA = JOINTS[Math.floor(next() * 4)], hornB = { x: -hornA.z, z: hornA.x }
    m.horn = { x, z, h, faces: [hornA, { x: -hornA.x, z: -hornA.z }, hornB, { x: -hornB.x, z: -hornB.z }].map(n => {
      const j = jitter(n, (next() - .5) * .4)
      return { nx: j.x, nz: j.z, grade: 1.1 + .9 * next() }
    }) }
  }
  /** Place a mass whose nearest face stands `front` metres from the arrival eye. */
  const put = (tan: number, front: number, radius: number, kind: Kind, top: number, flank = false) => {
    const dir = bearing(tan)
    const toward = { x: -dir.x, z: -dir.z }
    if (kind === 'dome') {
      const pluck = .3 + .2 * next()
      const at = { x: eye.x + dir.x * (front + pluck * radius), z: eye.z + dir.z * (front + pluck * radius) }
      const d = dome(at, toward, radius, top)
      d.dome!.pluck = pluck
      massifs.push(d)
      placed.push({ x: at.x, z: at.z, radius })
      return
    }
    const long = radius * (kind === 'wall' ? .7 : .8)
    const at = { x: eye.x + dir.x * (front + long), z: eye.z + dir.z * (front + long) }
    const m = massif(at.x, at.z, facing(toward), long, radius, top, kind === 'block' ? .5 : .75, true)
    // A drivable shoulder on the back ramp, then a steep upper slope: the ramp must not cap
    // the mass's height, or a 500 m wall tops out a little above its bench.
    // An independent stream, so the composition's own draws keep their order on every seed.
    m.planes.forEach((p, i) => { if (p.kind === Face.Ramp && p.bench) p.bench.grade = 1.3 + .5 * r(9100 + massifs.length * 8 + i) })
    if (flank) for (const p of m.planes) if (p.kind === Face.Stepped) { p.kind = Face.Sheer; p.ledges = [] }
    // Crest notches wide enough to survive coarse sampling.
    m.notch.width = 70 + 50 * next()
    for (const p of m.planes) for (const slot of p.slots) slot.width = Math.max(slot.width, 40 + 40 * next())
    if (kind === 'horn') hornOn(m, (next() - .5) * radius * .3, (next() - .5) * radius * .3, top + 90 + 120 * next())
    massifs.push(m)
    placed.push({ x: at.x, z: at.z, radius })
  }
  const front = 480 + 220 * next(), height = 450 + 250 * next()
  const ahead = buttress ? sideSign * (.09 + .1 * next()) : sideSign * .12 * next()
  if (opening === 0) put(ahead, front, 300 + 80 * next(), 'wall', height)
  else if (opening === 1) put(ahead, front, 300 + 60 * next(), 'dome', height * .85)
  else if (opening === 2) put(ahead, front, 260 + 60 * next(), 'horn', height - 120)
  else {
    // A split peak: two broad summits with a wide notch between them.
    put(ahead - .14, front, 220 + 40 * next(), 'horn', height - 130)
    put(ahead + .14, front + 40 * next(), 220 + 40 * next(), 'horn', height - 160 - 50 * next())
  }
  // The flank stands at the edge of the desktop frame and out of the narrow phone frame,
  // clear of the shore: one tall mass, not a long stepped rampart.
  put(-sideSign * (.85 + .3 * next()), 420 + 140 * next(), 200 + 60 * next(), next() < .7 ? 'wall' : 'dome', 300 + 140 * next(), true)

  // --- The dominant massif: the central peak, out of the arrival view, with ridgelines.
  let away = unit(next() - .5, next() - .5)
  for (let k = 0; k < 12 && (away.x * VIEW.x + away.z * VIEW.z > .2 || away.x * sideSign * -VIEW.z + away.z * sideSign * VIEW.x > .6); k++) away = unit(next() - .5, next() - .5)
  const cd = 760 + 180 * next()
  let centralTop = 0
  const central = aroundLake(away, cd)
  {
    const front = facing({ x: -away.x, z: -away.z })
    const top = 330 + 50 * next()
    const m = massif(central.x, central.z, front, 210 + 60 * next(), 170 + 50 * next(), top, .75, false)
    m.relief = 18
    centralTop = top
    m.tilt = { x: 0, z: 0 }
    m.horn = { x: front.z * 40, z: -front.x * 40, h: top + 150 + 100 * next(), faces: [] }
    const hornA = JOINTS[Math.floor(next() * 4)], hornB = { x: -hornA.z, z: hornA.x }
    m.horn.faces = [hornA, { x: -hornA.x, z: -hornA.z }, hornB, { x: -hornB.x, z: -hornB.z }].map(n => {
      const j = jitter(n, (next() - .5) * .5)
      return { nx: j.x, nz: j.z, grade: 1.2 + 1.3 * next() }
    })
    massifs.push(m)
    placed.push({ x: central.x, z: central.z, radius: 280 })
    // Ridgelines fall from the shoulder at driving grades; the first points at the lake.
    // One overlook spur runs level towards the lake and ends in a cliff above the valley.
    // The long drivable ridgeline is the mid chain below, round the side of the valley.
    const arms = 1
    for (let k = 0; k < arms; k++) {
      const base = k === 0 ? unit(-away.x, -away.z) : JOINTS[Math.floor(next() * 4)]
      const dir = k === 0 ? base : (next() < .5 ? base : { x: -base.x, z: -base.z })
      let len = 560 + 280 * next()
      // The ridgeline climbs onto the summit shoulder; only the horn stands above it.
      const startH = top + 20
      const grade = .05 + .05 * next()
      // Keep the arm's end well back from the lake.
      for (let q = 0; q < 20 && fromLake(central.x + dir.x * len, central.z + dir.z * len) < 560; q++) len -= 30
      const endH = Math.max(50, startH - grade * len)
      const half = 35 + 35 * next()
      const sideN = { x: -dir.z, z: dir.x }
      const planes = [makePlane(sideN, half, next() < .5 ? Face.Sheer : Face.Stepped), makePlane({ x: -sideN.x, z: -sideN.z }, half, Face.Scree), makePlane(dir, len * .5, Face.Stepped)]
      for (const p of planes) p.bow = 0
      massifs.push({
        x: central.x + dir.x * len * .5, z: central.z + dir.z * len * .5, reach: len * .5 + 300,
        planes,
        top: startH, tilt: { x: 0, z: 0 }, relief: 0, skirt: { height: 30 + 30 * next(), reach: 160 },
        notch: { depth: 0, axis: dir, salt: 0 }, corner: 20, salt: 7600 + k,
        slope: { dir, start: startH, grade: (startH - endH) / len, half: len * .5 },
      })
    }
  }

  // --- Chains: the backdrop range farthest from the lake, and a mid chain through the
  // central peak. Each runs through passes and carries the lesser massifs.
  const chains: Chain[] = []
  const chain = (raw: Pt[], closed: boolean, crestLo: number, crestHi: number, serration: number, passes: number, ridgeline?: { from: number; to: number }) => {
    // Catmull-Rom through the control points, in wrapped coordinates.
    const pts: Pt[] = []
    const m = raw.length, spans = closed ? m : m - 1
    const at = (i: number) => raw[closed ? (i + m) % m : Math.max(0, Math.min(m - 1, i))]
    for (let i = 0; i < spans; i++) {
      const p1 = at(i)
      const rel = (p: Pt) => ({ x: image(p.x - p1.x), z: image(p.z - p1.z) })
      const p0 = rel(at(i - 1)), p2 = rel(at(i + 1)), p3 = rel(at(i + 2))
      for (let k = 0; k < 5; k++) {
        const t = k / 5, t2 = t * t, t3 = t2 * t
        const f = (a: number, c: number, d: number) => .5 * ((-a + c) * t + (2 * a + 4 * c - d) * t2 + (-a - 3 * c + d) * t3)
        pts.push({ x: image(p1.x + f(p0.x, p2.x, p3.x)), z: image(p1.z + f(p0.z, p2.z, p3.z)) })
      }
    }
    if (!closed) pts.push(raw[m - 1])
    const cum = [0]
    const n = pts.length, segments = closed ? n : n - 1
    for (let i = 0; i < segments; i++) {
      const a = pts[i], b = pts[(i + 1) % n]
      cum.push(cum[i] + norm2(image(b.x - a.x), image(b.z - a.z)))
    }
    const length = cum[cum.length - 1]
    const peakSalt = 7700 + chains.length * 13
    const passAt = Array.from({ length: passes }, () => next() * length)
    const passOf = (s: number) => {
      let w = 0
      for (const p of passAt) {
        let d = Math.abs(s - p)
        if (closed) d = Math.min(d, length - d)
        w = Math.max(w, 1 - smooth(60, 190, d))
      }
      return w
    }
    // Serrated crest: sharp teeth every 60 to 130 m on a slowly varying ridge height.
    // A closed chain meets itself: its noise runs a whole number of periods round it.
    const period = closed ? Math.max(1, Math.round(length / 420)) : 0
    const swellAt = (s: number) => noise(closed ? s / length * period : s / 420 + 3, chains.length * 5.1, seed + peakSalt + 1, period)
    const warpPeriod = closed ? Math.max(1, Math.round(length / 260)) : 0
    const toothPeriod = closed ? Math.max(1, Math.round(length / 150)) : 0
    /** The ridge body: a slowly swelling height that drops to each pass. */
    const crest = (s: number) => {
      // A ridgeline falls evenly from the summit shoulder to the valley: a road to the top.
      if (ridgeline) return mix(ridgeline.from, ridgeline.to, s / length) + 8 * (swellAt(s) - .5)
      const swell = swellAt(s)
      return mix(mix(crestLo, crestHi, swell), 130 + 50 * swell, passOf(s))
    }
    /** Serrated teeth stand only on the crest line, every 60 to 130 m. */
    const teeth = (s: number) => {
      if (ridgeline) return 0
      // Uneven spacing, and mostly small teeth with the odd tall spire.
      const warp = noise(closed ? s / length * warpPeriod : s / 260, 7, seed + peakSalt + 4, warpPeriod)
      const u = (closed ? s / length * toothPeriod : s / 150) + 1.6 * warp
      const iu = Math.floor(u), f = u - iu
      const i = closed ? ((iu % toothPeriod) + toothPeriod) % toothPeriod : iu
      const lean = .25 + .5 * random(i, 2, seed + peakSalt)
      const tooth = f < lean ? f / lean : (1 - f) / (1 - lean)
      const a = random(i, 1, seed + peakSalt)
      return a * a * serration * 1.1 * Math.sqrt(tooth) * (1 - passOf(s))
    }
    const alongTables = new Map<number, (u: number) => number>()
    const segs = new Float64Array(segments * 5)
    for (let i = 0; i < segments; i++) {
      const a = pts[i], b = pts[(i + 1) % n], dx = image(b.x - a.x), dz = image(b.z - a.z)
      segs.set([a.x, a.z, dx, dz, dx * dx + dz * dz], i * 5)
    }
    const features: { at: number; width: number; depth: number }[] = []
    // The ridgeline is a road: its flanks keep their broad form.
    for (let at = 80 * r(30000 + chains.length * 997), k = 0; !ridgeline && at < length && k < 64; k++) {
      const u = r(30001 + chains.length * 997 + k * 3), v = r(30002 + chains.length * 997 + k * 3), w = r(30003 + chains.length * 997 + k * 3)
      features.push({ at, width: 60 + 160 * u * u, depth: w < .7 ? 30 + 30 * v : -(10 + 25 * v) })
      at += 90 + 420 * r(30004 + chains.length * 997 + k * 3) * r(30005 + chains.length * 997 + k * 3) + 40
    }
    chains.push({
      features, segs, ...buildLattice(segs), pts, cum, closed, crest, teeth, pass: passOf, flank: 1.05 + .5 * next(), crestWidth: ridgeline ? 14 + 10 * next() : 6 + 10 * next(),
      foot: { height: 60 + 40 * next(), reach: 260 + 140 * next() }, sheerSide: next() < .5 ? -1 : 1, salt: peakSalt, serration,
      along: (s, wavelength, row, extra) => {
        const key = wavelength * 1e6 + row * 1e3 + extra
        let fn = alongTables.get(key)
        if (!fn) {
          const p = closed ? Math.max(1, Math.round(length / wavelength)) : 0
          const raw = (u: number) => noise(closed ? u / length * p : u / wavelength, row, seed + peakSalt + extra, p)
          fn = closed ? tabulate(raw, 0, length) : tabulate(raw, -1200, length + 1200)
          alongTables.set(key, fn)
        }
        return fn(closed ? s - length * Math.floor(s / length) : s)
      },
    })
  }
  {
    // The backdrop runs right round the tile, through the point farthest from the lake.
    // Inside the 1024 m the game draws, behind the dominant massif.
    // A closed range must run along a tile axis to meet itself across the seam: take the
    // axis closer to square-on to the arrival view.
    const alongX = Math.abs(VIEW.z) >= Math.abs(VIEW.x)
    const farPoint = { x: eye.x + VIEW.x * 930, z: eye.z + VIEW.z * 930 }
    const row = frame ? (alongX ? farPoint.z : farPoint.x) + 30 - 60 * next() : eye.z - 900 - 60 * next(), pts: Pt[] = []
    const steps = 16
    for (let i = 0; i < steps; i++) {
      const u = -NOMINAL_HALF + i * TILE / steps
      const v = image(row + 80 * (noise(i * .6, 3, seed + 7720, Math.round(steps * .6)) - .5) * 2)
      pts.push(alongX ? { x: u, z: v } : { x: v, z: u })
    }
    chain(pts, true, 320 + 80 * next(), 440 + 120 * next(), 110 + 100 * next(), 2 + Math.floor(next() * 4))
    // A cross range down the far side, so the backdrop stands behind the walls east and west.
    const col = (alongX ? lake.x : lake.z) + NOMINAL_HALF, cross: Pt[] = []
    for (let i = 0; i <= 8; i++) {
      const v = image(row - 760 + i * 190)
      const u = image(col + 150 * (noise(i * .7, 9, seed + 7721, 0) - .5) * 2)
      cross.push(alongX ? { x: u, z: v } : { x: v, z: u })
    }
    chain(cross, false, 260, 400, 120, 2)
    // The mid chain sweeps from the central peak round one side of the valley.
    // Sweep round the side of the valley away from the arrival view.
    const turn = -away.z * VIEW.x + away.x * VIEW.z > 0 ? -1 : 1
    const mid: Pt[] = []
    for (let i = 0; i <= 7; i++) {
      const t = i / 7 * 1.8
      const ang = { x: away.x * (1 - t) - away.z * turn * t, z: away.z * (1 - t) + away.x * turn * t }
      const dir = unit(ang.x, ang.z), dist = cd + 130 * (noise(t * 3, 4, seed + 7722, 0) - .5) * 2 + 50 * (noise(t * 9, 6, seed + 7723, 0) - .5) * 2 - 60 * t
      const at = aroundLake(dir, dist)
      mid.push({ x: image(at.x), z: image(at.z) })
    }
    chain(mid, false, 0, 0, 0, 0, { from: centralTop + 10, to: 70 })
  }

  // --- Lesser massifs sit on the chains: blocks, horns and domes.
  const lesser = 7 + Math.floor(next() * 7)
  for (let tries = 0; tries < 300 && placed.length < lesser; tries++) {
    const c = chains[Math.floor(next() * 2)]
    const length = c.cum[c.cum.length - 1]
    const s = next() * length
    let i = 0
    while (i < c.cum.length - 2 && c.cum[i + 1] < s) i++
    const a = c.pts[i], b = c.pts[(i + 1) % c.pts.length]
    const t = clamp((s - c.cum[i]) / ((c.cum[i + 1] - c.cum[i]) || 1))
    const off = (next() - .5) * 220
    const along = unit(image(b.x - a.x), image(b.z - a.z))
    const x = image(a.x + image(b.x - a.x) * t - along.z * off), z = image(a.z + image(b.z - a.z) * t + along.x * off)
    if (c.pass(s) > .3) continue
    const roll = next()
    const radius = roll < .15 ? 140 + 90 * next() : 170 + 150 * next()
    if (fromLake(x, z) - radius < 420) continue
    if (!fits(x, z, radius, 60 + 120 * next())) continue
    const dx = image(x - eye.x), dz = image(z - eye.z), dd = norm2(dx, dz)
    if (dd < 1300 && (dx * VIEW.x + dz * VIEW.z) / dd > .5) continue
    placed.push({ x, z, radius })
    const toLake = unit(image(lake.x - x), image(lake.z - z))
    if (roll < .15) {
      massifs.push({
        x, z, reach: radius * 1.5 + 100, planes: [], top: 1e4, tilt: { x: 0, z: 0 }, relief: 0,
        skirt: { height: 30 + 30 * next(), reach: radius * .8 }, notch: { depth: 0, axis: { x: 1, z: 0 }, salt: 0 }, corner: 0, salt: 7900 + tries,
        dome: { ux: toLake.x, uz: toLake.z, ru: radius, rv: radius * (.7 + .25 * next()), h: radius * (.6 + .35 * next()), shells: 3 + Math.floor(next() * 2), pluck: .3 + .3 * next() },
      })
      continue
    }
    const top = c.crest(s) * (.75 + .4 * next())
    const m = massif(x, z, facing(toLake), radius * (.6 + .3 * next()), radius, top, .65, next() < .6)
    if (roll > .75) {
      const hornA = JOINTS[Math.floor(next() * 4)], hornB = { x: -hornA.z, z: hornA.x }
      m.horn = {
        x: (next() - .5) * radius * .4, z: (next() - .5) * radius * .4, h: top + 140 + 160 * next(),
        faces: [hornA, { x: -hornA.x, z: -hornA.z }, hornB, { x: -hornB.x, z: -hornB.z }].map(n => {
          const j = jitter(n, (next() - .5) * .5)
          return { nx: j.x, nz: j.z, grade: 1.3 + 1.3 * next() }
        }),
      }
    }
    massifs.push(m)
  }

  // --- Moraines curl out from the wall feet towards the valley.
  const moraines: Moraine[] = []
  for (const m of massifs) {
    if (m.slope || moraines.length > 14) continue
    const toLake = unit(image(lake.x - m.x), image(lake.z - m.z))
    const span = m.dome ? m.dome.ru : m.reach * .35
    for (const sgn of [-1, 1]) {
      if (next() < .35) continue
      const sideN = { x: -toLake.z * sgn, z: toLake.x * sgn }
      const a = { x: m.x + sideN.x * span * .9 + toLake.x * span * .5, z: m.z + sideN.z * span * .9 + toLake.z * span * .5 }
      const len = 180 + 220 * next(), bend = (next() - .3) * .5
      const b = { x: a.x + toLake.x * len * .5 + sideN.x * len * bend * .3, z: a.z + toLake.z * len * .5 + sideN.z * len * bend * .3 }
      const c = { x: a.x + toLake.x * len - sideN.x * len * bend * .2, z: a.z + toLake.z * len - sideN.z * len * bend * .2 }
      if (fromLake(c.x, c.z) < 330) continue
      // Keep moraines off the ridgeline road.
      const ridge = chains[2]
      if (ridge && [a, b, c].some(p => onChain(ridge, p.x, p.z).d < ridge.crestWidth + 70)) continue
      moraines.push({ a, b, c, height: 10 + 16 * next(), width: 45 + 40 * next() })
    }
  }

  const segment = (qx: number, qz: number, ax: number, az: number, bx: number, bz: number) => {
    const dx = bx - ax, dz = bz - az, den = dx * dx + dz * dz
    const t = den > 0 ? clamp(((qx - ax) * dx + (qz - az) * dz) / den) : 0
    return norm2(qx - ax - dx * t, qz - az - dz * t)
  }

  // A feature must stay within half a tile of its centre, or its nearest copy would flip.
  for (const m of massifs) {
    if (m.reach + m.skirt.reach > 1010) m.skirt.reach = Math.max(1, 1010 - m.reach)
  }

  const heightAt = (x: number, z: number): number => {
    // The valley floor: a gentle climb away from the lake, knolls and hollows, benches
    // stepping the climb, and stream courses running between them.
    const climb = 80 * smooth(330, 980, fromLake(x, z) + 260 * (pn(x, z, 3, 7654) - .5))
    // Benches at levels that wander with the ground, so they never ring the lake.
    const level = (climb + 40 * pn(x, z, 3, 7653)) / 26, k = Math.floor(level), f = level - k
    const bench = 26 * .45 * (smooth(.3, .7, f) - f) * smooth(0, 20, climb)
    const knolls = 26 * (pn(x, z, 6, 7650) - .5) + 9 * (pn(x, z, 15, 7651) - .5)
    let rock = climb
    const stream = Math.abs(pn(x, z, 5, 7652) - .5)
    const channel = 6 * (1 - smooth(0, .09, stream)) * smooth(250, 420, fromLake(x, z))

    for (const mo of moraines) {
      const qx = image(x - mo.a.x), qz = image(z - mo.a.z)
      const bx = image(mo.b.x - mo.a.x), bz = image(mo.b.z - mo.a.z), cx = image(mo.c.x - mo.a.x), cz = image(mo.c.z - mo.a.z)
      const d = Math.min(segment(qx, qz, 0, 0, bx, bz), segment(qx, qz, bx, bz, cx, cz))
      if (d >= mo.width) continue
      const u = d / mo.width
      rock = Math.max(rock, mo.height * (1 - u * u) + 6)
    }

    let peak = 0
    for (const m of massifs) {
      const qx = image(x - m.x), qz = image(z - m.z)
      if (qx * qx + qz * qz > (m.reach + m.skirt.reach) * (m.reach + m.skirt.reach)) continue
      if (m.dome) {
        const d = m.dome
        const u = (qx * d.ux + qz * d.uz) / d.ru, v = (qz * d.ux - qx * d.uz) / d.rv
        const uu = u < 0 ? u * .8 : u * 1.15
        const q = uu * uu + v * v
        const outside = Math.sqrt(q)
        peak = Math.max(peak, m.skirt.height * (1 - smooth(1, 1 + m.skirt.reach / d.ru, outside)))
        if (q >= 1) continue
        // Yosemite Half-Dome / Cathedral granite monolith: break away from a smooth ellipsoid dome
        // into crisp vertical dihedral rock ribs, stepped exfoliation benches, and a jagged notched crown.
        const ribA = 1 - 2 * Math.abs(noise(v * 6.5 + 3.1, uu * 1.1 + 1.7, seed + m.salt + 11, 0) - .5)
        const ribB = 1 - 2 * Math.abs(noise(v * 13.5 + 7.4, uu * 1.8 + 4.3, seed + m.salt + 19, 0) - .5)
        const rib = (ribA * ribA * .66 + ribB * ribB * .34) - .44
        // Exfoliation sheets break off in asymmetric angular arcs, not smooth concentric shells.
        const shell = outside * d.shells, kk = Math.floor(shell)
        const arc = smooth(.45, .66, noise(uu * 3.8 + kk * 3.1, v * 3.8, seed + m.salt, 0))
        const sheet = (kk + smooth(.76, .96, shell - kk)) / d.shells
        // Square-shouldered granite profile (pow < 0.5) instead of a soft rounded gumdrop bell.
        const shoulder = Math.pow(Math.max(0, 1 - q), .36)
        const back = mix(mix(shoulder, 1 - q * .85, .24), Math.sqrt(Math.max(0, 1 - sheet * sheet)), .42 * arc)
        let h = d.h * back * (1 - .14 * u)
        // Stepped horizontal exfoliation benches on the upper monolith flanks.
        const benchWarp = .38 * (noise(v * 3.2 + 5, uu * 3.2 + 5, seed + m.salt + 23, 0) - .5)
        const benchPos = h / 72 + benchWarp
        const bf = benchPos - Math.floor(benchPos)
        const benchStep = (smooth(.72, .94, bf) - bf) * 20 * smooth(.28, .75, outside)
        h += benchStep
        // Deep vertical dihedral ribs and flutes along the front plucked wall & shoulders.
        const frontFace = smooth(-.35, .32, u) * smooth(.22, .58, outside)
        h += rib * 46 * frontFace
        // Jagged angular crenellated granite crown instead of a smooth bowling-ball top.
        const crownArea = 1 - smooth(.32, .72, outside)
        const cragRidge = 1 - 2 * Math.abs(noise(v * 9.5 + 2, uu * 4.5 + 6, seed + m.salt + 31, 0) - .5)
        const notchDrop = smooth(.52, .88, Math.abs(noise(v * 5.2 + 11, 2.3, seed + m.salt + 37, 0) - .5) * 2)
        h += ((cragRidge - .42) * 34 - notchDrop * 38) * crownArea
        // The plucked face leans sheer with vertical buttress ribs jutting forward into the valley.
        const faceOffset = .05 * (noise(v * 4, 2, seed + m.salt + 1, 0) - .5) - .11 * rib
        h *= 1 - smooth(d.pluck, d.pluck + d.h / 4.2 / d.ru, u + faceOffset)
        peak = Math.max(peak, h)
        continue
      }
      // The foothill skirt reads the plain distance outside the faces, noise free, so it is
      // the same whether or not the faces below are evaluated.
      let plainOutside = 0, unreachable = false
      for (const p of m.planes) {
        const along = qz * p.nx - qx * p.nz
        const plain = p.d - (qx * p.nx + qz * p.nz) - along * along * p.bow
        if (-plain > plainOutside) plainOutside = -plain
        // The face's wander can move it out by at most .675 of its amplitude. Beyond its talus
        // or ramp toe even then, this face holds the massif at zero here.
        const reach = p.kind === Face.Ramp ? p.bench!.height / p.grade : p.apron
        // Buttresses and vertical dihedral ribs can stand a face out by up to 46 m.
        if (plain + .675 * p.wander + 46 < -reach) unreachable = true
      }
      const warped = plainOutside + .35 * m.skirt.reach * (noise(qx / 90 + 3, qz / 90 + 3, seed + m.salt + 7, 0) - .5)
      peak = Math.max(peak, m.skirt.height * (1 - smooth(0, m.skirt.reach, warped)))
      if (unreachable) continue
      let h = Infinity, inner = Infinity, second = Infinity
      const ts = scratch
      for (let i = 0; i < m.planes.length; i++) {
        const p = m.planes[i]
        const along = qz * p.nx - qx * p.nz
        const t = p.d - (qx * p.nx + qz * p.nz) - along * along * p.bow
          + (p.wanderAt ??= tabulate(u => p.wander * (noise(u / 110 + 50, p.salt, seed + p.salt, 0) - .5), -FACE_SPAN, FACE_SPAN))(along)
        ts[i] = t
        if (t < inner) { second = inner; inner = t } else if (t < second) second = t
      }
      const overlap = Math.max(m.corner - (second - inner), 0)
      const round = overlap * overlap / (4 * m.corner)
      for (let i = 0; i < m.planes.length; i++) {
        const p = m.planes[i]
        const t = ts[i] === inner ? inner - round : ts[i]
        h = Math.min(h, planeHeight(p, t, qz * p.nx - qx * p.nz))
        if (h <= peak) break
      }
      if (h <= peak) continue
      let cap: number
      if (m.slope) {
        const along = qx * m.slope.dir.x + qz * m.slope.dir.z + m.slope.half
        cap = m.slope.start - m.slope.grade * Math.max(0, along)
      } else {
        // A tilted angular Yosemite granite crown with ridged cleavage facets and crenellated notches.
        const broadN = noise(qx / 115 + 20, qz / 115 + 20, seed + m.salt, 0)
        const sharpRidge = 1 - 2 * Math.abs(noise(qx / 56 + 7, qz / 56 + 7, seed + m.salt + 1, 0) - .5)
        cap = m.top + qx * m.tilt.x + qz * m.tilt.z
          + m.relief * (broadN - .5)
          + .58 * m.relief * (sharpRidge - .45)
        if (m.notch.depth > 0) {
          const station = qx * m.notch.axis.x + qz * m.notch.axis.z
          const cell = station / (m.notch.width ?? 34), i = Math.floor(cell), fr = cell - i
          const a = random(i, 3, seed + m.notch.salt), b = random(i + 1, 3, seed + m.notch.salt)
          const drop = mix(smooth(.48, .58, a), smooth(.48, .58, b), smooth(.82, 1, fr))
          // Secondary finer crenellation along the skyline ridge so summits read jagged, not flat.
          const spireCell = station / 38, si = Math.floor(spireCell), sf = spireCell - si
          const sa = random(si, 11, seed + m.notch.salt), sb = random(si + 1, 11, seed + m.notch.salt)
          const crenel = mix(sa, sb, smooth(.72, 1, sf))
          cap -= (m.notch.depth * drop + 18 * (crenel - .45)) * smooth(0, 48, inner)
        }
        if (m.horn) {
          let fall = 0
          const px = qx - m.horn.x, pz = qz - m.horn.z
          for (const fc of m.horn.faces) {
            const across = pz * fc.nx - px * fc.nz
            fall = Math.max(fall, fc.grade * (px * fc.nx + pz * fc.nz + 18 * (noise(across / 70 + 9, fc.grade * 7, seed + m.salt + 3, 0) - .5)))
          }
          cap = Math.max(cap, m.horn.h - fall)
        }
      }
      peak = Math.max(peak, Math.min(h, cap))
    }
    // Chains after the massifs, so the bound below can skip most of their noise.
    for (const c of chains) {
      const { d, s, side } = onChain(c, x, z)
      if (d > c.foot.reach + 700) continue
      const top = c.crest(s), pass = c.pass(s)
      const foot = c.foot.height * (1 - smooth(0, c.foot.reach, d)) * (1 - .5 * pass)
      if (foot > peak) peak = foot
      // A cheap upper bound on the body: skip its noise where it cannot rise above what is
      // already here. Gentlest flank, gentlest spur, widest crest, tallest teeth.
      const length = c.cum[c.cum.length - 1]
      const gentlest = pass > 0 || (c === chains[2] && s > length - 160) ? .25 : c.flank * .8
      if (top + c.serration * 1.1 + 40 - gentlest * .87 * Math.max(0, d - c.crestWidth * 1.4) <= peak) continue
      // Flanks vary along the chain; some stretches stand sheer on the valley side.
      const rough = c.along(s, 260, 4.7, 2)
      const sheer = 1 + 1.4 * smooth(.55, .75, rough) * smooth(-.25, .25, nearest.lean * c.sheerSide)
      let flank = mix(c.flank * (.8 + .5 * rough) * sheer, .3, pass)
      // The ridgeline's low end runs out onto the valley floor as a ramp.
      if (c === chains[2]) flank = mix(flank, .25, smooth(c.cum[c.cum.length - 1] - 160, c.cum[c.cum.length - 1] - 20, s))
      const out = Math.max(0, d - c.crestWidth * (.6 + .8 * c.along(s, 180, 13, 5)))
      // Spurs and gullies down the flank; teeth only on the crest itself.
      // Spurs curve away from the crest and differ in spacing and length.
      const bend = s + out * 1.4 * (c.along(s, 300, 21, 6) - .5)
      const reachOf = .4 + .9 * c.along(bend, 210, 17, 7)
      // Broad flank swell only; the flank's structure comes from the sparse features below.
      const spur = 1 + .25 * (c.along(bend, 260, 9, 8) - .5)
      let cut = 0
      // Only features within reach of this station: a binary search into the sorted list,
      // checked again across the closing point of a closed range.
      const fs = c.features
      const station = c.closed ? ((bend % length) + length) % length : bend
      // Three images of the station on a closed range, one on an open one: no array per sample.
      for (let image3 = c.closed ? -1 : 0; image3 <= (c.closed ? 1 : 0); image3++) {
        const base = station + image3 * length
        let lo = 0, hi = fs.length
        while (lo < hi) { const mid = (lo + hi) >> 1; if (fs[mid].at < base - 230) lo = mid + 1; else hi = mid }
        for (let q = lo; q < fs.length && fs[q].at <= base + 230; q++) {
          const f = fs[q], gap = Math.abs(base - f.at)
          if (gap > f.width) continue
        // A V in plan, deepest at its axis, fading in below the crest and out at its toe.
          cut += f.depth * (1 - smooth(f.width * .05, f.width * .5, gap)) * smooth(3, 22, out) * (1 - smooth(200, 200 + 300 * reachOf, out))
        }
      }
      const body = top + c.teeth(s) * (1 - smooth(0, 70, out)) - flank * spur * out - cut
      peak = Math.max(peak, body)
    }

    // Knolls, benches and stream courses belong to the low ground between the mountains,
    // which carry their own relief.
    const low = 1 - smooth(8, 40, peak)
    rock += (knolls + bench) * (1 - smooth(30, 140, peak) * .8) - channel * low
    // The ridgeline is a road: anything standing on its crest is notched down to it.
    const ridge = chains[2]
    if (ridge) {
      const { d, s, side } = onChain(ridge, x, z)
      const band = ridge.crestWidth + 50
      const onRoad = smooth(120, 160, s)
      if (d < band && onRoad > 0) {
        const road = ridge.crest(s)
        const lane = .55 * ridge.crestWidth + 4
        if (peak > road) peak = mix(peak, mix(road, peak, smooth(lane, lane + 16, d)), onRoad)
        // Outcrops stand beside the road, never on it: blocks of 60 to 110 m, some bare.
        // Rounded tors at irregular spacing on either side, clear of the road.
        const k = Math.floor(s / 95)
        for (const kk of [k - 1, k, k + 1]) {
          const knob = random(kk, 5, seed + ridge.salt)
          if (knob < .5) continue
          const at = (kk + .2 + .6 * random(kk, 6, seed + ridge.salt)) * 95
          const off = (lane + 10 + 14 * random(kk, 7, seed + ridge.salt)) * (random(kk, 8, seed + ridge.salt) < .5 ? -1 : 1)
          const radius = 9 + 14 * random(kk, 9, seed + ridge.salt)
          const q = norm2(s - at, side * d - off) / radius
          if (q < 1) peak = Math.max(peak, road + (6 + 40 * (knob - .5)) * (1 - q * q))
        }
      }
    }
    return Math.max(0, rock + peak)
  }
  /** The plan, for reports and tests: massif centres and the ridgeline arms. */
  return Object.assign(heightAt, { massifs, chains, central })
}
