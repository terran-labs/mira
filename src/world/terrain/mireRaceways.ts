import { CHASE_STAND } from '../../core/chaseStand'
import { HeightSampler } from './sampler'
import { laneDrives } from '../architecture/siteFootprint'
import { spaceBaseBare, spaceBaseSolids } from '../architecture/baseFootprint'
import type { TerrainData, TerrainPass } from './generate'
import { hash2, length2D, smoothstep } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'

type Point = { x: number; z: number }
type Lane = Point & { dx: number; dz: number }
export type Raceway = Lane & { radius: number; straight: number; floor: number; bend: number; crossing?: boolean }
export type Shale = Lane & { length: number; width: number; rise: number; foot: number; variant: number; standing?: boolean }
export type MireCourse = { tracks: Raceway[]; entrance?: Lane & {dist:number}; slabs: Shale[]; surface: Uint8Array }

// Reserve crossed cells, including the space to land and drive around a jump.
// Index the existing terrain once. No extra work goes into height queries.
export function meadow(data: TerrainData) {
  const { size, cell, resolution: n, heights, roadDist } = data
  const half = size / 2
  const marked = new Uint8Array(n * n)
  function reserve(x: number, z: number, r: number) {
    const reach = r + cell
    for (let j = Math.floor((z + half - reach) / cell); j <= (z + half + reach) / cell; j++) {
      const v = j * cell - half - z
      const span = Math.sqrt(Math.max(0, reach * reach - v * v))
      const row = ((j + n - 1) % (n - 1)) * n
      for (let i = Math.floor((x + half - span) / cell); i <= (x + half + span) / cell; i++) {
        marked[row + ((i + n - 1) % (n - 1))] = 1
      }
    }
  }
  const { lake, pools, rivers } = data.lava
  if (lake) reserve(lake.x, lake.z, lake.radius + 12)
  for (const p of pools) reserve(p.x, p.z, p.radius + 12)
  for (const river of rivers) {
    for (const p of river.points) reserve(p.x, p.z, river.width / 2 + 12)
  }
  for (const c of data.caverns ?? []) reserve(c.centreX, c.centreZ, c.clearRadius + 8)
  for (const c of data.caves ?? []) reserve(c.x, c.z, c.depthBack + c.chamberRadius + 10)
  for (const p of data.layout.spawns) reserve(p.x, p.z, 44)
  for (const b of data.spaceBases ?? []) {
    // Reuse the cave survey's ground reservations. Round outwards
    // to a millimetre before rasterising the surveyed world coordinates.
    for (const p of spaceBaseBare(b)) {
      reserve(Math.floor(p.x * 1000) / 1000, Math.floor(p.z * 1000) / 1000, Math.floor(p.r * 1000) / 1000 + 6)
    }
    for (const p of b.caveGround ?? []) reserve(p.x, p.z, p.r + 4)
    if (b.featured) {
      reserve(b.featured.x, b.featured.z, 40)
      for (const p of b.featured.spots ?? []) reserve(p.x, p.z, 12)
    }
  }
  for (const a of data.arches ?? []) reserve(a.x, a.z, a.halfSpan + 2 * a.pierRadius + 8)
  for (const a of data.architectures ?? []) reserve(a.x, a.z, a.radius * a.scale + 12)
  if (data.monument) reserve(data.monument.x, data.monument.z, data.monument.radius + 14)

  // A summed area table rejects roads, water and occupied lots before
  // sampling a candidate's relief. Leave the wrapping seam untouched.
  const sum = new Uint32Array(n * n)
  for (let z = 1; z < n; z++) {
    let count = 0
    for (let i = z * n + 1; i < (z + 1) * n; i++) {
      if (marked[i] || heights[i] < 2 || roadDist[i] < ROAD_FLAT_HALF + cell * 2) count++
      sum[i] = sum[i - n] + count
    }
  }
  const pad = data.spaceBases?.[0]?.featured
  function open(x: number, z: number, rx: number, rz: number, nearPad = false) {
    const l = Math.floor((x + half - rx) / cell) - 1,
      r = Math.floor((x + half + rx) / cell) + 1
    const a = Math.floor((z + half - rz) / cell) - 1,
      b = Math.floor((z + half + rz) / cell) + 1
    if (l < 0 || r >= n || a < 0 || b >= n) return false
    if (sum[b * n + r] - sum[b * n + l] !== sum[a * n + r] - sum[a * n + l]) return false
    if (pad && !nearPad) {
      const u = Math.abs(x-pad.x), v = Math.abs(z-pad.z)
      const a = Math.max(0, Math.min(u,size-u)-rx-cell)
      const b = Math.max(0, Math.min(v,size-v)-rz-cell)
      if (a*a+b*b < (58+cell)*(58+cell)) return false
    }
    return true
  }
  open.room = (i: number, m: number) => {
    const left = i - m - 1,
      right = i + m + 1
    const top = (m + 1) * n,
      bottom = (m + 1) * n
    return sum[right + bottom] - sum[left + bottom] === sum[right - top] - sum[left - top]
  }
  return open
}

