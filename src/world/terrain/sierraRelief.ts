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
// A high granite upland carved by glaciers. The trunk glacier holds the lake; tributaries
// leave hanging valleys on its walls, cirques bite into the upland and the massifs, and the
// rock left between them stands as aretes and horns. Every wall uses one profile: a talus
// apron at the angle of repose, a sheer face broken by narrow ledges, then a shallow shoulder
// up to the crest. Faces advance and recede in blocks bounded by the same joint planes the
// Sierra stone shader draws (sierraJointInputs), so buttresses and crest notches follow them.
// All work is in metres on the nominal 2048 m tile; the caller scales larger tiles.

type Pt = { x: number; z: number }
interface Bench { at: number; width: number }
interface Glacier {
  pts: Pt[]; cum: number[]; length: number
  /** Points beyond this box always lie under rock the glacier cannot reach. */
  box?: { x0: number; x1: number; z0: number; z1: number; inner: number; floor: number }
  floor: (s: number) => number
  width: (s: number, side: number) => number
  face: number; apron: number; upper: number; bands: number; salt: number
  ramp?: { side: number; s0: number; s1: number; h0: number; h1: number; width: number }
  benches: Bench[]
}
interface Dome { base: number; x: number; z: number; ax: number; az: number; ru: number; rv: number; h: number; pluck: number; plucked: number }
interface Spoke { ax: number; az: number; dx: number; dz: number; length: number; top: number; fall: number; crest: number; flank: number }

const NOMINAL_HALF = 1024
/** Nearest copy of an offset on the wrapped nominal tile. */
const image = (d: number) => d - 2 * NOMINAL_HALF * Math.floor((d + NOMINAL_HALF) / (2 * NOMINAL_HALF))
const unit = (x: number, z: number): Pt => { const l = Math.sqrt(x * x + z * z) || 1; return { x: x / l, z: z / l } }
const hermite = (t: number) => t * t * (3 - 2 * t)

/** Catmull-Rom through the control points, sampled finely enough for 4 m cells. */
function spline(ctrl: Pt[], per = 10): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(ctrl.length - 1, i + 2)]
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t
      const f = (a: number, b: number, c: number, d: number) =>
        .5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), z: f(p0.z, p1.z, p2.z, p3.z) })
    }
  }
  out.push(ctrl[ctrl.length - 1])
  return out
}

function glacier(pts: Pt[], rest: Omit<Glacier, 'pts' | 'cum' | 'length'>): Glacier {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + norm2(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z))
  return { pts, cum, length: cum[cum.length - 1], ...rest }
}
function norm2(x: number, z: number) { return Math.sqrt(x * x + z * z) }

/** Nearest point on the flow line: distance, station, side and the across-flow normal. */
function locate(g: Glacier, x: number, z: number) {
  let best = Infinity, s = 0, side = 1, nx = 1, nz = 0
  const { pts, cum } = g
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const dx = b.x - a.x, dz = b.z - a.z, den = dx * dx + dz * dz
    const t = den > 0 ? clamp(((x - a.x) * dx + (z - a.z) * dz) / den) : 0
    const px = a.x + dx * t, pz = a.z + dz * t
    const ex = x - px, ez = z - pz, d2 = ex * ex + ez * ez
    if (d2 < best) {
      best = d2
      s = cum[i - 1] + t * (cum[i] - cum[i - 1])
      const cross = dx * ez - dz * ex
      side = cross >= 0 ? 1 : -1
      const l = Math.sqrt(den) || 1
      nx = -dz / l; nz = dx / l
    }
  }
  return { d: Math.sqrt(best), s, side, nx, nz }
}

/** Blocks bounded by the stone shader's joint planes. Side walls (normal mostly along x)
 * use its side set, the others its rear set; the result is shared within a block and eases
 * across a joint over about one and a half cells. */
function jointBlock(x: number, z: number, size: number, sideShare: number, seed: number) {
  const ease = 6
  const group = (ax: number, az: number, bx: number, bz: number, salt: number) => {
    const pa = (ax * x + az * z) / size, pb = (bx * x + bz * z) / size
    const ia = Math.floor(pa), ib = Math.floor(pb)
    const spanA = size / norm2(ax, az), spanB = size / norm2(bx, bz)
    const wa = smooth(spanA - ease, spanA, (pa - ia) * spanA)
    const wb = smooth(spanB - ease, spanB, (pb - ib) * spanB)
    // Eight strips per tile in each set, as the shader wraps them, so the tile seam is exact.
    const k = seed + salt, a0 = cycle(ia, 8), a1 = cycle(ia + 1, 8), b0 = cycle(ib, 8), b1 = cycle(ib + 1, 8)
    return mix(mix(random(a0, b0, k), random(a1, b0, k), wa),
      mix(random(a0, b1, k), random(a1, b1, k), wa), wb)
  }
  const side = sideShare > 0 ? group(8, 32, -8, 8, 13) : 0
  const rear = sideShare < 1 ? group(32, -8, 8, 8, 29) : 0
  return mix(rear, side, sideShare)
}

