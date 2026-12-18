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

/** The glacial relief at the native collision spacing. The basin pass
 * retains the original inlet, wildlife ground and arrival shelf. */
export function makeGraniticRelief(seed: number, half: number) {
  const shift = (random(11, 31, seed) - .5) * .095
  const bend = (random(19, 27, seed) - .5) * .14
  const heightScale = .84 + .16 * Math.sqrt(half / 1024)
  const westHeight = .92 + .18 * random(11, 19, seed)
  const eastHeight = .89 + .22 * random(11, 21, seed)
  const rim = rearCragRim(seed + 419)
  return (x: number, z: number): number => {
    const u = wrap(x / half), v = wrap(z / half)
    const west = sculptCirqueWall(-u + shift, v + bend, seed, cirqueWest, .35, .26) * westHeight
    const east = sculptCirqueWall(u - shift, v - bend * .76, seed + 173, cirqueEast, .29, .14) * eastHeight
    const rear = sculptCirqueWall(-v, u - bend, seed + 419, cirqueRear, .25, .17, rim)
    // Keep the connecting valley open where the side-wall toes and their
    // wrapped copies meet. The rear range supplies the lower skyline here.
    const alongSaddle = 1 - smooth(.27, .51, Math.abs(wrap(v + .80)))
    const acrossSaddle = 1 - smooth(.07, .24, Math.abs(wrap(u - shift * .55)))
    const flank = connected(west, east) * (1 - alongSaddle * acrossSaddle)
    const px = (u + 1) * .5, pz = (v + 1) * .5
    const meadow = 12 + 17 * noise(px * 8, pz * 8, seed + 33, 8, 8)
      + 5 * noise(px * 24, pz * 24, seed + 99, 24, 24)
    return meadow + connected(flank, rear) * heightScale
  }
}
