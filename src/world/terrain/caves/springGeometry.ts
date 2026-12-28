import { rng, smoothstep } from '../noise'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, clearLaneDistance, floorAt, hasLiftedRockFloor, springBed,
  toLocal, type CavernPlacement,
} from './cavernShape'
import type { CavernRockMesh } from './cavernVolume'
import { rockSampler, type RockHit } from './formations/surface'
import type { WonderLod } from './formations/types'

interface Surface {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
}

export interface SpringGeometry {
  stone: Surface & { cavernData: Float32Array; caveFill: Float32Array; caveMouth: Float32Array }
  water: Surface & { springFlow: Float32Array }
}

const tau = 2 * Math.PI
const ease = (t: number) => smoothstep(0, 1, t)

// Plain arrays throughout. In particular, importing the spring in the cave
// worker must not import a renderer. Adjacent strips share their vertices.
class Skin {
  pos: number[] = []
  idx: number[] = []
  vertex(x: number, y: number, z: number) {
    this.pos.push(x, y, z)
    return this.pos.length / 3 - 1
  }
  join(a: number, b: number, count: number) {
    for (let i = 1; i < count; ++i) {
      this.idx.push(a + i - 1, b + i - 1, a + i, a + i, b + i - 1, b + i)
    }
  }
  finish(): Surface {
    const p = new Float32Array(this.pos), n = new Float32Array(p.length)
    for (let i = 0; i < this.idx.length; i += 3) {
      const a = this.idx[i] * 3, b = this.idx[i + 1] * 3, c = this.idx[i + 2] * 3
      const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2]
      const u = p[c] - p[a], v = p[c + 1] - p[a + 1], w = p[c + 2] - p[a + 2]
      for (let j = i; j < i + 3; ++j) {
        const k = this.idx[j] * 3
        n[k] += y * w - z * v
        n[k + 1] += z * u - x * w
        n[k + 2] += x * v - y * u
      }
    }
    for (let k = 0; k < n.length; k += 3) {
      const len = Math.hypot(n[k], n[k + 1], n[k + 2])
      if (!len) n[k + 1] = 1
      else { n[k] /= len; n[k + 1] /= len; n[k + 2] /= len }
    }
    return { positions: p, normals: n, indices: new Uint32Array(this.idx) }
  }
}

/** The carved floor and its water level remain the sole support and liquid
 * queries. Thin deposits grow on top of that floor and have no collider. */
