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
// Separate granite massifs stand around an irregular valley that the ice left behind. Each
// massif is bounded by a few large planes. Their strikes follow the joint sets drawn by the
// Sierra stone shader (sierraJointInputs), so the big faces and the shader's cracks agree.
// A plane is sheer from its talus to the crest, stepped by two or three ledges, or a ramp a
// vehicle can climb. Crests are notched; horns stand behind; domes shed exfoliation sheets
// and have one plucked side. Gaps between massifs leave sky and the farther ranges in view.
// All work is in metres on the nominal 2048 m tile; the caller scales larger tiles.

type Pt = { x: number; z: number }
const enum Face { Sheer, Stepped, Ramp, Scree }
interface Plane {
  nx: number; nz: number; d: number; kind: Face
  apron: number; grade: number; ledges: { at: number; width: number }[]
  /** Ramp faces: a tongue at a driving grade up to a bench, then a sheer face above it. */
  bench?: { height: number; width: number; grade: number }
  slot?: { at: number; width: number; depth: number }
  /** The face bows out by about span^2 / 8 bow over its width and wanders along it. */
  bow: number; wander: number; salt: number
}
interface Massif {
  x: number; z: number; reach: number; planes: Plane[]
  top: number; fall: number; ridge: [Pt, Pt]
  /** A horn: a pyramid of joint-struck planes, each at its own grade. */
  horn?: { x: number; z: number; h: number; faces: { nx: number; nz: number; grade: number }[] }
  /** Foothills that lift the massif's base and merge with neighbours into passes. */
  skirt: { height: number; reach: number }
  notch: number; notchSalt: number
  /** Corners round off in plan over this distance; crests roll over into the faces. */
  corner: number; shoulder: { height: number; width: number }
  dome?: { ux: number; uz: number; ru: number; rv: number; h: number; shells: number; pluck: number }
  /** A ridgeline arm: level across, falling along dir at a driving grade. */
  slope?: { dir: Pt; start: number; grade: number }
}

const NOMINAL_HALF = 1024
const TILE = 2 * NOMINAL_HALF
/** Nearest copy of an offset on the wrapped nominal tile. */
const image = (d: number) => d - TILE * Math.floor((d + NOMINAL_HALF) / TILE)
const norm2 = (x: number, z: number) => Math.sqrt(x * x + z * z)
const unit = (x: number, z: number): Pt => { const l = norm2(x, z) || 1; return { x: x / l, z: z / l } }

// Horizontal normals of the shader's two joint sets: side (8, 32) and (-8, 8), rear (32, -8)
// and (8, 8). Faces strike along these joints, with both signs.
const JOINTS: Pt[] = [unit(8, 32), unit(-8, 8), unit(32, -8), unit(8, 8)]

function segmentDistance(x: number, z: number, a: Pt, b: Pt) {
  const dx = b.x - a.x, dz = b.z - a.z, den = dx * dx + dz * dz
  const t = den > 0 ? clamp(((x - a.x) * dx + (z - a.z) * dz) / den) : 0
  return norm2(x - a.x - dx * t, z - a.z - dz * t)
}

/** Height a plane allows at inward distance t (negative outside it, over its talus). */
function planeHeight(p: Plane, t: number, along: number): number {
  if (p.slot) {
    // A chimney: a narrow slot cut back into the face from talus to crest.
    const k = 1 - smooth(p.slot.width * .5, p.slot.width * .5 + 4, Math.abs(along - p.slot.at))
    t -= p.slot.depth * k
  }
  const apronH = .42 * p.apron
  if (p.kind === Face.Ramp) {
    const b = p.bench!
    const ramp = (t + b.height / p.grade) * p.grade
    if (ramp <= 0) return 0
    return Math.min(ramp, Math.max(b.height, b.height + (t - b.width) * b.grade))
  }
  if (t < -p.apron) return 0
  if (t < 0) { const u = 1 + t / p.apron; return apronH * u * Math.sqrt(u) }
  if (p.kind === Face.Scree) return apronH + t * p.grade
  const grade = p.grade * (.7 + .6 * noise(along / 170 + 31, p.salt * .37, p.salt, 0))
  let h = apronH + t * grade
  // A ledge at height L of width W: min(f(t), max(L, f(t - W))).
  for (const ledge of p.ledges) h = Math.min(h, Math.max(ledge.at, apronH + (t - ledge.width) * grade))
  return h
}

