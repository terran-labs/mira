import * as T from 'three'
import { lakeDistance } from './inlet'

export { lakeDistance } from './inlet'

export const seed = 762031
export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))
export const mix = (a: number, b: number, t: number) => a + (b - a) * t
export function smooth(lo: number, hi: number, x: number) {
  const t = clamp((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

export function random(initial: number) {
  let state = initial >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function hash(x: number, z: number) {
  let k = Math.imul(x, 1597334677) ^ Math.imul(z, 3812015801) ^ seed
  k = Math.imul(k ^ (k >>> 16), 0x45d9f3b)
  return ((k ^ (k >>> 16)) >>> 0) / 4294967296
}

export function noise(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z)
  const u = smooth(0, 1, x - i), v = smooth(0, 1, z - j)
  return mix(mix(hash(i, j), hash(i + 1, j), u), mix(hash(i, j + 1), hash(i + 1, j + 1), u), v)
}

function mound(x: number, z: number, cx: number, cz: number, rx: number, rz: number) {
  return Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2))
}

// The first two walls bound the glacial valley. Lower shoulders behind
// them keep the central saddle open and give the foreground walls scale.
interface Wall {
  x: number
  front: number
  width: number
  depth: number
  height: number
  strike: number
  crown: number
  variation: number
  // Center, width and setback of the chutes, in wall-local coordinates.
  chutes: readonly [center: number, width: number, setback: number][]
}

const walls: readonly Wall[] = [
  {
    x: -145, front: -171, width: 119, depth: 128, height: 127, strike: -.25, crown: -.25, variation: 2.7,
    chutes: [[-.64,.13,13], [.16,.18,26], [.62,.09,17]],
  },
  {
    x: 112, front: -238, width: 107, depth: 135, height: 119, strike: .22, crown: -.11, variation: 19.2,
    chutes: [[-.57,.16,21], [-.09,.10,26], [.37,.15,23], [.75,.11,12]],
  },
  { x: -42, front: -293, width: 93, depth: 133, height: 60, strike: -.19, crown: -.34, variation: 7, chutes: [[.18,.18,11]] },
  { x: 34, front: -361, width: 93, depth: 144, height: 74, strike: .21, crown: .24, variation: 31, chutes: [[-.27,.17,13]] },
  { x: -134, front: -370, width: 108, depth: 141, height: 102, strike: -.27, crown: .24, variation: 9, chutes: [[.03,.18,19]] },
  { x: 232, front: -434, width: 123, depth: 156, height: 96, strike: .16, crown: -.47, variation: 44, chutes: [[-.18,.18,16]] },
]

function escarpment(x: number, z: number, wall: Wall) {
  const along = x - wall.x
  const u = along / wall.width
  if (Math.abs(u) >= 1.22 || z < wall.front - wall.depth - 60 || z > wall.front + 73) return 0

  // A common oblique strike ties the buttresses together. The curved return
  // withdraws at the flank and a wide central scoop exposes the rock behind.
  const quarry = noise(u * 2.6 + wall.variation, z * .014) - .5
  const scoop = 15 * Math.exp(-((u - wall.crown) ** 2) / .32)
  const face = wall.front + along * wall.strike - scoop - 12 * u * u + 9 * quarry
  const intoWall = face - z
  let incision = 0
  for (const [center, width, setback] of wall.chutes) {
    const bend = intoWall * .0032 * Math.sign(wall.strike) + .058 * quarry
    const fromChute = (u - center - bend) / width
    incision += setback * Math.exp(-fromChute * fromChute)
  }
  const throughFace = smooth(-21, -1, intoWall) * (1 - smooth(32, 71, intoWall))
  const section = intoWall - incision * throughFace
  const shoulder = clamp(1 - Math.abs(u) ** 3.1)
  const outline = shoulder ** .67 * smooth(0, .20, shoulder)
  const crest = .96 + .16 * smooth(-.57, -.49, u - wall.crown)
    - .16 * smooth(.29, .36, u - wall.crown)
    - .12 * smooth(.60, .72, u - wall.crown)
    + .085 * (noise(along * .077, wall.variation) - .5)
  const back = 1 - smooth(wall.depth * .39, wall.depth, intoWall)

  // Three hand-placed plates make broad, uneven shelves. One flank loses
  // its middle shelf where the face opens into a chute.
  const oblique = section + (u - wall.crown) * 9 + 5 * quarry
  // Displace the rock front along the strike. A vertical cleft should read
  // from the crest through the face, even where the ledge below it turns.
  const strike = along + .22 * section + 5 * quarry
  const fissure = noise(strike * .11, wall.variation)
  const rise = oblique - 8 * fissure ** 3 + 3 * noise(strike * .24, section * .031)
  const terrace = .17 * smooth(-19, -6, rise)
    + .56 * smooth(-2, 8, rise)
    + .27 * smooth(9, 21, rise + 6 * u * u)
  const bedrock = wall.height * outline * crest * terrace * back
  const scoopFloor = 1 - .09 * smooth(7, 25, incision) * throughFace
  const apron = 16 * smooth(-58, 1, intoWall) * (1 - smooth(8, 36, intoWall))
    * (1 - smooth(.64, 1.19, Math.abs(u))) * (.67 + .26 * noise(u * 5.5, wall.variation))
  const flakeField = noise(along * .17 + intoWall * .07, intoWall * .14 + wall.variation)
  const flakes = (flakeField - .5) * 7.5 * smooth(21, 64, bedrock) * throughFace
  return bedrock * scoopFloor + apron + flakes
}

export function ground(x: number, z: number) {
  const shore = lakeDistance(x, z)
  if (shore < 0) return Math.max(-15, shore * 0.54)
  const beach = 1 - Math.exp(-shore * 0.27)
  const dirt = beach * (0.75 + 1.35 * noise(x * 0.06, z * 0.06) + 0.35 * noise(x * 0.24, z * 0.24))
  const benches = 8 * mound(x, z, -69, -63, 37, 86) + 7 * mound(x, z, 69, -69, 26, 82)
  const shoulder = mound(x + (noise(x * .095, z * .085) - .5) * 7, z, 54, -23, 15, 22)
  const outcrop = 16 * smooth(.10, .83, shoulder) * (.73 + .27 * noise(x * .21 + z * .13, z * .2))
  let massif = 0
  for (const wall of walls) massif = Math.max(massif, escarpment(x, z, wall))
  return shore * .16 * Math.exp(-shore / 16) + beach * (benches + outcrop + massif) + dirt
}

function axis(spans: ReadonlyArray<readonly [number, number, number]>, low: boolean) {
  const result = [spans[0][0]]
  for (const [a, b, count] of spans) {
    const n = low ? Math.ceil(count * 0.62) : count
    for (let i = 1; i <= n; i++) result.push(mix(a, b, i / n))
  }
  return result
}

export function terrain(low: boolean) {
  const xs = axis([[-470, -207, 30], [-207, -53, 56], [-53, 53, 76], [53, 204, 58], [204, 470, 30]], low)
  const zs = axis([[-610, -350, 29], [-350, -120, 95], [-120, -38, 34], [-38, 51, 57], [51, 160, 15]], low)
  const positions: number[] = [], indices: number[] = []
  for (const z of zs) for (const x of xs) positions.push(x, ground(x, z), z)
  for (let j = 1; j < zs.length; j++) {
    for (let i = 1; i < xs.length; i++) {
      const a = (j - 1) * xs.length + i - 1
      const b = a + xs.length
      indices.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

export interface TerrainShelf {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

// Keep the Low perimeter and copy the High grid inside it. The four strips
// between the grids join existing vertices, including at the strip corners.
export function refineTerrainShelf(low: T.BufferGeometry, high: T.BufferGeometry, shelf: TerrainShelf) {
  function grid(geometry: T.BufferGeometry) {
    const positions = geometry.getAttribute('position')
    let columns = 1
    while (columns < positions.count && positions.getZ(columns) === positions.getZ(0)) columns++
    const rows = positions.count / columns
    return {
      positions, columns, rows,
      xs: Array.from({ length: columns }, (_, i) => positions.getX(i)),
      zs: Array.from({ length: rows }, (_, i) => positions.getZ(i * columns)),
    }
  }
  function surround(axis: number[], start: number, end: number) {
    const first = axis.findIndex(value => value >= start) - 1
    const last = axis.findIndex(value => value > end)
    if (first < 0 || last <= first) throw new Error('The survey shelf needs a perimeter inside both terrain grids')
    return [first, last] as const
  }
  const coarse = grid(low), fine = grid(high)
  const [dx0, dx1] = surround(fine.xs, shelf.minX, shelf.maxX)
  const [dz0, dz1] = surround(fine.zs, shelf.minZ, shelf.maxZ)
  const [x0, x1] = surround(coarse.xs, fine.xs[dx0], fine.xs[dx1])
  const [z0, z1] = surround(coarse.zs, fine.zs[dz0], fine.zs[dz1])
  const positions = Array.from(coarse.positions.array)
  const indices: number[] = []
  const coarseIndex = low.getIndex()!
  for (let z = 0; z < coarse.rows - 1; z++) for (let x = 0; x < coarse.columns - 1; x++) {
    if (x >= x0 && x < x1 && z >= z0 && z < z1) continue
    const offset = (z * (coarse.columns - 1) + x) * 6
    for (let i = 0; i < 6; i++) indices.push(coarseIndex.getX(offset + i))
  }
  const firstDense = positions.length / 3
  const denseColumns = dx1 - dx0 + 1
  const denseId = (x: number, z: number) => firstDense + (z - dz0) * denseColumns + x - dx0
  const coarseId = (x: number, z: number) => z * coarse.columns + x
  for (let z = dz0; z <= dz1; z++) for (let x = dx0; x <= dx1; x++) {
    const i = z * fine.columns + x
    positions.push(fine.positions.getX(i), fine.positions.getY(i), fine.positions.getZ(i))
    if (x === dx0 || z === dz0) continue
    const a = denseId(x - 1, z - 1), b = denseId(x - 1, z)
    indices.push(a, b, a + 1, a + 1, b, b + 1)
  }
  function strip(outer: number[], inner: number[], component: 0 | 2) {
    function emit(a: number, b: number, c: number) {
      const dx1 = positions[b * 3] - positions[a * 3]
      const dz1 = positions[b * 3 + 2] - positions[a * 3 + 2]
      const dx2 = positions[c * 3] - positions[a * 3]
      const dz2 = positions[c * 3 + 2] - positions[a * 3 + 2]
      if (dz1 * dx2 > dx1 * dz2) indices.push(a, b, c)
      else indices.push(a, c, b)
    }
    let a = 0, b = 0
    while (a < outer.length - 1 || b < inner.length - 1) {
      const nextOuter = a + 1 < outer.length ? positions[outer[a + 1] * 3 + component] : Infinity
      const nextInner = b + 1 < inner.length ? positions[inner[b + 1] * 3 + component] : Infinity
      if (nextOuter <= nextInner) {
        emit(outer[a], outer[a + 1], inner[b])
        a++
      } else {
        emit(outer[a], inner[b + 1], inner[b])
        b++
      }
    }
  }
  for (const [coarseZ, denseZ] of [[z0, dz0], [z1, dz1]]) {
    strip(
      Array.from({ length: x1 - x0 + 1 }, (_, i) => coarseId(x0 + i, coarseZ)),
      Array.from({ length: dx1 - dx0 + 1 }, (_, i) => denseId(dx0 + i, denseZ)), 0,
    )
  }
  for (const [coarseX, denseX] of [[x0, dx0], [x1, dx1]]) {
    strip(
      Array.from({ length: z1 - z0 + 1 }, (_, i) => coarseId(coarseX, z0 + i)),
      Array.from({ length: dz1 - dz0 + 1 }, (_, i) => denseId(denseX, dz0 + i)), 2,
    )
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export interface Contact {
  x: number
  z: number
  radius: number
  shade: number
}

export const contactBounds = new T.Vector4(-100, -206, 200, 266)

export function contactMap(contacts: readonly Contact[]) {
  const size = 512
  const data = new Uint8Array(size * size).fill(255)
  const { x, y, z: width, w: depth } = contactBounds
  for (const contact of contacts) {
    const u = (contact.x - x) / width * size, v = (contact.z - y) / depth * size
    const rx = contact.radius / width * size, rz = contact.radius / depth * size
    for (let j = Math.max(0, Math.floor(v - rz)); j < Math.min(size, v + rz + 1); j++) {
      for (let i = Math.max(0, Math.floor(u - rx)); i < Math.min(size, u + rx + 1); i++) {
        const fade = clamp(1 - Math.hypot((i - u) / rx, (j - v) / rz))
        const value = Math.round(255 * (1 - contact.shade * fade ** 1.35))
        const index = j * size + i
        data[index] = Math.min(data[index], value)
      }
    }
  }
  const map = new T.DataTexture(data, size, size, T.RedFormat)
  map.magFilter = map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return map
}
