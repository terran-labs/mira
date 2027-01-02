/** #1992 composition study only. The browser supplies a study name on its
 * terrain request. An ordinary request makes the unmodified reference world. */
import type { TerrainData, TerrainPass } from './generate'
import { CAVERN_REACH } from './caves/cavernShape'
import { length2D, perlin, rng, smoothstep as ease, subSeed } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import { fireGrade } from './fireApron'
import { launchHalfWidth, type LaunchCorridor } from './launchCorridor'

type Point = { x: number; z: number }
type Form = 'bench' | 'ring' | 'valley' | 'fan'
export type Mix = 'forest' | 'garden' | 'swell'
export type Site = Point & { form: Form; dx: number; dz: number; a: number; b: number; rise: number }
const orders: Record<Mix, Form[]> = {
  forest: ['bench', 'bench', 'bench', 'bench', 'valley', 'bench', 'bench', 'ring', 'bench', 'fan', 'bench', 'bench'],
  garden: ['valley', 'ring', 'ring', 'valley', 'ring', 'bench', 'ring', 'ring', 'fan'],
  swell: ['fan', 'fan', 'bench', 'fan', 'valley', 'fan', 'ring'],
}
const sq = (v: number) => v * v
const abs = (v: number) => v < 0 ? -v : v
const wrap = (v: number, size: number) => v - size * Math.floor(v / size + .5)
const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v

/** A single wrapped exclusion field. Protect the ground the player already
 * drives, including both approaches and the whole gap under each glass lip. */