/** Glacial wall profile above the floor at distance e beyond the floor edge. */
function wallProfile(e: number, apron: number, face: number, grade: number, upper: number, shoulder: number) {
  if (e <= 0) return 0
  const apronH = .42 * apron
  if (e < apron) { const t = e / apron; return apronH * t * Math.sqrt(t) }
  const run = face / grade
  if (e < apron + run) return apronH + (e - apron) * grade
  // A shallow crest shoulder, then the broken upper slope climbs into the upland.
  const past = e - apron - run
  return apronH + face + Math.min(past, shoulder) * upper + Math.max(0, past - shoulder) * 1.1
}

export function makeGlacialLandform(seed: number) {
  const r = (i: number, j = 0) => random(i, j + 7001, seed)
  const span = (i: number, lo: number, hi: number) => lo + (hi - lo) * r(i)
  const size = 2 * NOMINAL_HALF
  const pn = (x: number, z: number, k: number, salt: number) =>
    noise(((x / NOMINAL_HALF) + 1) * .5 * k, ((z / NOMINAL_HALF) + 1) * .5 * k, seed + salt, k, k)

  // Trunk: a cirque head to the north, through the fixed lake, past the arrival shelf and
  // up a long outwash ramp to a col on the far side of the tile.
  const headX = span(1, -190, 190), headZ = span(2, -700, -590)
  const bendX = span(3, -110, 110)
  const southX = span(4, -230, 230), colX = span(5, -320, 320)
  const trunkPts = spline([
    { x: headX, z: headZ }, { x: (headX + bendX) * .5, z: (headZ - 380) * .5 }, { x: bendX * .35, z: -330 },
    { x: 0, z: -185 }, { x: 0, z: -20 }, { x: southX * .4, z: 220 }, { x: southX, z: 520 }, { x: colX, z: 860 },
  ])
  const rampSide = r(6) < .5 ? -1 : 1
  const colH = span(7, 120, 160)
  let sLake = 0, sPad = 0
  {
    const tmp = glacier(trunkPts, { floor: () => 0, width: () => 0, face: 0, apron: 0, upper: 0, bands: 0, salt: 0, benches: [] })
    sLake = locate(tmp, 0, -185).s; sPad = locate(tmp, 0, 24).s
  }
  const trunkLength = glacier(trunkPts, { floor: () => 0, width: () => 0, face: 0, apron: 0, upper: 0, bands: 0, salt: 0, benches: [] }).length
  // Spurs left standing between the blocks of the wall, alternating in reach per side.
  const spurPhase = [span(8, 0, 9), span(9, 0, 9)]
  const trunkWidth = (s: number, side: number) => {
    const k = side > 0 ? 0 : 1
    const spur = noise(s / 170 + spurPhase[k], k * 7.3, seed + 7101, 0) - .5
    const lake = 1 - smooth(260, 430, Math.abs(s - sLake))
    const base = mix(mix(215, 260, r(10 + k)), mix(300, 360, r(17 + k)), lake)
    // The south valley narrows into a gorge before it opens onto the col.
    const south = smooth(sPad + 150, sPad + 520, s) * (1 - smooth(trunkLength - 220, trunkLength, s))
    return base - 70 * south + spur * mix(150, 60, lake)
  }
  const trunkFloor = (s: number) => {
    const head = (1 - smooth(0, sLake - 120, s)) * span(12, 30, 70)
    const out = smooth(sPad + 60, trunkLength, s)
    return head + colH * out
  }
  const rampStart = sPad + span(13, 380, 470)
  const trunk = glacier(trunkPts, {
    floor: trunkFloor, width: trunkWidth, face: span(14, 230, 330), apron: span(15, 45, 70), upper: .32,
    bands: 3, salt: 7200, benches: [{ at: .38, width: 7 }, { at: .71, width: 5 }],
    ramp: { side: rampSide, s0: rampStart, s1: sLake - span(16, 120, 260), h0: colH * smooth(sPad + 60, trunkLength, rampStart) + 4, h1: 0, width: 15 },
  })
  if (trunk.ramp) {
    const run = trunk.ramp.s0 - trunk.ramp.s1
    trunk.ramp.h1 = trunk.ramp.h0 + .21 * run
  }

  const glaciers: Glacier[] = [trunk]
  // Hanging tributaries on the side away from the ramp, with cirques at their heads.
  const tribCount = 2 + Math.floor(r(20) * 2)
  const at = (g: Glacier, s: number) => {
    let i = 1
    while (i < g.cum.length - 1 && g.cum[i] < s) i++
    const a = g.pts[i - 1], b = g.pts[i], t = clamp((s - g.cum[i - 1]) / ((g.cum[i] - g.cum[i - 1]) || 1))
    const d = unit(b.x - a.x, b.z - a.z)
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: d.x, dz: d.z }
  }
  for (let i = 0; i < tribCount; i++) {
    const s = mix(140, sPad + 380, (i + .3 + .4 * r(21 + i)) / tribCount)
    const side = i === tribCount - 1 && r(29) < .5 ? rampSide : -rampSide
    if (side === rampSide && s < trunk.ramp!.s0 && s > trunk.ramp!.s1) continue
    const p = at(trunk, s)
    const nx = -p.dz * side, nz = p.dx * side
    const lean = span(22 + i, -.55, .25)
    const dir = unit(nx + lean * p.dx, nz + lean * p.dz)
    const w0 = trunkWidth(s, side)
    const len = span(30 + i, 260, 460)
    const curl = span(40 + i, -.35, .35)
    const head = { x: p.x + dir.x * (w0 + len), z: p.z + dir.z * (w0 + len) }
    const mid = { x: p.x + dir.x * (w0 + len * .5) - dir.z * curl * len * .4, z: p.z + dir.z * (w0 + len * .5) + dir.x * curl * len * .4 }
    if (Math.max(Math.abs(head.x), Math.abs(head.z)) > 840) continue
    const lip = span(50 + i, 120, 250), rise = span(60 + i, 50, 120), width = span(70 + i, 70, 120)
    const pts = spline([{ x: p.x, z: p.z }, { x: p.x + dir.x * w0, z: p.z + dir.z * w0 }, mid, head], 8)
    const g0 = glacier(pts, { floor: () => 0, width: () => 0, face: 0, apron: 0, upper: 0, bands: 0, salt: 0, benches: [] })
    const total = g0.length
    glaciers.push(glacier(pts, {
      floor: (q) => lip + rise * smooth(w0, total, q),
      width: (q, sd) => width * (1 - .55 * smooth(total - 160, total, q)) + 18 * (noise(q / 90, sd * 3.1, seed + 7300 + i, 0) - .5),
      face: span(80 + i, 150, 260), apron: span(90 + i, 30, 50), upper: .5, bands: 2, salt: 7400 + 31 * i,
      benches: [{ at: .5, width: 5 }],
    }))
  }

  // The upland the glaciers cut into, rising to a serrated ring on the tile edge with a
  // low col where the trunk's outwash ramp tops out.
  const ringBlocks = (x: number, z: number) => jointBlock(x, z, size, .5, seed + 7500)
  const colZ = NOMINAL_HALF
  // Massifs: a central horn with long ridgelines, and lesser horns on the ring.
  const spokes: Spoke[] = []
  const hornSide = -rampSide
  const horns: { x: number; z: number; h: number }[] = []
  {
    const hx = hornSide * span(100, 470, 600), hz = span(101, -620, -380)
    horns.push({ x: hx, z: hz, h: span(102, 700, 790) })
    const hx2 = rampSide * span(103, 420, 560), hz2 = span(104, -760, -620)
    horns.push({ x: hx2, z: hz2, h: span(105, 600, 680) })
    const hx3 = span(106, -600, 600), hz3 = span(107, 420, 640)
    horns.push({ x: hx3 + (Math.abs(hx3 - colX) < 300 ? 420 : 0), z: hz3, h: span(108, 560, 660) })
  }
  horns.forEach((hn, k) => {
    const count = 3 + Math.floor(r(110 + k) * 3)
    for (let j = 0; j < count; j++) {
      const a = (j + r(120 + k * 8 + j) * .6) / count
      // Rotate a unit vector without trig: walk the square's perimeter, then normalise.
      const q = a * 4, f = q - Math.floor(q)
      const raw = q < 1 ? [1, f * 2 - 1] : q < 2 ? [1 - (f * 2), 1] : q < 3 ? [-1, 1 - f * 2] : [f * 2 - 1, -1]
      const d = unit(raw[0], raw[1])
      const long = j === 0 && k === 0
      const length = long ? span(130, 780, 900) : span(131 + k * 8 + j, 260, 520)
      spokes.push({ ax: hn.x, az: hn.z, dx: d.x, dz: d.z, length, top: hn.h, fall: long ? (hn.h - 300) / length : span(140 + k * 8 + j, .45, .8), crest: long ? 9 : 4, flank: 2.4 })
    }
  })

  const upland = (x: number, z: number) => {
    let u = 250 + 120 * pn(x, z, 3, 7600) + 40 * pn(x, z, 7, 7601) + 12 * pn(x, z, 19, 7602)
    const edge = Math.max(Math.abs(x), Math.abs(z))
    const ring = smooth(560, 1000, edge)
    // The ring's crest is serrated block by block along the joints; its slopes are not.
    u += ring * (150 + 70 * pn(x, z, 13, 7603)) + smooth(900, 1015, edge) * 110 * ringBlocks(x, z)
    const dc = norm2(x - colX, Math.abs(z) - colZ)
    u = mix(u, colH + 30 + .18 * dc, 1 - smooth(160, 420, dc))
    for (const sp of spokes) {
      const rx = image(x - sp.ax), rz = image(z - sp.az)
      const t = rx * sp.dx + rz * sp.dz
      if (t < -60 || t > sp.length + 300) continue
      const perp = Math.abs(rx * sp.dz - rz * sp.dx)
      const h = sp.top - sp.fall * Math.max(0, t) - sp.flank * Math.max(0, perp - sp.crest) - (t < 0 ? -t * 2 : 0)
      if (h > u) u = h
    }
    for (const hn of horns) {
      const h = hn.h + 25 - 2.6 * Math.max(0, norm2(image(x - hn.x), image(z - hn.z)) - 10)
      if (h > u) u = h
    }
    return u
  }

  // Standalone cirques high on the massifs, opening towards the valley.
  horns.forEach((hn, k) => {
    const count = 2 + Math.floor(r(150 + k) * 2)
    for (let j = 0; j < count; j++) {
      const off = unit(span(160 + k * 8 + j, -1, 1), span(170 + k * 8 + j, -1, 1))
      const dist = span(180 + k * 8 + j, 170, 260)
      const cx = hn.x + off.x * dist, cz = hn.z + off.z * dist
      const out = unit(-cx, -185 - cz)
      const len = span(190 + k * 8 + j, 120, 260)
      const pts = [{ x: cx, z: cz }, { x: cx + out.x * len, z: cz + out.z * len }]
      const floorH = span(200 + k * 8 + j, 330, 440)
      glaciers.push(glacier(pts, {
        floor: (q) => floorH - .25 * q, width: (q) => span(210 + k * 8 + j, 60, 110) * (1 + .3 * smooth(0, len, q)),
        face: span(220 + k * 8 + j, 150, 260), apron: 30, upper: .7, bands: 2, salt: 7700 + 17 * (k * 8 + j),
        benches: [],
      }))
    }
  })

  // Domes: roches moutonnees on the trunk floor and one great dome cut sheer by the ice.
  const domes: Dome[] = []
  {
    const picks = [sPad + span(300, 120, 260), sPad + span(301, 300, 420), span(302, 120, sLake - 230)]
    picks.forEach((sd, i) => {
      const p = at(trunk, sd)
      const off = span(310 + i, -.55, .55) * trunkWidth(sd, 1)
      domes.push({ base: trunkFloor(sd), x: p.x - p.dz * off, z: p.z + p.dx * off, ax: p.dx, az: p.dz, ru: span(320 + i, 55, 95), rv: span(330 + i, 35, 60), h: span(340 + i, 22, 48), pluck: .25, plucked: 1 })
    })
    const sd = sLake + span(350, -160, 120), side = -rampSide
    const p = at(trunk, sd)
    const w = trunkWidth(sd, side)
    const ru = span(351, 170, 230)
    // The dome's centre sits in the wall; its valley side is sheared off by the trunk.
    domes.push({ base: trunkFloor(sd), x: p.x - p.dz * side * (w + ru * .6), z: p.z + p.dx * side * (w + ru * .6), ax: -p.dz * side, az: p.dx * side, ru, rv: ru * span(352, .85, 1.05), h: span(353, 300, 380), pluck: -.62, plucked: -1 })
  }

  // The highest ground anywhere, and how far each glacier can cut below it.
  const ceiling = Math.max(...horns.map(h => h.h + 25), 250 + 120 + 40 + 12 + 150 + 70 + 110)
  for (const g of glaciers) {
    let maxWidth = 0, minFloor = Infinity
    for (let q = 0; q <= g.length; q += 8) {
      maxWidth = Math.max(maxWidth, g.width(q, 1), g.width(q, -1))
      minFloor = Math.min(minFloor, g.floor(q))
    }
    let reach = 0
    while (minFloor + wallProfile(reach, g.apron * 1.25, g.face * .62, 5.5, g.upper * .6, 160) < ceiling) reach += 4
    const inner = maxWidth + 11 + 8
    const xs = g.pts.map(p => p.x), zs = g.pts.map(p => p.z)
    g.box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs), inner: inner, floor: minFloor }
    void reach
  }

  return (x: number, z: number): number => {
    const edge = Math.max(Math.abs(x), Math.abs(z))
    let surface = upland(x, z)
    // Beyond the ring no glacier reaches; the upland alone keeps the tile's seam exact.
    const seamGuard = 4000 * smooth(.88, .97, edge / NOMINAL_HALF)
    for (const g of glaciers) {
      // A cheap lower bound from the flow line's box skips glaciers that cannot cut here.
      const box = g.box!
      const bx = Math.max(box.x0 - x, 0, x - box.x1), bz = Math.max(box.z0 - z, 0, z - box.z1)
      const near = Math.sqrt(bx * bx + bz * bz) - box.inner - 16
      if (near > 0 && box.floor + wallProfile(near, g.apron * 1.25, g.face * .62, 5.5, g.upper * .6, 160) >= surface) continue
      const { d, s, side, nx } = locate(g, x, z)
      const base = g.floor(s)
      if (base + seamGuard >= surface) continue
      const share = smooth(.36, .64, nx * nx)
      const block = jointBlock(x, z, size, share, seed + g.salt)
      const block2 = jointBlock(x + 31, z - 17, size, share, seed + g.salt + 5)
      const w = g.width(s, side) + (block - .5) * 22
      const e = d - w
      if (e <= 0) { surface = Math.min(surface, base + seamGuard); continue }
      // Most blocks stand sheer to the crest; others break at a shoulder part way up.
      const face = mix(g.face * (.62 + .55 * block2), 2000, smooth(.3, .62, block2))
      const grade = 5.5 + 3 * block
      const apron = g.apron * (.75 + .5 * block2)
      const profile = (q: number) => wallProfile(q, apron, face, grade, g.upper * (.6 + .9 * block2), 40 + 120 * block)
      let h = profile(e)
      const apronH = .42 * apron
      for (const bench of g.benches) {
        const at = apronH + Math.min(face, surface - base) * (bench.at + .12 * (block - .5))
        h = Math.min(h, Math.max(at, profile(e - bench.width * (.6 + .8 * block2))))
      }
      const ramp = g.ramp
      if (ramp && side === ramp.side && s <= ramp.s0 + 60 && s >= ramp.s1 - 60) {
        const t = clamp((ramp.s0 - s) / (ramp.s0 - ramp.s1))
        const level = mix(ramp.h0, ramp.h1, t) - base
        const fade = smooth(ramp.s0 + 60, ramp.s0, s) * smooth(ramp.s1 - 60, ramp.s1, s)
        if (fade > 0 && level > 0) {
          const benched = Math.min(h, Math.max(level, profile(e - ramp.width)))
          h = mix(h, benched, fade)
        }
      }
      surface = Math.min(surface, base + h + seamGuard)
    }
    for (const dm of domes) {
      const rx = x - dm.x, rz = z - dm.z
      const u = (rx * dm.ax + rz * dm.az) / dm.ru, v = (rz * dm.ax - rx * dm.az) / dm.rv
      const q = u * u + v * v
      if (q >= 1) continue
      let h = dm.plucked > 0 ? dm.h * (1 - q) * (1 + .35 * u) : dm.h * Math.sqrt(1 - q)
      // The plucked face: down-glacier for a roche moutonnee, valley-ward for the great dome.
      if (dm.plucked > 0) h *= 1 - smooth(dm.pluck, dm.pluck + 8 / dm.ru, u)
      else h *= smooth(dm.pluck, dm.pluck + 6 / dm.ru, u)
      if (dm.base + h > surface) surface = dm.base + h
    }
    return Math.max(0, surface)
  }
}