const bank = 20
const shoulder = 6
const fade = 15
const run = 52

export function planMire(data: TerrainData): MireCourse {
  const { size, cell, seed, resolution: n, heights } = data
  const half = size / 2
  const wrap = (v: number) => v - size * Math.floor(v / size + 0.5)
  const tracks: Raceway[] = [],
    slabs: Shale[] = []
  const open = meadow(data)
  const sampler = new HeightSampler(data)
  const height = sampler.heightAt.bind(sampler)
  const home = data.spaceBases?.[0],
    base = home?.featured
  const pad = base?.joined ? base : data.layout.spawns[0]
  const fx = home ? wrap(pad.x - home.x) : 0,
    fz = home ? wrap(pad.z - home.z) : 0
  const sight = home
    ? spaceBaseSolids(home)
        .map((b) => {
          const x = Math.floor(wrap(b.x - pad.x) * 1000) / 1000,
            z = Math.floor(wrap(b.z - pad.z) * 1000) / 1000
          return { x, z, r: Math.floor(b.r * 1000) / 1000, d: length2D(x, z) }
        })
        .filter((b) => b.d > b.r && b.d < 110)
    : []
  const roads = data.roads.map((road) =>
    road.points.filter((p) => Math.abs(wrap(p.x - pad.x)) < 400 && Math.abs(wrap(p.z - pad.z)) < 400),
  )
  const district = Math.max(1, length2D(fx, fz))
  const used: { x: number; z: number; rx: number; rz: number }[] = []
  function free(x: number, z: number, rx: number, rz: number) {
    if (!open(x, z, rx, rz)) return false
    for (const u of used) {
      if (Math.abs(u.x - x) < rx + u.rx && Math.abs(u.z - z) < rz + u.rz) return false
    }
    return true
  }
  function h(x: number, z: number) {
    return heights[Math.floor((z + half) / cell + 0.5) * n + Math.floor((x + half) / cell + 0.5)]
  }
  // Keep a small pitch across a basin. A deep cut on the uphill side
  // and a tall unsupported downhill wall would turn it into a trap.
  function track(first: boolean, capsule: boolean, small = false, limit = Infinity): boolean {
    let best = limit,
      chosen: Raceway | undefined
    const radius = capsule ? (small ? 35 : 36) : small ? 12 : 24
    const straight = capsule ? (small ? 40 : 56) : 0
    const r = radius + bank + shoulder + fade
    const origin = first ? pad : { x: 0, z: 0 }
    const reach = first ? 300 : half - r
    const step = first ? (small ? 8 : 12) : small ? 12 : 24
    let rx = 0,
      rz = 0
    for (let j = -reach; j <= reach; j += step)
      for (let i = -reach; i <= reach; i += step) {
        const x = wrap(cell * Math.floor((origin.x + i) / cell + 0.5)),
          z = wrap(cell * Math.floor((origin.z + j) / cell + 0.5))
        const dist = first ? length2D(wrap(x - origin.x), wrap(z - origin.z)) : 0
        if (first && (dist < 150 || dist > 300)) continue
        const y = h(x, z)
        // Every layout needs its central square, including a capsule on
        // either axis. Reject it before walking the two curved shoulders.
        if (!(y > 3) || !open(x, z, r * 0.64, r * 0.64)) continue
        for (let axis = 0; axis <= (capsule ? 1 : 0); axis++) {
          const room = capsule ? straight / 2 + 4 : 0
          const u = r + (axis ? 0 : room),
            v = r + (axis ? room : 0)
          if (!free(x, z, u, v)) {
            if (Math.abs(x) + u + cell >= half || Math.abs(z) + v + cell >= half) continue
            if (!first && (!capsule || !small)) continue
            if (capsule && !open(x, z, axis ? r : straight / 2, axis ? straight / 2 : r)) continue
            let vacant = true
            for (let k = -r; k < r; k += 12) {
              const edge = Math.max(0, Math.abs(k + 6) - 6)
              const span = Math.sqrt(r * r - edge * edge) + straight / 2
              if (!(axis ? open(x + k + 6, z, 6, span) : open(x, z + k + 6, span, 6))) {
                vacant = false
                break
              }
            }
            if (!vacant) continue
            if (capsule) {
              if (used.some((p) => Math.abs(p.x - x) < u + p.rx && Math.abs(p.z - z) < v + p.rz)) continue
              const run = straight / 2 + 56,
                line = radius + 24
              if (
                axis
                  ? !open(x - line, z + run, 16, 22) || !open(x + line, z - run, 16, 22)
                  : !open(x + run, z + line, 22, 16) || !open(x - run, z - line, 22, 16)
              )
                continue
            }
          }
          let hi = y,
            lo = y
          for (let a = -2; a <= 2; a++)
            for (let b = -2; b <= 2; b++) {
              if (a * a + b * b > 5) continue
              const t = h(x + a * u * 0.42, z + b * v * 0.42)
              hi = Math.max(hi, t)
              lo = Math.min(lo, t)
            }
          const forward = first ? (wrap(x - pad.x) * fx + wrap(z - pad.z) * fz) / (dist * district) : 0
          if (hi - lo > (first && small ? 30 : small ? 18 : 14)) continue
          let score = hi - lo + (first ? dist / 100 - 9 * forward : 0) + (hash2(x, z, seed) % 100) / 100
          if (score >= best) continue
          if (first) {
            const dx = wrap(x - pad.x) / dist,
              dz = wrap(z - pad.z) / dist
            const ahead =
              forward > 0.55 &&
              laneDrives(height, pad, -dx, -dz, 45) &&
              !sight.some((b) => b.x * dx + b.z * dz > 0 && Math.abs(b.x * dz - b.z * dx) < b.r + 8)
            if (!ahead) {
              let close = false
              for (const road of roads) {
                for (const point of road) {
                  const u = wrap(point.x - x),
                    v = wrap(point.z - z)
                  if (u * u + v * v < 95 * 95) {
                    close = true
                    break
                  }
                }
                if (close) break
              }
              score += close ? 20 : 100
            }
            if (score >= best) continue
            let prev = h(pad.x, pad.z)
            for (let t = 4; t < dist - r; t += 4) {
              const next = h(wrap(pad.x + dx * t), wrap(pad.z + dz * t))
              if (next < 2 || Math.abs(next - prev) > 1.85) score += t < 45 ? 18 : 1.5
              prev = next
            }
            if (score >= best) continue
          }
          best = score
          chosen = { x, z, dx: 1 - axis, dz: axis, radius, straight, bend: tracks.length % 3, floor: Math.max(1.5, (hi + lo) * 0.5 - 6) }
          rx = u
          rz = v
        }
      }
    if (first && !small && best > 11 && track(true, false, true, best)) return true
    if (!chosen) return false
    tracks.push(chosen)
    used.push({ x: chosen.x, z: chosen.z, rx, rz })
    return true
  }
  if (!track(true, false) && !track(true, false, true)) track(false, false)
  if (!track(false, true)) track(false, true, true)
  track(false, false)
  if (tracks.some((t) => t.straight)) track(false, true)
  const crossing = tracks.find((t) => t.straight)
  if (crossing) crossing.crossing = true

  // The gate uses the same fractured plate as a jump, set on end.
  // Survey the tips for visibility and reserve the wider buried feet.
  const gate = (tight: boolean, first = 100) => {
    const eye = height(pad.x, pad.z) + CHASE_STAND.up
    const bend = .75 * 1.772453850905516 / size // Default draw curvature, independent of client preferences.
    const target = tracks[0] ?? home
    if (!target) return
    const vx = wrap(target.x - pad.x), vz = wrap(target.z - pad.z)
    const mag = Math.max(1, length2D(vx, vz))
    let dx = 0, dz = -1, best = -Infinity
    let pick: MireCourse['entrance']
    const spread = 10
    const last = first < 100 ? 98 : tight ? 220 : 164
    for (let i = 0; i < 48; i++) {
      // Advance by one bearing of the arrival survey.
      const prev = dx
      dx = dx * .9914448613738104 + dz * .13052619222005157
      dz = dz * .9914448613738104 - prev * .13052619222005157
      const line = (dx * vx + dz * vz) / mag
      // Skip a bearing if it cannot win even at full tip clearance.
      if (line * 7 + 5 - first * .035 <= best) continue
      if (sight.some(b => b.x * dx + b.z * dz > 0 && Math.abs(b.x * dz - b.z * dx) < b.r + 6)) continue
      let checked = false
      for (let dist = first; dist <= last; dist += tight ? 4 : 8) {
        if (line * 7 + 5 - dist * .035 <= best) break
        const x = wrap(pad.x + dx * dist), z = wrap(pad.z + dz * dist)
        const rx = 6 * Math.abs(dx) + 19 * Math.abs(dz), rz = 6 * Math.abs(dz) + 19 * Math.abs(dx)
        if (!open(x, z, rx, rz, tight)) continue
        if (used.some(q => Math.abs(q.x - x) < q.rx + rx && Math.abs(q.z - z) < q.rz + rz)) continue
        if (!checked) {
          if (!laneDrives(height, pad, -dx, -dz, 45)) break
          checked = true
        }
        let margin = 14, sky = 14
        const reach = dist + CHASE_STAND.behind
        for (const side of [-spread, spread]) {
          const ex = x - dz * side, ez = z + dx * side
          const base = height(ex - dx * 1.2 - dz * side * .3, ez - dz * 1.2 + dx * side * .3)
          const rise = base + (side < 0 ? 12 : 13.5) - eye - reach * reach * bend
          for (let a = -4; a < dist - 14; a += 2) {
            const ahead = a + CHASE_STAND.behind
            const f = ahead / reach
            const y = height(pad.x + dx * a - dz * f * side, pad.z + dz * a + dx * f * side)
            if (y < .3) { margin = -1; break }
            margin = Math.min(margin, rise + (eye - y + ahead * ahead * bend) / f)
          }
          if (margin < .5) break
          // A visible tip can still disappear against a distant ridge.
          // Project the skyline back to the stone, including world bend.
          for (let a = dist + 4; a < 648; a += 6) {
            const ahead = a + CHASE_STAND.behind, f = ahead / reach
            const y = height(pad.x + dx * a - dz * f * side, pad.z + dz * a + dx * f * side)
            sky = Math.min(sky, rise + (eye - y + ahead * ahead * bend) / f)
            if (sky < 0) break
          }
        }
        if (margin < .5) continue
        const score = line * 7 + Math.min(5, margin, sky) - dist * .035 - (sky < 2 ? 16 : 0)
        if (score > best) {
          best = score
          pick = { x, z, dx, dz, dist }
        }
        if (margin >= 5 && sky >= 5) break
      }
    }
    if (!pick) return
    const p = pick
    for (const side of [-spread, spread]) {
      // Lean inward with a slight turn so the driver sees both the
      // broad face and the beds. Local X points from the foot to the tip.
      const inward = side < 0 ? 1 : -1
      slabs.push({
        x: p.x - p.dz * side, z: p.z + p.dx * side,
        dx: .352 * p.dx - inward * .936 * p.dz, dz: .352 * p.dz + inward * .936 * p.dx,
        length: side < 0 ? 2.6 : 3.7, width: 7, rise: side < 0 ? 14 : 15.5,
        standing: true, variant: side < 0 ? 0 : 2, foot: 0,
      })
    }
    return p
  }

  // A row reserves both verges, the run-up and the landing past the last lip.
  for (let i = 0; i < 9000 && slabs.length < 28; i++) {
    const key = hash2(i, 17, seed)
    const x = cell * ((key & 65535) % (n - 1)) - half,
      z = cell * ((key >>> 16) % (n - 1)) - half
    const count = Math.min(28 - slabs.length, i < 600 ? 3 : i < 2200 ? 2 : 1)
    const turn = (key & 65536) !== 0,
      sign = key & 2 ? 1 : -1
    const dx = turn ? 0 : sign,
      dz = turn ? sign : 0
    const reach = ((count - 1) * run) / 2 + 40,
      width = 18
    const rx = turn ? width : reach,
      rz = turn ? reach : width
    if (!free(x, z, rx, rz)) continue
    let good = true
    for (let a = -reach; a <= reach && good; a += 8) {
      const u = x + a * dx,
        v = z + a * dz,
        y = h(u, v)
      if (
        Math.abs(h(u + dx * 8, v + dz * 8) - y) > 1.8 ||
        Math.abs(h(u + dz * 12, v - dx * 12) - h(u - dz * 12, v + dx * 12)) > 3.5
      )
        good = false
    }
    if (!good) continue
    for (let j = 0; j < count; j++) {
      const along = (j - (count - 1) * 0.5) * run,
        variation = hash2(i, j, seed)
      const skew = ((variation % 9) - 4) * 0.035,
        len = length2D(1, skew)
      const length = 16 + ((variation >>> 8) % 9)
      slabs.push({
        x: x + dx * along,
        z: z + dz * along,
        dx: (dx + dz * skew) / len,
        dz: (dz - dx * skew) / len,
        width: 10 + ((variation >>> 16) % 5),
        length,
        rise: length * (0.21 + ((variation >>> 22) % 5) * .01),
        foot: 0,
        variant: (variation >>> 12) % 3,
      })
    }
    used.push({ x, z, rx, rz })
  }
  sharpen(data, open, used)
  const entrance = gate(false, 104) ?? gate(true) ?? gate(true, 54)
  if(entrance) slabs.unshift(...slabs.splice(-2))
  return { tracks, slabs, entrance, surface: new Uint8Array(n * n) }
}