export function reserves(d: TerrainData, fitted = false) {
  const { size, cell, resolution: n, layout, lava, heights } = d
  const m = n - 1, half = size / 2
  const free = new Float32Array(heights.length).fill(1)
  function keep(p: Point, r: number, fade = 24) {
    const cx = (p.x + half) / cell, cz = (p.z + half) / cell
    const limit = (r + fade) / cell
    for (let j = Math.floor(cz - limit); j <= cz + limit; j++) {
      const row = (j - m * Math.floor(j / m)) * n
      const span = sq(limit) - sq(j - cz)
      if (span < 0) continue
      const w = Math.sqrt(span)
      for (let i = Math.floor(cx - w); i <= cx + w; i++) {
        const k = row + i - m * Math.floor(i / m)
        if (free[k]) free[k] = Math.min(free[k], ease(r, r + fade, length2D(i - cx, j - cz) * cell))
      }
    }
  }
  for (const p of layout.spawns) keep(p, 46)
  for (const p of d.architectures ?? []) keep(p, p.radius * p.scale + 14)
  for (const p of d.arches ?? []) keep(p, p.halfSpan + 2 * p.pierRadius + 12)
  if (d.monument) keep(d.monument, d.monument.radius + 10)
  for (const p of d.caves ?? []) keep(p, p.clearRadius + CAVERN_REACH + 3 * cell)
  for (const p of d.caverns ?? []) {
    keep({ x: p.centreX, z: p.centreZ }, p.clearRadius + CAVERN_REACH + 3 * cell)
  }
  for (const p of d.vents) keep(p, p.size + 6)
  for (const p of d.bladeClusters ?? []) keep(p, p.radius + 5)
  for (const p of d.fireShelves ?? []) {
    keep({ x: p.x - 14 * p.dirX, z: p.z - 14 * p.dirZ }, length2D(26, p.width / 2 + 11) + cell)
    const c = (p as typeof p & { corridor?: LaunchCorridor }).corridor
    if (!c) continue
    // Overlap at one grid cell intervals so even the steering margin
    // at the two ends retains its original collision triangles.
    const steps = Math.ceil((c.run + c.end) / cell)
    for (let i = 0; i <= steps; i++) {
      const along = -c.run + (c.run + c.end) * i / steps
      keep({ x: c.x + along * c.dirX, z: c.z + along * c.dirZ }, launchHalfWidth(c, along) + 2 * cell)
    }
  }
  if (lava.lake) keep(lava.lake, lava.lake.radius + 20)
  for (const p of lava.pools) keep(p, p.radius + 10)
  for (const r of lava.rivers) {
    if (r.source) keep(r.source, r.source.radius + 10)
    const trim = fitted && r.seaMouth
    if (r.pool && !trim) keep(r.pool, r.pool.radius + 10)
    const end = r.points.length - (trim ? 6 : 0)
    for (let i = 0; i < end; i++) keep(r.points[i], r.width * .5 + 10)
  }
  for (const p of d.spaceBases ?? []) {
    if (p.featured) {
      keep(p.featured, 64)
      for (const s of p.featured.spots) keep(s, 18)
    }
    keep(p, p.plinthRadius + 10)
  }
  // An open hillside in the district can carry loam. Never regrade any
  // part of that district, including the ground between its towers.
  const ground = fitted ? new Float32Array(heights.length).fill(1) : free.slice()
  if (fitted) {
    // Collision reservations are circular. Only the cave glass and
    // active lava need to keep that whole setback in the material.
    function stone(p: Point, r: number, dx = 1, dz = 0, hard = false) {
      const cx = (p.x + half) / cell,
        cz = (p.z + half) / cell
      const reach = (r + 58) / cell,
        salt = subSeed(d.seed, 19961)
      for (let j = Math.floor(cz - reach); j <= cz + reach; j++) {
        const row = (j - m * Math.floor(j / m)) * n,
          z = (j - cz) * cell
        for (let i = Math.floor(cx - reach); i <= cx + reach; i++) {
          const k = row + i - m * Math.floor(i / m)
          if (!ground[k]) continue
          const x = (i - cx) * cell
          const u = x * dx + z * dz,
            v = z * dx - x * dz
          const along = Math.abs(u),
            across = Math.abs(v)
          const core = hard ? length2D(u, v) : Math.max(along * 0.89, across * 1.11, (along + across) * 0.69)
          if (core > r + 47) continue
          if (core < r - (hard ? 0 : 27)) {
            ground[k] = 0
            continue
          }
          const fracture = perlin(u / 29, v / 18, salt) * 13 + perlin(u / 44, v / 9, salt + 1) * 6
          const tongue = hard ? 0 : 18 * ease(17, 4, across) * ease(0, r, u)
          const edge = core - r - tongue - (hard ? Math.max(0, fracture) : fracture)
          ground[k] = Math.min(ground[k], ease(hard ? 0 : -7, hard ? 20 : 13, edge))
        }
      }
    }
    for (const c of d.caves ?? []) stone(c, c.clearRadius + CAVERN_REACH + 3 * cell, 1, 0, true)
    for (const c of d.caverns ?? [])
      stone({ x: c.centreX, z: c.centreZ }, c.clearRadius + CAVERN_REACH + 3 * cell, 1, 0, true)
    for (const p of d.bladeClusters ?? []) stone(p, p.radius * 0.72, p.dirX, p.dirZ)
    for (const p of d.fireShelves ?? []) stone(p, p.width * 0.48, p.dirX, p.dirZ)
    for (const p of d.vents) stone(p, p.size + 3)
    for (const p of d.spaceBases ?? []) {
      if (p.featured) stone(p.featured, 42)
      stone(p, p.plinthRadius)
    }
    // Pads, arches and kickers retain all their physics reservations.
    // Allow weathered soil up to the built edges between the supports.
    for (const p of layout.spawns) stone(p, 26)
  }
  for (const p of d.spaceBases ?? []) {
    const grade = fitted && fireGrade.get(d)
    if (!grade) { keep(p, Math.max(p.gradeRadius ?? 0, p.footprintRadius) + cell); continue }
    keep(p, Math.max(120, grade.plinthRadius + grade.plinthTaper))
    for (const t of grade.terraces) keep(t, t.r + t.taper + 12)
    for (const t of grade.lanes) {
      for(let i = -10; i < t.length + 16; i += 8)
        keep({x:t.x+t.dx*i, z:t.z+t.dz*i}, t.halfWidth + 10 + t.sideTaper)
    }
    for (const c of grade.cuts) for (const [x,,z] of c.pts) keep({x,z}, c.halfWidth + 12)
  }
  // Only the receiver may cut through the last six points of a flow.
  // Snapshot its mask here instead of stamping all other obstacles twice.
  const terminal = fitted ? free.slice() : free
  if (fitted) for (const r of lava.rivers) if (r.seaMouth) {
    if (r.pool) keep(r.pool, r.pool.radius + 10)
    for (let i = Math.max(0, r.points.length - 6); i < r.points.length; i++) keep(r.points[i], r.width * .5 + 10)
  }
  return { free, ground, terminal }
}

