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

// Each line describes the spine of one connected massif. Low stations are
// full-depth saddles. Their location and spacing establish the drainage.
const west: readonly Crest[] = [
  [-1, .62, 282], [-.87, .57, 365], [-.67, .43, 566], [-.51, .52, 508],
  [-.30, .58, 362], [-.04, .65, 196], [.16, .72, 126], [.36, .70, 370],
  [.59, .61, 469], [.76, .53, 240], [1, .62, 282],
]
const east: readonly Crest[] = [
  [-1, .64, 219], [-.83, .56, 463], [-.60, .54, 431], [-.41, .62, 314],
  [-.19, .74, 178], [.04, .70, 225], [.25, .57, 433], [.49, .55, 515],
  [.67, .57, 340], [.84, .65, 192], [1, .64, 219],
]
const headwall: readonly Crest[] = [
  [-1, .78, 204], [-.68, .78, 425], [-.43, .76, 525], [-.18, .84, 411],
  [.07, .89, 331], [.29, .78, 486], [.51, .73, 426], [.72, .79, 336], [1, .78, 204],
]

function connected(a: number, b: number) {
  // Rounded junction between separate drainage faces, without an elevated
  // skirt where both contributions have already tapered out.
  const width = 60 * smooth(0, 95, a) * smooth(0, 95, b)
  const overlap = width - Math.abs(a - b)
  return Math.max(a, b) + (overlap > 0 ? overlap * overlap / (4 * width) : 0)
}

function face(across: number, along: number, seed: number, line: readonly Crest[], flank: boolean) {
  const station = wrap(along)
  const phase = (station + 1) * .5
  let i = 0
  while (i < line.length - 2 && station > line[i + 1][0]) i++
  const [az, ax, ah] = line[i], [bz, bx, bh] = line[i + 1]
  const t = smooth(az, bz, station)
  const drift = noise(phase * 16, 13, seed, 16) - .5
  const bend = noise(phase * 3, 17, seed + 45, 3) - .5
  const crest = mix(ax, bx, t) + drift * .045 + bend * .13
  const height = mix(ah, bh, t) * (.96 + drift * .15)
  const cross = wrap(across - crest)
  const side = cross < 0 ? (flank ? .43 : .34) : .36
  const distance = Math.abs(cross) / side
  if (distance > 1.30) return 0

  const runnel = smooth(.54, .84, noise(phase * 64 + cross * 4, cross * 3.5, seed + 71, 64))
  const crossJoint = smooth(.52, .83, noise(phase * 26 - cross * 6, cross * 28, seed + 16, 26))
  const stepWarp = (noise(phase * 19, cross * 3, seed + 47, 19) - .5) * .13
  const r = distance + stepWarp + runnel * .13
  const cap = .28 * (1 - smooth(.04, .32, r))
  const upperWall = .36 * (1 - smooth(.38, .62, r))
  const lowerWall = .24 * (1 - smooth(.67, .90, r))
  const talus = .12 * (1 - smooth(.73, 1.2, distance + stepWarp))
  const cut = (37 * runnel + 17 * crossJoint) * smooth(.17, .50, distance)
    * (1 - smooth(.79, 1.09, distance))
  return Math.max(0, height * (cap + upperWall + lowerWall + talus) - cut)
}

/** The glacial structure runs through the tile in metres at the existing
 * collision resolution. Scale its entire outline, rather than bending
 * individual mountains toward the horizon. */
export function makeGraniticRelief(seed: number, half: number) {
  const variant = random(9, 13, seed) - .5
  const displacement = (random(9, 17, seed) - .5) * .14
  const vertical = .84 + .16 * Math.sqrt(half / 1024) + variant * .14
  return (x: number, z: number) => {
    const u = wrap(x / half), v = wrap(z / half)
    const westWall = face(-u + displacement, v + variant * .15, seed, west, true)
    const eastWall = face(u - displacement, v - variant * .18, seed + 167, east, true)
    const rear = face(-v, u + variant * .24, seed + 439, headwall, false)
    const rock = connected(connected(westWall, eastWall), rear)
    const px = (u + 1) * .5, pz = (v + 1) * .5
    const meadow = 12 + 18 * noise(px * 8, pz * 8, seed + 33, 8, 8)
      + 6 * noise(px * 32, pz * 32, seed + 99, 32, 32)
    return meadow + rock * vertical
  }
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
const cirqueRear: readonly Crest[] = [
  [-1, .85, 227], [-.66, .86, 402], [-.45, .85, 491], [-.25, .91, 347],
  [-.04, .94, 195], [.20, .91, 287], [.38, .88, 354], [.59, .87, 309], [1, .85, 227],
]

function sculptCirqueWall(
  across: number, along: number, seed: number, line: readonly Crest[], frontWidth: number, wall: number,
) {
  const station = wrap(along)
  const phase = (station + 1) * .5
  let i = 0
  while (i < line.length - 2 && station > line[i + 1][0]) i++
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
  return Math.max(0, height * (crown + cap + ledge + talus) - recess * lip * 38)
}

/** Separate cirque candidate. The caller keeps the existing inlet preservation
 * blend and selects this only for a fresh terrain revision. */
export function makeSierraCirque(seed: number, half: number) {
  const shift = (random(11, 31, seed) - .5) * .095
  const bend = (random(19, 27, seed) - .5) * .14
  const heightScale = .84 + .16 * Math.sqrt(half / 1024)
  const westHeight = .92 + .18 * random(11, 19, seed)
  const eastHeight = .89 + .22 * random(11, 21, seed)
  return (x: number, z: number): number => {
    const u = wrap(x / half), v = wrap(z / half)
    const west = sculptCirqueWall(-u + shift, v + bend, seed, cirqueWest, .35, .26) * westHeight
    const east = sculptCirqueWall(u - shift, v - bend * .76, seed + 173, cirqueEast, .29, .14) * eastHeight
    const rear = sculptCirqueWall(-v, u - bend, seed + 419, cirqueRear, .25, .17)
    const px = (u + 1) * .5, pz = (v + 1) * .5
    const meadow = 12 + 17 * noise(px * 8, pz * 8, seed + 33, 8, 8)
      + 5 * noise(px * 24, pz * 24, seed + 99, 24, 24)
    return meadow + connected(connected(west, east), rear) * heightScale
  }
}