/** Crossfall increases continuously from 8 to 39 degrees. The final
 * six metres roll the outside edge over instead of ending in a wall. */
export function bankHeight(offset: number) {
  if (offset < -6) return 0
  if (offset < 0) return (0.14 * (offset + 6) * (offset + 6)) / 12
  const u = Math.min(bank, offset)
  const top = 0.42 + 0.14 * u + (0.68 * u * u * u) / (3 * bank * bank)
  const t = Math.min(shoulder, offset - u)
  return top + 0.82 * t * (1 - t / (2 * shoulder))
}

// A cut across the bank gives a stopped vehicle a shallow exit on either
// side. The two launch lines run tangent to the turns beyond the straights.
function cut(track: Raceway, x: number, z: number, ground: number, surface: Uint8Array, k: number) {
  const { radius, straight, floor } = track
  const a = x * track.dx + z * track.dz
  const b = z * track.dx - x * track.dz
  const end = Math.abs(a) - straight / 2
  const round = length2D(Math.max(0, end), b) - radius
  const rim = bank + shoulder
  if (round >= rim + fade && (straight === 0 || end >= 76)) return ground
  // Distort the inner line while keeping its surveyed outer envelope.
  // A pinched waist, a long taper and a tighter return use different arcs.
  const u0 = Math.max(-1, Math.min(1, a / (straight / 2 + radius + 16)))
  const v0 = Math.max(-1, Math.min(1, b / (radius + 16)))
  const waist = (1 - u0 * u0) * (1 - u0 * u0)
  const pull = track.bend === 0 ? 9 * waist * v0 + 3 * u0 * v0
    : track.bend === 1 ? 6 * u0 * v0 * v0 + 4 * waist * v0
    : 7 * u0 * u0 * (1 + v0) - 4 * v0
  const shift = (pull + 1.8 * u0) * (1 - smoothstep(17, rim + fade, round))
  const offset = round + shift
  const out = smoothstep(rim, rim + fade, round)
  let h = bankHeight(offset) * (1 + .12 * v0 - .06 * u0)
  const exit = (1 - smoothstep(6, 24, Math.abs(b))) * smoothstep(11, 26, offset)
  const lane = 6 * smoothstep(-10, rim + 4, end - radius)
  h += exit * (lane - h)
  const fromLine = Math.abs((a < 0 ? -b : b) - (radius + 24))
  if (track.crossing) {
    // A shallow ford with a dry detour either side. The last 16 m
    // steepen into a lip facing a long runout on the other shore.
    const r = length2D(a, b)
    h -= 0.8 * (1 - smoothstep(8, 16, r))
    if (a < -2 && a > -36 && Math.abs(b) < 12) {
      const step = Math.min(1, (a + 36) / 16)
      h += 3.6 * step * step * (1 - smoothstep(-20, -2, a)) * (1 - smoothstep(4, 12, Math.abs(b)))
    }
  }
  // Blend towards steep natural backs early, preserving the fast line.
  const a0 = smoothstep(18, rim + 5, offset)
  const delta = floor + h - ground
  const bankY = ground + (delta + a0 * (Math.max(-5.5, Math.min(5.5, delta)) - delta)) * (1 - out)
  // Decode these four discrete weights at the corners of the same triangles
  // the wheels follow. Worn lines run below the moss, through both exits.
  const rut = offset - 12 - 2.5 * u0 * v0
  // Leave stretches of grass intact. A few wider bites break the edge
  // without cutting a notch at every sample around the course.
  const bite = hash2(Math.floor(x / 11), Math.floor(z / 9), 51)
  const outer = rim + 1 - ((bite & 7) === 0 ? 1 + ((bite >>> 5) & 3) : 0)
  const tail = end - radius - rim
  const taper = smoothstep(-3, fade, tail)
  const throat = Math.abs(b)
  if (tail >= 2 && tail < fade && throat < 2) surface[k] = 7
  else if (offset < outer || (tail < fade && throat < 9 * (1 - taper))) {
    // A half worn sample either side keeps the line continuous even
    // where the grid runs diagonally across a turn.
    const across = Math.abs(rut) / (1 + .22 * v0)
    surface[k] = exit > .4 && throat < 8 ? (tail > 0 ? 5 : 2) : offset >= outer - 1 ? 3 :
      across < 2.5 ? 2 : across < 6 ? 5 : offset < -3 ? 6 : 1
  }
  // Mark just the return to untouched ground for slope limiting. Never
  // spread a cut into a reserved cell or smooth out the racing line.
  if (offset > bank && offset < rim + fade) surface[k] |= 8
  if (end < 0 || fromLine >= 16 || straight === 0) return bankY
  const u = Math.min(1, end / 32)
  const lift = bankHeight(24) + 3.5 * u * u
  const jump = floor + lift - 7.1 * smoothstep(32, 76, end)
  const worn = 10 * smoothstep(10, 26, end) * (1 - smoothstep(39, 72, end))
  if (fromLine < worn) surface[k] = fromLine < worn * .52 ? 2 : 1
  const reach = smoothstep(0, 22, end) * (1 - smoothstep(54, 76, end))
  if (reach > 0 && fromLine > 3 && offset > bank) surface[k] |= 8
  return bankY + (jump - bankY) * reach * (1 - smoothstep(1, 16, fromLine)) * smoothstep(18, 24, offset)
}