export function buildSpringGeometry(c: CavernPlacement, rock: CavernRockMesh, lod: WonderLod): SpringGeometry | undefined {
  const p = c.mineralPool
  if (!p) return
  const random = rng(c.seed ^ 1383), sample = rockSampler(rock)
  const stone = new Skin(), water = new Skin()
  const data: number[] = [], fill: number[] = [], mouth: number[] = [], flow: number[] = []
  const rimNormals: number[] = []
  const x = p.x - c.centreX, z = p.z - c.centreZ, y = p.surface
  const reach = Math.hypot(p.fallX - p.x, p.fallZ - p.z)
  const dx = (p.fallX - p.x) / reach, dz = (p.fallZ - p.z) / reach
  const rockPoint = (a: number, b: number, h: number, hit: RockHit, wet: number, weld = 0) => {
    const i = stone.vertex(a, h, b)
    data.push(-wet, hit.light, hit.glow, hit.volcanic)
    fill.push(hit.fill)
    mouth.push(hit.mouth)
    if (weld) rimNormals.push(i * 3, hit.nx, hit.ny, hit.nz, weld)
    return i
  }
  // In the basin the first two components are offsets from the impact.
  // For a strand they give the signed offset and its full physical width.
  const drop = (a: number, b: number, h: number, u: number, v: number, mode: number, alpha: number) => {
    flow.push(u, v, mode, alpha)
    return water.vertex(a, h, b)
  }
  const local = { s: 0, t: 0 }
  const lane = (a: number, b: number) => {
    toLocal(c, a + c.centreX, b + c.centreZ, local)
    return clearLaneDistance(c, local.s, local.t) - CLEAR_LANE_HALF
  }

  // Follow the intersection with the *drawn* bed. On the wet side the
  // lip can rise out of a few centimetres of water. On the dry side the
  // drapes follow the bank back under rock. Leave the approach open.
  const sides = [88, 44, 24][lod], phase = random() * tau, skew = random() * tau
  const folds = 7 + Math.floor(random() * 6)
  const hasFloor = c.realHole || hasLiftedRockFloor(c)
  const shelf = hasFloor && p.radius > 8 && !c.through
  const fx = p.fallX - c.centreX, fz = p.fallZ - c.centreZ
  const pool = (a: number, b: number, depth: number) =>
    drop(a, b, y, a - fx, b - fz, 0, ease(depth / 0.14))
  const centre = pool(x, z, 0.85)
  let last = -1, lastPool = -1, lastFilm = -1
  const bank = lod === 0 ? [0, 0.21, 0.32, 0.40, 0.54, 0.72, 0.81, 0.9, 1] : [0, 0.25, 0.4, 0.61, 0.81, 1]
  for (let i = 0; i <= sides; ++i) {
    const angle = tau * (i % sides) / sides
    const ca = Math.cos(angle), sa = Math.sin(angle)
    const ax = dx * ca - dz * sa, az = dz * ca + dx * sa
    const floor = (r: number) => sample(x + r * ax, z + r * az, y, true, 2)
    // In cold caves the terrain grid carries the pool. Use its spring
    // profile for the shallows, leaving an open shore without a rock lip.
    const bed = (r: number) => {
      if (hasFloor) {
        const hit = floor(r)
        if (hit) return hit.y
      }
      const wx = p.x + r * ax, wz = p.z + r * az
      toLocal(c, wx, wz, local)
      return springBed(c, wx, wz, floorAt(c, local.s))
    }
    let lo = 0, hi = p.radius
    for (let j = 0; j < 9; ++j) {
      const r = (lo + hi) * 0.5
      if (bed(r) < y - 0.06) lo = r
      else hi = r
    }
    const edge = hasFloor ? floor(lo) : null
    const bent = folds * angle + phase + 0.87 * Math.sin(3 * angle + skew) + 0.5 * Math.sin(5 * angle)
    const scallop = Math.sqrt(0.51 + 0.5 * Math.cos(bent))
    const lobe = 0.5 + 0.22 * Math.sin(3 * angle + skew) + 0.28 * Math.cos(2 * angle + phase)
    const r = lo + (0.055 - 0.13 * scallop) * (0.65 + lobe)
    const clearance = lane(x + ax * r, z + az * r)
    const size = ease((ca + 0.74 + (0.42 * lobe)) / 0.72) * ease((lobe + 0.05) / 0.44)
    const drape = Math.pow(0.5 + 0.5 * Math.cos(bent * 2 + Math.sin(angle * 7)), 3)
    const outer = (0.35 + 0.54 * lobe + 0.19 * scallop + 0.25 * drape) * size
    const spill = ease((0.42 - lobe) * 6) * size
    const crown = 0.022 + (0.044 + 0.035 * scallop) * (1 - spill) * ease((clearance + 2) / 2)
    const width = 0.26 + outer
    const apron = r - 0.32 * width
    const inner = pool(x + ax * (apron - 0.3), z + az * (apron - 0.3), y - bed(apron - 0.3))
    pool(x + ax * lo, z + az * lo, y - bed(lo))
    pool(x + ax * hi * 1.09, z + az * hi * 1.09, 0)
    if (lastPool >= 0) {
      water.idx.push(centre, inner, lastPool)
      water.join(lastPool, inner, 3)
    }
    lastPool = inner
    if (!edge || lo < 0.65 || size < 0.04) { last = lastFilm = -1; continue }
    const first = stone.pos.length / 3
    let film = -1, filmCount = 0
    for (const f of bank) {
      const radius = apron + f * width
      const a = x + ax * radius, b = z + az * radius, hit = floor(radius) ?? edge
      const step = shelf ? 0.032 * ease((f - 0.52) * 7) * ease((0.95 - f) * 7) * lobe : 0
      const top = y + crown * size - (0.09 + 0.035 * scallop) * ease((f - 0.36) * (3.5 - drape)) + step
      const base = hit.y - hit.embed
      const join = ease(f / 0.29) * ease((1 - f) / 0.24) * ease(size / 0.48)
      const h = base + (Math.min(top, Math.max(hit.y, y) + 0.105) - base) * join
      rockPoint(a, b, h, hit, join, 1 - join)
      if (shelf && f >= 0.25 && f <= 0.81 && spill > 0.2) {
        const k = drop(a, b, h + 0.002, a - fx, b - fz, -1, spill * join)
        if (film < 0) film = k
        filmCount++
      }
    }
    if (last >= 0) stone.join(last, first, bank.length)
    if (lastFilm >= 0 && film >= 0) water.join(lastFilm, film, filmCount)
    lastFilm = film
    last = first
  }

  // Trace a shallow, sinuous fold back from the outlet. Its outer rows
  // inherit the actual vaulted surface, including its shading normals.
  const sign = random() < 0.5 ? -1 : 1
  const roof = (a: number, b: number) => sample(a, b, y + 4, false, 32)
  const hit = roof(fx, fz)
  if (hit && hit.y > y + 4) {
    const split = hasFloor && !c.through && hit.y > y + 8
    const span = split ? 2.9 : 1.45 + random() * 0.65
    const depth = 0.6 + random() * 0.43
    const along = (u: number, v: number) => {
      const bend = u * 0.18 * Math.sin(skew + v * 2.2) + v * 0.17 * Math.cos(phase + v)
      return [fx + dx * (u + bend) - dz * v, fz + dz * (u + bend) + dx * v]
    }
    const fold = (u: number, v: number) => {
      const [a, b] = along(u, v)
      const host = roof(a, b)
      if (!host) return
      const l = (u + 0.84) / (span + 0.84)
      const distance = v / span
      const lip = Math.exp(-((v - 0.22 * Math.sin(u * 2.1)) ** 2) * 1.65)
      const rib = Math.pow(0.5 + 0.5 * Math.cos(8 * v + u * 0.4 + phase), 3)
      const skirt = ease(l * 3) * ease((1 - l) * 1.63) * ease((1 - Math.abs(distance)) * 1.38)
      const relief = depth * skirt * (0.18 + 0.25 * rib + 0.88 * lip + 0.43 * Math.exp(-((v - sign * 1.24) ** 2) * 5))
      const h = host.y + host.embed * (1 - skirt) - Math.min(relief, Math.max(0, host.y - y - CLEAR_LANE_TOP - 0.4))
      return {a, b, h, host, skirt}
    }
    const rows = [14, 8, 6][lod], cols = [24, 14, 9][lod]
    const grid: number[][] = []
    for (let i = 0; i <= rows; i++) {
      const row: number[] = []
      for (let j = 0; j <= cols; j++) {
        const q = fold(-0.84 + (span + 0.84) * i / rows, span * (2 * j / cols - 1))
        row.push(q ? rockPoint(q.a, q.b, q.h, q.host, q.skirt, 1 - ease(q.skirt * 2)) : -1)
        const previous = grid[i - 1]
        if (!i || !j || row[j] < 0 || row[j - 1] < 0 || previous[j] < 0 || previous[j - 1] < 0) continue
        stone.join(previous[j - 1], row[j - 1], 2)
      }
      grid.push(row)
    }

    // Look for a downhill route on a rib of the fold. Walk actual grid
    // edges so the narrow sheet follows precisely the mesh used at this tier.
    const run: number[] = []
    const height = (i: number) => stone.pos[i * 3 + 1]
    if (split) {
      let longest = 0
      for (let j = 1; j < cols; j++) {
        const side = (2 * j / cols - 1) * span * sign
        if (side < 0.85 || side > 1.68) continue
        for (const direction of [-1, 1]) {
          const path: number[] = []
          for (let row = 1; row < rows; row++) {
            const id = grid[direction > 0 ? row : rows - row][j]
            if (id < 0 || data[4 * id] > -0.22) { path.length = 0; continue }
            if (path.length && height(id) >= height(path[path.length - 1])) path.length = 0
            path.push(id)
            const score = path.length > 1 ? height(path[0]) - height(id) + 0.08 * path.length : 0
            if (score > longest) {
              longest = score
              run.splice(0, run.length, ...path)
            }
          }
        }
      }
    }

    // Thin sheets accelerate and contract. Below the split each daughter
    // keeps its own part of the original width, with air between strands.
    const ribbon = (count: number, path: (t: number) => number[]) => {
      let prev = -1
      for (let j = 0; j <= count; ++j) {
        const [a, h, b, w, alpha] = path(j / count)
        const next = water.pos.length / 3
        for (const side of [-1, -0.54, 0.54, 1]) {
          drop(a - dz * w * 0.5 * side, b + dx * w * 0.5 * side, h, side, w, 1, Math.abs(side) === 1 ? 0 : alpha)
        }
        if (prev >= 0) water.join(prev, next, 4)
        prev = next
      }
    }
    for (let stream = 0; stream < (run.length ? 2 : 1); stream++) {
      const lip = stream ? run[run.length - 1] : grid[Math.round(rows * 0.92 / (span + 0.84))][Math.floor(cols / 2)]
      if (lip < 0) continue
      const startX = stone.pos[3 * lip], startZ = stone.pos[3 * lip + 2]
      const width = stream ? 0.21 : split ? 1.08 : 0.52 + random() * 0.27
      // The smaller run takes a longer route along the rock before it
      // clears the lower lip. Follow the stone at every intermediate row.
      if (stream) ribbon(run.length - 1, t => {
        const id = run[Math.round(t * (run.length - 1))]
        return [stone.pos[id * 3], height(id) - 0.032, stone.pos[id * 3 + 2], width * (1.26 - 0.26 * t), 0.64 * ease(t * 4)]
      })
      const free = height(lip) + (stream ? -0.032 : 0.075)
      const travel = stream ? 0.08 : 0.23
      const splitAt = stream ? 0.67 : 0.49
      const curve = (f: number, lateral: number, share: number, alpha: number) => {
        const w = width / Math.sqrt(1 + 4.8 * f)
        const u = travel * Math.sqrt(f)
        const a = startX - dx * u, b = startZ - dz * u
        return [a - dz * w * lateral, free + (y - free) * f, b + dx * w * lateral, w * share, alpha]
      }
      ribbon(lod === 0 ? 8 : 5, t => curve(t * splitAt, 0, 1, 0.73))
      const threads = stream ? 2 : [5, 3, 2][lod]
      for (let i = 0; i < threads; i++) {
        const centre = (i + 0.5) / threads - 0.5
        const part = 0.64 + 0.32 * random()
        ribbon([8, 5, 4][lod], t => curve(splitAt + (1 - splitAt) * t, centre, (1 - (1 - part) * ease(t * 4)) / threads, 0.74 - 0.28 * t))
      }
      // Low scalloped crown around the landing. Keep the splash close
      // to the width of this stream, even on broad shelves.
      const a = startX - dx * travel, b = startZ - dz * travel
      const count = lod === 0 ? 22 : 12
      let prev = -1
      for (let k = 0; k <= count; k++) {
        const angle = (k % count) * tau / count
        const r = width * (0.28 + 0.062 * Math.cos(3 * angle + phase))
        const next = water.pos.length / 3
        for (const f of [0, 1]) {
          const u = r * (1 + f * 0.63)
          drop(a + u * Math.cos(angle), b + u * Math.sin(angle), y + f * width * (0.18 + 0.11 * Math.sin(7 * angle + skew)), 0, 0, 2, (1 - f) * 0.74)
        }
        if (prev >= 0) water.join(prev, next, 2)
        prev = next
      }
    }
  }

  const mineral = stone.finish()
  const n = mineral.normals
  for (let i = 0; i < rimNormals.length; i += 5) {
    const k = rimNormals[i], share = rimNormals[i + 4]
    for (let j = 0; j < 3; j++) n[k + j] += (rimNormals[i + j + 1] - n[k + j]) * share
    const scale = 1 / Math.max(0.0001, Math.hypot(n[k], n[k + 1], n[k + 2]))
    for (let j = 0; j < 3; j++) n[k + j] *= scale
  }
  return {
    stone: { ...mineral, cavernData: new Float32Array(data), caveFill: new Float32Array(fill), caveMouth: new Float32Array(mouth) },
    water: { ...water.finish(), springFlow: new Float32Array(flow) },
  }
}
