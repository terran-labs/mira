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

function noise(x: number, z: number, seed: number) {
  const i = Math.floor(x), j = Math.floor(z)
  const u = smooth(0, 1, x - i), v = smooth(0, 1, z - j)
  return mix(mix(random(i, j, seed), random(i + 1, j, seed), u),
    mix(random(i, j + 1, seed), random(i + 1, j + 1, seed), u), v)
}

type Crest = readonly [station: number, offset: number, height: number]

// Each line describes the spine of one connected massif. Low stations are
// full-depth saddles. Their location and spacing establish the drainage.
const west: readonly Crest[] = [
  [-1, .62, 12], [-.87, .57, 365], [-.67, .43, 566], [-.51, .52, 508],
  [-.30, .58, 362], [-.04, .65, 196], [.16, .72, 126], [.36, .70, 370],
  [.59, .61, 469], [.76, .53, 240], [1, .62, 12],
]
const east: readonly Crest[] = [
  [-1, .64, 12], [-.83, .56, 463], [-.60, .54, 431], [-.41, .62, 314],
  [-.19, .74, 178], [.04, .70, 225], [.25, .57, 433], [.49, .55, 515],
  [.67, .57, 340], [.84, .65, 192], [1, .64, 12],
]
const headwall: readonly Crest[] = [
  [-1, .78, 12], [-.68, .78, 425], [-.43, .76, 525], [-.18, .84, 411],
  [.07, .89, 331], [.29, .78, 486], [.51, .73, 426], [.72, .79, 336], [1, .78, 12],
]

function connected(a: number, b: number) {
  // Rounded junction between separate drainage faces, without an elevated
  // skirt where both contributions have already tapered out.
  return Math.max(a, b) + Math.min(a, b) * .22 * (1 - smooth(0, 125, Math.abs(a - b)))
}

function face(across: number, station: number, seed: number, line: readonly Crest[], flank: boolean) {
  if (station <= -1 || station >= 1) return 0
  let i = 0
  while (station > line[i + 1][0]) i++
  const [az, ax, ah] = line[i], [bz, bx, bh] = line[i + 1]
  const t = smooth(az, bz, station)
  const drift = noise(station * 8.3, 13, seed) - .5
  const crest = mix(ax, bx, t) + drift * .045
  const height = mix(ah, bh, t) * (.96 + drift * .15)
  const cross = across - crest
  const side = cross < 0 ? (flank ? .43 : .34) : .36
  const distance = Math.abs(cross) / side
  if (distance > 1.26) return 0

  const runnel = smooth(.54, .84, noise(station * 32 + cross * 4, cross * 3.5, seed + 71))
  const crossJoint = smooth(.52, .83, noise(station * 13 - cross * 6, cross * 28, seed + 16))
  const stepWarp = (noise(station * 9.5, cross * 3, seed + 47) - .5) * .13
  const r = distance + stepWarp + runnel * .13
  const cap = .28 * (1 - smooth(.04, .32, r))
  const upperWall = .36 * (1 - smooth(.38, .62, r))
  const lowerWall = .24 * (1 - smooth(.67, .90, r))
  const talus = .12 * (1 - smooth(.73, 1.2, distance + stepWarp))
  const cut = (37 * runnel + 17 * crossJoint) * smooth(.17, .50, distance)
    * (1 - smooth(.79, 1.09, distance))
  const end = 1 - smooth(.89, 1, Math.abs(station))
  return Math.max(0, height * (cap + upperWall + lowerWall + talus) - cut) * end
}

/** The glacial structure runs through the tile in metres at the existing
 * collision resolution. Scale its entire outline, rather than bending
 * individual mountains toward the horizon. */
export function makeGraniticRelief(seed: number, half: number) {
  const variant = seed === 1 ? -.43 : seed === 373048 ? .41 : random(9, 13, seed) - .5
  const displacement = (random(9, 17, seed) - .5) * .14
  const vertical = .84 + .16 * Math.sqrt(half / 1024) + variant * .14
  return (x: number, z: number) => {
    const u = x / half, v = z / half
    const wrappedEdge = Math.max(Math.abs(u), Math.abs(v))
    const edge = 1 - smooth(.79, .98, wrappedEdge)
    if (edge === 0) return 12
    const westWall = face(-u + displacement + .09 * v, v + variant * .15, seed, west, true)
    const eastWall = face(u - displacement - .045 * v, v - variant * .18, seed + 167, east, true)
    const rear = face(-v, u + variant * .24, seed + 439, headwall, false)
    const rock = connected(connected(westWall, eastWall), rear)
    const meadow = 12 + 18 * noise(u * 4, v * 4, seed + 33) + 6 * noise(u * 16, v * 16, seed + 99)
    return mix(12, meadow + rock * vertical, edge)
  }
}