// Rift's raceWall(t, true) (#1807), shortened vertically so that the
// smaller turn has a low wall. Its three pieces meet at matching grades.
export function wall(t: number) {
  if (t <= -14) return 0
  if (t < 0) return .0075 * sq(t + 14)
  const a = Math.min(20, t), b = Math.min(16, t - a)
  return 1.47 + a * (.21 + 1.07 * a / 48) + 1.1016666666666666 * b * (1 - b / 32)
}

// The concave deck of launchRampProfile. Distance from the lip in m.
export function runUp(back: number) {
  const u = clamp(1 - back / 24, 0, 1)
  return u * u * (1.3 - .3 * u)
}

// Integrate the changing grade up to the last two and a half metres,
// then round over the crest. Both sides of a dune are launchable.
export function fanHeight(back: number) {
  const u = clamp(24 - back, 0, 24)
  if (u < 4) return .123 * u * u / 8
  if (u < 14) return .246 + (u - 4) * (.123 + .281 * (u - 4) / 20)
  if (u < 19) return 2.881 + (u - 14) * (.404 + .084 * (u - 14) / 10)
  if (u < 21.5) return 5.111 + (u - 19) * (.488 + .022 * (u - 19) / 5)
  return 6.3585 + (u - 21.5) * .51 * (1 - (u - 21.5) / 5)
}