// The visible plate sits on an earthen backing. Start below the grass
// and let the support recede beneath the lip, well inside the stone.
function shaleBed(s: Shale, x: number, z: number, y: number, surface: Uint8Array, k: number) {
  const along = x * s.dx + z * s.dz
  const side = Math.abs(x * s.dz - z * s.dx)
  const half = s.width / 2
  if (along < -s.length - 6 || along > 12 || side > half + 7) return y
  const u = 1 + Math.min(0, along) / s.length
  const skin = .26 - .62 * smoothstep(.02, .46, u) - 1.32 * smoothstep(.52, 1, u)
  const bed = s.foot + s.rise * u + skin
  const blend = smoothstep(-s.length - 6, -s.length, along)
    * (1 - smoothstep(0, 12, along)) * (1 - smoothstep(half - 3, half + 7, side))
  if (side < half && u > .04 && along < 1) surface[k] = 4
  return y + (bed - y) * blend
}

export function shapeMire(data: TerrainData, course: MireCourse) {
  const { cell, resolution: n, heights, size } = data
  function stamp<T extends Point>(
    p: T,
    reach: number,
    height: (p: T, x: number, z: number, y: number, surface: Uint8Array, k: number) => number,
  ) {
    const extent = Math.floor(reach / cell) + 1
    const col = Math.floor((p.x + size / 2) / cell + 0.5),
      row = Math.floor((p.z + size / 2) / cell + 0.5)
    for (let j = Math.max(1, row - extent); j <= Math.min(n - 2, row + extent); j++) {
      const z = j * cell - size / 2 - p.z
      for (let i = Math.max(1, col - extent); i <= Math.min(n - 2, col + extent); i++) {
        const k = j * n + i
        heights[k] = height(p, i * cell - size / 2 - p.x, z, heights[k], course.surface, k)
      }
    }
  }
  const blend: number[] = []
  for (const p of course.tracks) {
    stamp(p, p.straight / 2 + p.radius + bank + shoulder + fade + 12, (t, x, z, y, surface, k) => {
      const next = cut(t, x, z, y, surface, k)
      if (surface[k] & 8) {
        surface[k] &= 7
        blend.push(k)
      }
      return next
    })
  }
  // On a hillside one side of the cut can stand much higher than
  // the other. Share a steep step between adjacent shoulder samples.
  const step = cell * 0.65
  for (let pass = 0; pass < 3; pass++) {
    for (let j = 0; j < blend.length; j++) {
      const k = blend[pass === 1 ? blend.length - 1 - j : j]
      const lo = Math.min(heights[k-1], heights[k+1], heights[k-n], heights[k+n])
      const hi = Math.max(heights[k-1], heights[k+1], heights[k-n], heights[k+n])
      heights[k] = hi-lo > 2*step ? (lo+hi)*0.5 : Math.max(hi-step, Math.min(lo+step, heights[k]))
    }
  }
  const lane = course.entrance
  if (lane) {
    const {x,z,dx,dz,dist}=lane
    for(let d=-dist+4;d<21;d+=cell*.5){
      const span = 3 + 2*smoothstep(-dist+4,-dist+36,d) - 3*smoothstep(-4,20,d)
      for(let u=-span;u<=span;u+=cell*.5){
        const i = Math.floor((x+d*dx-u*dz+size/2)/cell+.5)
        const j = Math.floor((z+d*dz+u*dx+size/2)/cell+.5)
        const k = ((j+n-1)%(n-1))*n+(i+n-1)%(n-1)
        if ((d < -dist + 16 || data.roadDist[k] > ROAD_FLAT_HALF + cell) && heights[k] > 1)
          course.surface[k] = Math.abs(u) < 3 ? 2 : 5
      }
    }
  }
  const ground = new HeightSampler(data)
  for (const s of course.slabs) {
    const toe = ground.heightAt(s.x - s.length * s.dx, s.z - s.length * s.dz)
    if (s.standing) {
      s.foot = toe - 2
      continue
    }
    const top = ground.heightAt(s.x, s.z)
    s.foot = toe - .26
    s.rise = Math.min(.42 * s.length, Math.max(.19 * s.length, top + s.rise - s.foot))
    stamp(s, s.length + 8, (p,x,z,y,mask,k) =>
      data.roadDist[k] <= ROAD_FLAT_HALF + cell || y < 2 ? y : shaleBed(p,x,z,y,mask,k))
  }
}

