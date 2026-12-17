import * as T from 'three'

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

export function lakeDistance(x: number, z: number) {
  const bend = -5 * Math.sin(z * 0.035) + 2.3 * Math.sin(z * 0.101)
  const body = Math.hypot((x - bend) / 48, (z + 70) / 106)
  return (body - 1) * 42 + 2.1 * Math.sin(z * 0.16 + x * 0.12) + 0.7 * Math.sin(x * 0.39 - z * 0.24)
}

const summits = [
  [-136, -207, 93, 62, 127, 0.47], [-94, -255, 68, 55, 145, 0.64],
  [83, -265, 97, 59, 143, 0.40], [147, -282, 84, 68, 118, 0.54],
  [19, -361, 58, 74, 111, 0.64], [-80, -387, 78, 89, 156, 0.55],
  [224, -402, 120, 83, 148, 0.60],
] as const

export function ground(x: number, z: number) {
  const shore = lakeDistance(x, z)
  if (shore < 0) return Math.max(-15, shore * 0.54)
  const beach = 1 - Math.exp(-shore * 0.27)
  const dirt = beach * (0.75 + 1.35 * noise(x * 0.06, z * 0.06) + 0.35 * noise(x * 0.24, z * 0.24))
  const benches = 8 * mound(x, z, -69, -63, 37, 86) + 7 * mound(x, z, 69, -69, 26, 82)
  const outcrop = 17 * mound(x, z, 53, -21, 15, 24)
  const u = x + (noise(x * 0.026, z * 0.025) - 0.5) * 25
  const v = z + (noise(x * 0.02 + 7, z * 0.018) - 0.5) * 20
  let massif = 0
  for (const [cx, cz, width, run, height, shape] of summits) {
    const radius = Math.hypot((u - cx + (v - cz) * 0.18) / width, (v - cz) / run)
    const dome = Math.pow(clamp(1 - radius ** 2), shape)
    const skirt = 0.15 * mound(u, v, cx, cz, width * 1.24, run * 1.2)
    const gullies = (noise(x * 0.095 + z * 0.026, z * 0.042) - 0.54) * 9 * smooth(0.1, 0.8, dome)
    massif = Math.max(massif, (0.86 * dome + skirt) * height + gullies)
  }
  const sheet = (massif * 0.235 + 0.35 * Math.sin(x * 0.06) + 0.2 * Math.sin(z * 0.08)) % 1
  const sheets = (smooth(0.10, 0.34, sheet) - sheet) *
    smooth(14, 48, massif) * mix(0.7, 3.4, noise(x * 0.034, z * 0.036))
  return shore * 0.16 * Math.exp(-shore / 16) + beach * (benches + outcrop + massif + sheets) + dirt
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
  const xs = axis([[-470, -96, 60], [-96, 96, 130], [96, 470, 60]], low)
  const zs = axis([[-610, -190, 74], [-190, -38, 52], [-38, 51, 88], [51, 160, 16]], low)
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