export function makeCountry(data: TerrainData, mix: Mix, district?: Pick<ReturnType<typeof reserves>, 'ground' | 'free'>) {
  const { heights, roadDist, size, cell, resolution: n, layout, seed } = data
  const half = size * .5, m = n - 1
  const { free, ground } = district ?? reserves(data)
  const soil = new Float32Array(heights.length)
  if (!district) data.fireSoil = soil
  const weight = new Float32Array(heights.length), lift = new Float32Array(heights.length)
  const next = rng(subSeed(seed, 1992))
  const pad = data.spaceBases?.[0]?.featured
  const start = pad?.joined ? pad : layout.spawns[0]
  const volcano = layout.volcano
  const sites: Site[] = []
  const candidates: number[] = []
  const stride = Math.max(1, Math.floor(20 / cell))
  let dry = 0, laid = 0
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * n + i, y = heights[k]
    if (y > 0) dry++
    if (!ground[k] && !free[k]) continue
    const open = ease(1.3, 4, y) * (district ? ease(116, 82, y) : ease(95, 53, y))
    ground[k] *= open * ease(5, 9, roadDist[k])
    free[k] *= open * ease(ROAD_FLAT_HALF + 1, 21, roadDist[k])
    if (i % stride === 0 && j % stride === 0 && ground[k] > .65) candidates.push(k)
  }
  const index = (i: number) => i - m * Math.floor(i / m)
  function sample(i: number, j: number) { return heights[index(j) * n + index(i)] }
  // Begin near arrival. Group the remaining centres around a few parent
  // sites. Favour clear, low-gradient country and open ends for the rifts.
  function choose(form: Form, startHere: boolean) {
    let best = -Infinity, pick = -1
    const limit = startHere ? candidates.length : 96
    const root = sites.length > 3 ? sites[Math.floor(next() * 4)] : undefined
    for (let q = 0; q < limit; q++) {
      const k = candidates[startHere ? q : Math.floor(next() * candidates.length)]
      if (soil[k] > .5 || (!startHere && free[k] < .3)) continue
      const i = k % n, j = Math.floor(k / n), x = i * cell - half, z = j * cell - half
      const r = length2D(wrap(x - start.x, size), wrap(z - start.z, size))
      if (startHere && (r > 207 || r < 94)) continue
      const radius = length2D(x, wrap(z - volcano.z, size))
      let score = free[k] * 36 + heights[k] * .11
      if (startHere) {
        const dx = wrap(x - start.x, size), dz = wrap(z - start.z, size)
        score += 100 * (dx * (start.x - (data.spaceBases?.[0]?.x ?? 0)) + dz * (start.z - (data.spaceBases?.[0]?.z ?? volcano.z))) / (45 * r)
      } else if (root) {
        const dist = length2D(wrap(x - root.x, size), wrap(z - root.z, size))
        score -= dist * .23
      }
      if (form === 'fan') score -= abs(radius - volcano.radius * 1.48) * .17
      const pitch = form === 'valley' ? 2 : 3
      let contacts = 0
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const t = index(j + b * pitch * stride) * n + index(i + a * pitch * stride)
        score += (startHere ? ground[t] : free[t]) * 8 - Math.min(13, abs(heights[t] - heights[k])) * .8
        contacts += soil[t]
      }
      // Join neighbouring forms along one shoulder. Avoid punching
      // a second crater through a finished garden or filling its floor.
      if (root) score += Math.min(1, contacts) * 53 - abs(contacts - 1.35) * 17
      if (score > best) { best = score; pick = k }
    }
    return pick
  }
  function formAt(k: number, form: Form): Site {
    const x = k % n * cell - half, z = Math.floor(k / n) * cell - half
    let dx = next() * 2 - 1, dz = next() * 2 - 1
    if (form === 'fan') { dx = x; dz = wrap(z - volcano.z, size) }
    if (form === 'ring') {
      const i = k % n, j = Math.floor(k / n)
      dx = sample(i - 10, j) - sample(i + 10, j)
      dz = sample(i, j - 10) - sample(i, j + 10)
    }
    const length = length2D(dx, dz)
    dx = length ? dx / length : 1
    dz = length ? dz / length : 0
    const a = form === 'valley' ? 155 + 90 * next() : form === 'fan' ? 118 + 55 * next()
      : form === 'ring' ? 46 + 22 * next() : 54 + 29 * next()
    const b = form === 'valley' ? 22 + 12 * next() : form === 'fan' ? 74 + 38 * next()
      : form === 'ring' ? a * (.91 + .15 * next()) : a * (.63 + .3 * next())
    const rise = form === 'bench' ? (next() < .22 ? -4 : 4 + 3 * next()) : form === 'valley' ? -4.8 : 7
    return { form, x, z, dx, dz, a, b, rise }
  }
  function lay(s: Site) {
    const { x, z, dx, dz, a, b, rise, form } = s
    const cx = (x + half) / cell, cz = (z + half) / cell
    const ex = Math.floor((abs(dx) * a + abs(dz) * b + 53) / cell) + 1
    const ez = Math.floor((abs(dz) * a + abs(dx) * b + 53) / cell) + 1
    const salt = subSeed(seed, 19920 + sites.length)
    for (let j = -ez; j <= ez; j++) for (let i = -ex; i <= ex; i++) {
      const k = index(cz + j) * n + index(cx + i)
      if (!ground[k] || (district && !free[k] && soil[k] >= .5)) continue
      const along = (i * dx + j * dz) * cell, across = (j * dx - i * dz) * cell
      if (abs(along) > a + 34 || abs(across) > b + 49) continue
      if (form === 'bench' && length2D(along/a,(across+.11*along)/b) > 1+49/b)continue
      if (form === 'ring' && length2D(along,across*a/b)>a+37)continue
      const rough = perlin(along / 61, across / 52, salt)
      const fine = perlin(along / 23, across / 27, salt + 1)
      const warp = 8 * rough + 2 * fine
      let edge: number, h: number, blend: number
      if (form === 'bench') {
        const r = length2D(along / a, (across + .11 * along) / b)
        edge = (1 - r) * b + warp + 4 * rough
        if (edge < -32) continue
        // Old forest stands above or below the flood. The last toe of
        // glass piles against the eroded bank and rounds off over it.
        const levee = 2.4 * runUp(-edge - 6) * ease(5, -6, edge)
        h = rise * ease(-12, 11, edge) + levee + .8 * rough
        blend = ease(-31, -8, edge)
      } else if (form === 'ring') {
        const r = length2D(along, across * a / b) + warp * .32
        edge = a - r
        if (edge < -31) continue
        const notch = ease(.45 * a, .06 * a, abs(across + 4 * rough)) * ease(.1 * a, .45 * a, along)
        const bank = wall(36 - edge * 88 / a) / wall(36)
        h = (-2.1 + bank * 9.4 * (1 - .94 * notch)) * ease(-30, 0, edge) + .4 * rough
        blend = ease(-30, -5, edge)
        edge += 9 + 7 * notch
      } else if (form === 'valley') {
        const side = b - abs(across + warp + 10 * (sq(along / a) - .5))
        const tip = a - abs(along)
        edge = Math.min(tip, side)
        if (tip < -22 || side < -46) continue
        const step = ease(-28, -14, side) + ease(-12, 2, side)
        h = (2.2 + (rise - 2.2) * .5 * step + .5 * rough) * ease(-22, 40, tip)
        blend = ease(-46, -30, side) * ease(-22, 0, tip)
      } else {
        const front = along / a
        const cross = across / (1 + front * .32)
        edge = (1 - length2D(front, cross / b)) * b + warp
        if (edge < -23) continue
        const phase = along + 5 * rough + .0016 * sq(across)
        const back = abs(phase - 48 * Math.floor(phase / 48 + .5))
        const channel = abs(perlin(cross / 32, along / 152, salt + 4))
        const gully = ease(0, .32, channel)
        h = (fanHeight(back) - 1.4) * (.6 + .4 * gully) + gully - .7 + .32 * fine
        blend = ease(-22, 12, edge)
      }
      const cover = ground[k] * ease(-2, 2, edge)
      if (cover >= .5 && soil[k] < .5) laid++
      if (cover > soil[k]) soil[k] = cover
      lift[k] += h * blend
      weight[k] += blend
    }
  }

  const order = orders[mix]
  const goal = (district ? .113 : .289) * dry
  for (let i = 0; candidates.length && i < 160 && laid < goal; i++) {
    const form = i === 0 ? 'bench' : order[(i - 1) % order.length]
    const k = choose(form, i === 0)
    if (k === -1) continue
    const s = formAt(k, form)
    sites.push(s)
    lay(s)
  }
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * n + i
    if (!weight[k] || !free[k]) continue
    const step = lift[k] / Math.max(1, weight[k])
    heights[k] += free[k] * Math.max(2 - heights[k], step)
  }
  for (let j = 0; j < n; j++) {
    soil[j * n + m] = soil[j * n]
    soil[m * n + j] = soil[j]
    heights[j * n + m] = heights[j * n]
    heights[m * n + j] = heights[j]
  }
  return sites
}

export const fireCountryStudy: TerrainPass = {
  name: 'fireCountryStudy',
  run(data) {
    const { study1992 } = data.settings as { study1992?: Mix }
    if (study1992 && Object.hasOwn(orders, study1992) && data.settings.look === 0) makeCountry(data, study1992)
  },
}