export const mireCoursePass: TerrainPass = {
  name: 'mireCourse',
  run(data) {
    const course = planMire(data)
    shapeMire(data, course)
    for (const t of course.tracks)
      if (t.crossing) data.lava.pools.push({ x: t.x, z: t.z, radius: 16, surface: t.floor - 0.26 })
    data.mireCourse = course
  },
}

function sharpen(
  data: TerrainData,
  open: ReturnType<typeof meadow>,
  used: { x: number; z: number; rx: number; rz: number }[],
) {
  const { resolution: n, heights: h, size, cell } = data
  const cut = h.slice()
  for (const p of used) {
    const a = Math.floor((p.x + size / 2 - p.rx) / cell),
      b = Math.floor((p.x + size / 2 + p.rx) / cell)
    for (let j = Math.floor((p.z + size / 2 - p.rz) / cell); j <= (p.z + size / 2 + p.rz) / cell; j++)
      cut.fill(-999, j * n + a, j * n + b + 1)
  }

  // Use the generator's existing wind and low frequency dune distortion.
  // A 32 m setback fades the meadows out before the protected ground.
  const f = data.layout.fields,
    step = cell / f.step,
    side = f.n
  // Adjacent meadows take different bearings. The same broad displacement
  // as the old hills bends the seams between the neighbouring crescent fans.
  const pitch = 196,
    nx = Math.floor(size / pitch) + 5
  const fans = Array.from({ length: nx * nx }, (_, i) => {
    const a = hash2(i, 19, data.seed),
      b = hash2(i, 20, data.seed)
    const x = (a & 255) - 127.5,
      z = ((a >>> 8) & 255) - 127.5,
      r = length2D(x, z)
    return {
      x: x / r,
      z: z / r,
      period: 35 + ((a >>> 16) % 9) * (((b >>> 13) % 5) + 1),
      bend: ((b & 255) - 127) * 0.000034,
      solo: (b & 1792) === 0,
    }
  })
  function field(a: Float32Array, i: number, t: number, u: number) {
    const l = a[i] + (a[i + 1] - a[i]) * t
    return l + (a[i + side] + (a[i + side + 1] - a[i + side]) * t - l) * u
  }
  // Reserve the same 32 metres at either terrain resolution.
  const stride = Math.max(1, Math.floor(4 / cell))
  const border = 8 * stride + 2
  const ax = cell * 0.406
  for (let j = border; j < n - border; j++) {
    const v = j * step,
      row = Math.floor(v),
      vz = v - row
    for (let k = border; k < n - border; k++) {
      const i = j * n + k,
        y = h[i]
      if (y < 3 || y > 32 || cut[i] < 0 || !open.room(i, stride)) continue
      if (Math.abs(h[i - 1] - h[i + 1]) > ax || Math.abs(h[i - n] - h[i + n]) > ax) continue
      const lo = Math.min(
        h[i - 1],
        h[i + 1],
        h[i + n],
        h[i - n],
        h[i - 1 + n],
        h[i + 1 + n],
        h[i - 1 - n],
        h[i + 1 - n],
      )
      const hi = Math.max(
        h[i - 1],
        h[i + 1],
        h[i + n],
        h[i - n],
        h[i - 1 + n],
        h[i + 1 + n],
        h[i - 1 - n],
        h[i + 1 - n],
      )
      if (hi - lo > ax || hi - y > ax || y - lo > ax) continue
      let w = 1
      if (!open.room(i, 8 * stride)) {
        let m = open.room(i, 4 * stride) ? 4 : 0
        if (open.room(i, (m + 2) * stride)) m += 2
        if (open.room(i, (m + 1) * stride)) m++
        w = smoothstep(0, 8, m)
        if (!w) continue
      }
      const u = k * step,
        col = Math.floor(u),
        vx = u - col,
        b = row * side + col
      const x = k * cell + field(f.warpX, b, vx, vz) * 0.85,
        z = j * cell + field(f.warpZ, b, vx, vz) * 0.85
      const p = Math.floor(x / pitch + 0.5),
        q = Math.floor(z / pitch + 0.5)
      const fan = fans[(q + 2) * nx + p + 2]
      const rx = x - p * pitch,
        rz = z - q * pitch
      const u0 = rx * fan.x + rz * fan.z,
        v0 = rz * fan.x - rx * fan.z
      const arc = u0 + fan.bend * v0 * v0
      const line = fan.solo ? 0 : Math.floor(arc / fan.period + 0.5)
      const t = Math.max(0, 1 - Math.abs(arc - line * fan.period) / 17)
      if (t === 0) continue
      w *= 1 - smoothstep(84, 98, Math.max(Math.abs(rx), Math.abs(rz)))
      cut[i] = y + Math.min(5, w * 8.5 * t * t) * smoothstep(3, 6, y) * (1 - smoothstep(26, 32, y))
      // The left and upper neighbours have already been limited in this
      // same row order. Reserved samples retain their original heights.
      cut[i] = Math.max(
        y,
        Math.min(cut[i], Math.max(h[i - 1], cut[i - 1]) + ax, Math.max(h[i - n], cut[i - n]) + ax),
      )
    }
  }
  // Limit the return slope from the other two sides.
  for (let i = h.length - n - 2; i > n; i--)
    if (cut[i] > h[i]) {
      h[i] = Math.max(h[i], Math.min(cut[i], h[i + 1] + ax, h[i + n] + ax))
    }
}