const scratch = new Float64Array(16)

export function makeGlacialLandform(seed: number) {
  const r = (i: number, j = 0) => random(i, j + 7001, seed)
  const span = (i: number, lo: number, hi: number) => lo + (hi - lo) * r(i)
  const lake = { x: 0, z: -185 }
  // Distance from the lake's shore region, an ellipse along its length.
  const fromLake = (x: number, z: number) => norm2(image(x - lake.x), image(z - lake.z) * .72)
  const jitter = (n: Pt, j: number) => unit(n.x - n.z * j, n.z + n.x * j)
  let salt = 100
  const next = () => r(salt++)

  /** Planes for a footprint of given half-length and half-width around an axis. */
  const footprint = (axis: Pt, long: number, wide: number, sheer: number, rampFace = -1): Plane[] => {
    const planes: Plane[] = []
    const sides = [axis, { x: -axis.x, z: -axis.z }, { x: -axis.z, z: axis.x }, { x: axis.z, z: -axis.x }]
    const extent = [long, long, wide, wide]
    sides.forEach((n0, i) => {
      // Cut a corner between two sides now and then: a dihedral on a fifth plane.
      const n = jitter(n0, (next() - .5) * .16)
      const kind = i === rampFace ? Face.Ramp : next() < sheer ? (next() < .5 ? Face.Sheer : Face.Stepped) : Face.Scree
      planes.push(makePlane(n, extent[i] * (.85 + .3 * next()), kind))
      if (next() < .55) {
        const m = sides[(i + 2 + (next() < .5 ? 0 : 1)) % 4]
        const c = unit(n.x + m.x, n.z + m.z)
        planes.push(makePlane(jitter(c, (next() - .5) * .2), (extent[i] + extent[(i + 2) % 4]) * .55 * (.8 + .3 * next()), next() < sheer ? Face.Sheer : Face.Scree))
      }
    })
    return planes
  }
  const makePlane = (n: Pt, d: number, kind: Face): Plane => {
    const plane: Plane = {
      nx: n.x, nz: n.z, d, kind,
      apron: kind === Face.Ramp ? 0 : 45 + 85 * next(),
      grade: kind === Face.Ramp ? .2 + .06 * next() : kind === Face.Scree ? 2.2 + .9 * next() : 5 + 4 * next(),
      ledges: [], bow: 1 / (1600 + 2600 * next()), wander: 10 + 22 * next(), salt: (seed + 7800 + salt) | 0,
    }
    if (kind === Face.Ramp) plane.bench = { height: 60 + 60 * next(), width: 30 + 40 * next(), grade: 5 + 3 * next() }
    if (kind === Face.Stepped) {
      const count = 2 + Math.floor(next() * 2)
      for (let k = 0; k < count; k++) plane.ledges.push({ at: 50 + (k + .3 + .4 * next()) * (220 / count), width: 6 + 18 * next() })
    }
    if (kind !== Face.Ramp && kind !== Face.Scree && next() < .6) plane.slot = { at: (next() - .5) * d, width: 8 + 10 * next(), depth: 12 + 22 * next() }
    return plane
  }

  const massifs: Massif[] = []
  const hornFaces = () => {
    const a = JOINTS[Math.floor(next() * 4)], b = { x: -a.z, z: a.x }
    return [a, { x: -a.x, z: -a.z }, b, { x: -b.x, z: -b.z }].map(n => {
      const j = jitter(n, (next() - .5) * .5)
      return { nx: j.x, nz: j.z, grade: 1.3 + 1.3 * next() }
    })
  }
  const skirt = (radius: number) => ({ height: 30 + 60 * next(), reach: radius * (.9 + .7 * next()) })
  const strike = () => { const j = JOINTS[Math.floor(next() * 4)]; return next() < .5 ? j : { x: -j.x, z: -j.z } }

  // The central peak stands well back from the lake. Long ridgelines fall from it to the
  // valley at driving grades: their tops are the roads to the crest.
  // Players arrive looking north across the lake (the darkroom's lake pose looks along VIEW).
  // Keep the central peak out of that cone; the view gets its own composed massifs below.
  const VIEW = unit(156.9, -865.9)
  let away = unit(next() - .5, next() - .5)
  for (let k = 0; k < 8 && away.x * VIEW.x + away.z * VIEW.z > .25; k++) away = unit(next() - .5, next() - .5)
  const cd = 820 + 160 * next()
  const central = { x: lake.x + away.x * cd, z: lake.z + away.z * cd / .72 }
  {
    const axis = strike()
    const top = 300 + 80 * next()
    massifs.push({
      x: central.x, z: central.z, reach: 420, planes: footprint(axis, 190 + 60 * next(), 150 + 50 * next(), .8),
      top, fall: .25, ridge: [{ x: -axis.x * 60, z: -axis.z * 60 }, { x: axis.x * 60, z: axis.z * 60 }],
      horn: { x: axis.z * 40, z: -axis.x * 40, h: top + 230 + 120 * next(), faces: hornFaces() }, notch: 0, notchSalt: 0, corner: 0, shoulder: { height: 0, width: 1 },
      skirt: skirt(300),
    })
    const arms = 2 + Math.floor(next() * 2)
    for (let k = 0; k < arms; k++) {
      // Spread the arms and send the first one towards the lake, so its crest reveals it.
      const base = k === 0 ? unit(-away.x, -away.z) : JOINTS[Math.floor(next() * 4)]
      const dir = k === 0 ? base : (next() < .5 ? base : { x: -base.x, z: -base.z })
      const len = Math.min(520 + 300 * next(), cd - 470)
      const startH = top - 10
      const grade = .24 + .05 * next()
      const endH = Math.max(40, startH - grade * len)
      const mid = { x: central.x + dir.x * len * .5, z: central.z + dir.z * len * .5 }
      const side = { x: -dir.z, z: dir.x }
      const half = 40 + 35 * next()
      const planes: Plane[] = [
        makePlane(side, half, next() < .5 ? Face.Sheer : Face.Stepped),
        makePlane({ x: -side.x, z: -side.z }, half, next() < .4 ? Face.Stepped : Face.Scree),
        { ...makePlane(dir, len * .5, Face.Ramp), grade: .26, bench: { height: 2000, width: 0, grade: 1 } },
      ]
      massifs.push({
        x: mid.x, z: mid.z, reach: len * .5 + 260, planes,
        top: startH, fall: 0, ridge: [{ x: -dir.x * len * .5, z: -dir.z * len * .5 }, { x: dir.x * len * .5, z: dir.z * len * .5 }],
        notch: 0, notchSalt: 0, slope: { dir, start: startH, grade: (startH - endH) / len }, skirt: { height: 0, reach: 1 },
        corner: 0, shoulder: { height: 0, width: 1 },
      })
    }
  }

  // The view from the arrival shelf: a great wall ahead, a nearer massif or dome to one side
  // and, through the gap between them, a far horn. Bearings are set by their tangents.
  const placed: { x: number; z: number; radius: number }[] = [{ x: central.x, z: central.z, radius: 260 }]
  const eye = { x: 1.7, z: -4.2 }
  const bearing = (tan: number) => unit(VIEW.x - VIEW.z * tan, VIEW.z + VIEW.x * tan)
  const facing = (to: Pt) => {
    // The joint normal (either sign) closest to facing the given direction.
    let best = JOINTS[0], score = -2
    for (const j of JOINTS) for (const n of [j, { x: -j.x, z: -j.z }]) {
      const d = n.x * to.x + n.z * to.z
      if (d > score) { score = d; best = n }
    }
    return best
  }
  {
    const sideSign = next() < .5 ? -1 : 1
    const aDir = bearing(sideSign * (.05 + .25 * next()))
    const aDist = 860 + 220 * next(), aRadius = 270 + 80 * next()
    const a = { x: eye.x + aDir.x * aDist, z: eye.z + aDir.z * aDist }
    const front = facing({ x: -aDir.x, z: -aDir.z })
    const side = { x: -front.z, z: front.x }
    const top = 430 + 140 * next()
    const planes = [
      makePlane(front, aRadius * .75, next() < .6 ? Face.Sheer : Face.Stepped),
      makePlane({ x: -front.x, z: -front.z }, aRadius, Face.Scree),
      makePlane(side, aRadius * (1 + .2 * next()), next() < .5 ? Face.Sheer : Face.Stepped),
      makePlane({ x: -side.x, z: -side.z }, aRadius * (1 + .2 * next()), next() < .5 ? Face.Scree : Face.Stepped),
    ]
    massifs.push({
      x: a.x, z: a.z, reach: aRadius * 1.6 + 140, planes, top, fall: .15 + .3 * next(),
      ridge: [{ x: -side.x * aRadius * .5, z: -side.z * aRadius * .5 }, { x: side.x * aRadius * .5, z: side.z * aRadius * .5 }],
      notch: 16 + 26 * next(), notchSalt: 7290, skirt: { height: 50 + 40 * next(), reach: aRadius },
      corner: 0, shoulder: { height: 0, width: 1 },
    })
    placed.push({ x: a.x, z: a.z, radius: aRadius })
    // The flank: a dome with its plucked face to the lake, or a buttressed block.
    const bDir = bearing(-sideSign * (.75 + .45 * next()))
    const bDist = 600 + 220 * next(), bRadius = 220 + 80 * next()
    const b = { x: eye.x + bDir.x * bDist, z: eye.z + bDir.z * bDist }
    if (next() < .5) {
      massifs.push({
        x: b.x, z: b.z, reach: bRadius * 1.4, planes: [], top: 1e4, fall: 0, ridge: [{ x: 0, z: 0 }, { x: 0, z: 0 }], notch: 0, notchSalt: 0,
        skirt: { height: 0, reach: 1 }, corner: 0, shoulder: { height: 0, width: 1 },
        dome: { ux: -bDir.x, uz: -bDir.z, ru: bRadius, rv: bRadius * (.8 + .2 * next()), h: 300 + 90 * next(), shells: 3 + Math.floor(next() * 2), pluck: .35 + .2 * next() },
      })
    } else {
      const bFront = facing({ x: -bDir.x, z: -bDir.z }), bSide = { x: -bFront.z, z: bFront.x }
      massifs.push({
        x: b.x, z: b.z, reach: bRadius * 1.6 + 140, top: 330 + 120 * next(), fall: .3 + .4 * next(),
        planes: [
          makePlane(bFront, bRadius * .8, Face.Stepped), makePlane({ x: -bFront.x, z: -bFront.z }, bRadius, Face.Scree),
          makePlane(bSide, bRadius, Face.Sheer), makePlane({ x: -bSide.x, z: -bSide.z }, bRadius, Face.Scree),
        ],
        ridge: [{ x: -bSide.x * bRadius * .4, z: -bSide.z * bRadius * .4 }, { x: bSide.x * bRadius * .4, z: bSide.z * bRadius * .4 }],
        notch: 10 + 20 * next(), notchSalt: 7291, skirt: { height: 40 + 40 * next(), reach: bRadius }, corner: 0, shoulder: { height: 0, width: 1 },
      })
    }
    placed.push({ x: b.x, z: b.z, radius: bRadius })
    // The far horn stands in the gap, well behind both.
    const hDir = bearing(-sideSign * (.3 + .2 * next()))
    const hDist = 1500 + 300 * next()
    const hx = eye.x + hDir.x * hDist, hz = eye.z + hDir.z * hDist
    const hornTop = 420 + 120 * next()
    massifs.push({
      x: hx, z: hz, reach: 420, planes: footprint(facing({ x: -hDir.x, z: -hDir.z }), 170, 140, .7),
      top: hornTop, fall: 1.2, ridge: [{ x: 0, z: 0 }, { x: 0, z: 0 }],
      horn: { x: 0, z: 0, h: hornTop + 220 + 140 * next(), faces: hornFaces() },
      notch: 0, notchSalt: 7292, skirt: { height: 60, reach: 260 }, corner: 0, shoulder: { height: 0, width: 1 },
    })
    placed.push({ x: hx, z: hz, radius: 200 })
  }
  // Keep the sky open over the view between the wall ahead and the flank.
  const inView = (x: number, z: number, radius: number) => {
    const dx = image(x - eye.x), dz = image(z - eye.z), d = norm2(dx, dz)
    if (d > 1400) return false
    const ahead = (dx * VIEW.x + dz * VIEW.z) / d
    return ahead > .55 - radius / Math.max(d, 1) * .5
  }
  let closeWall = false
  for (let tries = 0; tries < 400 && placed.length < 13; tries++) {
    const x = (next() * 2 - 1) * NOMINAL_HALF, z = (next() * 2 - 1) * NOMINAL_HALF
    const kindRoll = next()
    const radius = kindRoll < .14 ? 150 + 110 * next() : 220 + 180 * next()
    const lakeGap = fromLake(x, z) - radius
    const close = lakeGap < 430
    if (lakeGap < 270 || (close && closeWall)) continue
    if (placed.some(p => norm2(image(x - p.x), image(z - p.z)) < p.radius + radius + 70 + 140 * r(900 + tries))) continue
    if (inView(x, z, radius)) continue
    const armHit = massifs.some(m => m.slope && segmentDistance(image(x - m.x), image(z - m.z), m.ridge[0], m.ridge[1]) < radius + 140)
    if (armHit) continue
    if (close) closeWall = true
    placed.push({ x, z, radius })
    const axis = strike()
    if (kindRoll < .14) {
      // A dome: exfoliation sheets on its back, one plucked face down-valley.
      const h = radius * (.55 + .3 * next())
      massifs.push({
        x, z, reach: radius * 1.4, planes: [], top: 1e4, fall: 0, ridge: [{ x: 0, z: 0 }, { x: 0, z: 0 }], notch: 0, notchSalt: 0,
        skirt: { height: 0, reach: 1 }, corner: 0, shoulder: { height: 0, width: 1 },
        dome: { ux: axis.x, uz: axis.z, ru: radius, rv: radius * (.7 + .25 * next()), h, shells: 3 + Math.floor(next() * 2), pluck: .25 + .3 * next() },
      })
      continue
    }
    const horn = kindRoll > .72
    const top = horn ? 380 + 200 * next() : 230 + 230 * next()
    const long = radius, wide = radius * (.5 + .35 * next())
    const ramp = !horn && next() < .5 ? Math.floor(next() * 4) : -1
    massifs.push({
      x, z, reach: radius * 1.6 + 140, planes: footprint(axis, long, wide, horn ? .55 : .8, ramp),
      top, fall: horn ? 1.25 : .2 + .5 * next(),
      ridge: [{ x: -axis.x * long * .5, z: -axis.z * long * .5 }, { x: axis.x * long * .5, z: axis.z * long * .5 }],
      horn: horn ? { x: (next() - .5) * long * .4, z: (next() - .5) * wide * .4, h: top + 120 + 160 * next(), faces: hornFaces() } : undefined,
      notch: horn ? 0 : 14 + 30 * next(), notchSalt: 7300 + massifs.length, skirt: skirt(radius), corner: 0, shoulder: { height: 0, width: 1 },
    })
  }

  for (const m of massifs) {
    m.corner = m.slope ? 20 : 25 + 55 * next()
    // Some crests roll over in a broad dome-like shoulder, others break sharp.
    m.shoulder = m.slope ? { height: 0, width: 1 } : next() < .55 ? { height: 25 + 55 * next(), width: 30 + 70 * next() } : { height: 4, width: 10 }
  }
  // Pull ridgeline ends back from the lake shore.
  for (const m of massifs) {
    if (!m.slope) continue
    const end = m.ridge[1]
    const ex = m.x + end.x, ez = m.z + end.z
    const short = 560 - fromLake(ex, ez)
    if (short > 0) {
      const len = norm2(end.x - m.ridge[0].x, end.z - m.ridge[0].z) - short
      m.x -= m.slope.dir.x * short * .5; m.z -= m.slope.dir.z * short * .5
      m.ridge = [{ x: -m.slope.dir.x * len * .5, z: -m.slope.dir.z * len * .5 }, { x: m.slope.dir.x * len * .5, z: m.slope.dir.z * len * .5 }]
      const ramp = m.planes[2]
      ramp.d = len * .5
    }
  }

  return (x: number, z: number): number => {
    // The valley climbs gently away from the lake towards the massifs.
    let rock = 70 * smooth(380, 950, fromLake(x, z)) * (.55 + .45 * noise(((x / NOMINAL_HALF) + 1) * 2, ((z / NOMINAL_HALF) + 1) * 2, seed + 7650, 4, 4))
    for (const m of massifs) {
      const qx = image(x - m.x), qz = image(z - m.z)
      if (qx * qx + qz * qz > (m.reach + m.skirt.reach) * (m.reach + m.skirt.reach)) continue
      if (m.dome) {
        const d = m.dome
        const u = (qx * d.ux + qz * d.uz) / d.ru, v = (qz * d.ux - qx * d.uz) / d.rv
        // The stoss side is long and low, the lee side short; shells step the back.
        const uu = u < 0 ? u * .8 : u * 1.15
        const q = uu * uu + v * v
        if (q >= 1) continue
        const rad = Math.sqrt(q), shell = rad * d.shells, k = Math.floor(shell)
        const sheet = (k + smooth(.82, 1, shell - k)) / d.shells
        let h = d.h * mix(Math.sqrt(1 - q), Math.sqrt(Math.max(0, 1 - sheet * sheet)), .2)
        h *= 1 - smooth(d.pluck, d.pluck + 7 / d.ru, u)
        if (h > rock) rock = h
        continue
      }
      let h = Infinity, outside = 0, inner = Infinity, second = Infinity
      const ts = scratch
      for (let i = 0; i < m.planes.length; i++) {
        const p = m.planes[i]
        const along = qz * p.nx - qx * p.nz
        // Bowed and wandering faces: no flat facets or ruled edges on natural rock.
        const t = p.d - (qx * p.nx + qz * p.nz) - along * along * p.bow
          + p.wander * (noise(along / 95 + 50, p.salt, seed + p.salt, 0) - .5)
        ts[i] = t
        if (t < inner) { second = inner; inner = t } else if (t < second) second = t
      }
      // Round each corner in plan where two faces meet.
      const overlap = Math.max(m.corner - (second - inner), 0)
      const round = overlap * overlap / (4 * m.corner)
      for (let i = 0; i < m.planes.length; i++) {
        const p = m.planes[i]
        const t = ts[i] === inner ? inner - round : ts[i]
        if (-t > outside) outside = -t
        h = Math.min(h, planeHeight(p, t, qz * p.nx - qx * p.nz))
      }
      // Rounded foothills around the base; the talus and faces rise out of them.
      const foot = m.skirt.height * (1 - smooth(0, m.skirt.reach, outside))
      if (foot > rock) rock = foot
      if (h <= rock) continue
      const slope = m.slope
      let cap: number
      if (slope) {
        // A ridgeline: level across, falling along its length at a driving grade.
        const along = qx * slope.dir.x + qz * slope.dir.z + norm2(m.ridge[0].x, m.ridge[0].z)
        cap = slope.start - slope.grade * Math.max(0, along)
      } else {
        cap = m.top - m.fall * segmentDistance(qx, qz, m.ridge[0], m.ridge[1])
        if (m.notch > 0) {
          // Crenellations: blocks of crest dropped between sheer notch walls.
          const station = (qx * (m.ridge[1].x - m.ridge[0].x) + qz * (m.ridge[1].z - m.ridge[0].z)) / (norm2(m.ridge[1].x - m.ridge[0].x, m.ridge[1].z - m.ridge[0].z) || 1)
          const cell = station / 34, i = Math.floor(cell), f = cell - i
          const a = random(i, 3, seed + m.notchSalt), b = random(i + 1, 3, seed + m.notchSalt)
          const drop = mix(smooth(.55, .62, a), smooth(.55, .62, b), smooth(.9, 1, f))
          cap -= m.notch * drop
        }
        if (m.horn) {
          let fall = 0
          for (const f of m.horn.faces) {
            const px = qx - m.horn.x, pz = qz - m.horn.z
            const across = pz * f.nx - px * f.nz
            const reach = px * f.nx + pz * f.nz + 14 * (noise(across / 70 + 9, f.grade * 7, seed + m.notchSalt + 3, 0) - .5)
            fall = Math.max(fall, f.grade * reach)
          }
          // Ledge bands step the horn's faces; aretes stay where two faces meet.
          const peak = m.horn.h - fall, band = peak / 48, k = Math.floor(band)
          cap = Math.max(cap, peak - 9 * (1 - smooth(0, .22, band - k)))
        }
      }
      if (!slope) {
        // Broad crest relief and the roll of the crest into the faces.
        cap += 34 * (noise(qx / 140 + 20, qz / 140 + 20, seed + m.notchSalt + 1, 0) - .5)
        cap -= m.shoulder.height * (1 - smooth(0, m.shoulder.width, Math.max(0, inner - round)))
      }
      h = Math.min(h, cap)
      if (h > rock) rock = h
    }
    return rock
  }
}
