import { rng } from '../../noise'
import { centreline, chamberCentreS, clearLaneDistance, CLEAR_LANE_HALF, floorAt, toLocal, toWorld, type CavernPlacement } from '../cavernShape'
import type { CavernRockMesh } from '../cavernVolume'
import { rockSampler, type RockHit } from './surface'
import { verticesReachClearLane, WONDER_MODE_STONE, type BiomeWonderPalette, type WonderBuilder, type WonderLod } from './types'

/** The largest vault by volume, including the ones off the main drive. */
function vault(c: CavernPlacement) {
  const s = chamberCentreS(c)
  let hall = { s, t: centreline(c, s), radiusLong: c.chamberLong, radiusWide: c.chamberWide, height: c.chamberHeight }
  for (const ch of c.chambers ?? []) {
    if (ch.radiusLong * ch.radiusWide * ch.height > hall.radiusLong * hall.radiusWide * hall.height) hall = ch
  }
  return hall
}

/** Composition study. The free columns still need solid shells before release. */
export function buildGreatHall(bd: WonderBuilder, c: CavernPlacement, pal: BiomeWonderPalette, lod: WonderLod, rock: CavernRockMesh) {
  if (c.yetiSanctuary || c.magmaPool || c.kind === 'burrow') return
  const hall = vault(c)
  const { radiusLong: a, radiusWide: b, height } = hall
  if (a < 12 || b < 10 || height < 10) return
  const sample = rockSampler(rock)
  const random = rng(c.seed ^ 0x34b387a1)
  const tau = 2 * Math.PI
  const pool = c.mineralPool
  function site(s: number, t: number, radius: number) {
    if (clearLaneDistance(c, s, t) < CLEAR_LANE_HALF + radius + 0.6) return
    if (c.skylights?.some(k => Math.hypot(s - k.s, t - k.t) < k.radius + radius + 0.8)) return
    const p = toWorld(c, s, t, { x: 0, z: 0 })
    if (pool && Math.hypot(p.x - pool.x, p.z - pool.z) < pool.radius + radius + 0.45) return
    const x = p.x - c.centreX, z = p.z - c.centreZ
    const floor = sample(x, z, floorAt(c, s), true, 1.15)
    if (!floor) return
    const y = floor.y + height * Math.sqrt(Math.max(0, 1 - ((s - hall.s) / a) ** 2 - ((t - hall.t) / b) ** 2))
    const roof = sample(x, z, y, false, 0.34 * height)
    if (!roof || roof.y - floor.y < 6) return
    return { x, z, s, t, floor, roof, h: roof.y - floor.y }
  }
  type Site = NonNullable<ReturnType<typeof site>>

  // The spring can be in a side gallery. Aim for the shoulder at its
  // entrance, leaving the approach, the pool and the bend clear.
  const spring = pool && toLocal(c, pool.x, pool.z, { s: 0, t: 0 })
  const sites: { p: Site; score: number; sign: number }[] = []
  for (const sign of [-1, 1]) {
    for (const u of [-0.28, -0.15, 0.04, 0.27, 0.47, 0.62, 0.73]) {
      for (const d of [0.62, 0.71, 0.79]) {
        if (d <= Math.abs(u)) continue
        const p = site(hall.s + a * u, hall.t + sign * b * Math.sqrt(d * d - u * u), 3.05)
        if (!p || p.h < 8) continue
        const span = clearLaneDistance(c, p.s, p.t) - CLEAR_LANE_HALF
        const distance = spring ? Math.hypot(p.s - spring.s, p.t - spring.t) : 0
        const score = p.h - 0.6 * distance + Math.min(6, span) - 5 * Math.abs(u + 0.23)
        sites.push({ p, sign, score })
      }
    }
  }
  sites.sort((l, r) => r.score - l.score)
  if (!sites.length) return

  function vertex(x: number, y: number, z: number, p: Site, wet: number, host?: RockHit, weight = 1) {
    const f = p.floor, r = p.roof
    const t = Math.min(1, Math.max(0, (y - f.y) / p.h))
    const light = host?.light ?? (f.light + (r.light - f.light) * t)
    if (host) bd.roots.push(bd.pos.length, host.nx, host.ny, host.nz, weight)
    bd.rockData.push(host ? host.skin : -wet, light, 0, 0)
    bd.fill.push(host?.fill ?? (f.fill + (r.fill - f.fill) * t))
    bd.mouth.push(host?.mouth ?? (f.mouth + (r.mouth - f.mouth) * t))
    return bd.vertex(x, y, z, pal.stone, WONDER_MODE_STONE, 0, wet, 0)
  }

  // The circumference runs from +x towards +z. Reverse the triangles
  // for a drip growing downwards.
  function join(prev: number, at: number, n: number, down: boolean) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const l = down ? j : i, r = down ? i : j
      bd.idx.push(prev + l, at + l, prev + r, prev + r, at + l, at + r)
    }
  }

  // Low terraces around the first shaft. Each ledge has a lip and a
  // riser, then dies away into the continuous fluting above it.
  const apron = [
    [0, 1.57], [0.05, 1.51], [0.13, 1.46], [0.16, 1.34],
    [0.22, 1.30], [0.36, 1.29], [0.42, 1.25], [0.47, 1.16],
    [0.55, 1.13], [0.71, 1.11], [0.76, 1.08], [0.84, 1.01],
  ]
  function grow(p: Site, radius: number, length: number, kind: 'mass' | 'shaft' | 'floor' | 'drop' | 'straw') {
    const cp = bd.checkpoint()
    const mass = kind === 'mass', column = mass || kind === 'shaft'
    const down = kind === 'drop' || kind === 'straw'
    const n = (mass ? [54, 30, 14] : column ? [19, 12, 7] : kind === 'straw' ? [5, 4, 3] : [13, 8, 5])[lod]
    const rows = (mass ? [39, 25, 17] : column ? [19, 12, 8] : kind === 'straw' ? [3, 3, 2] : [11, 8, 5])[lod]
    const phase = random() * tau, lean = random() - 0.5
    const root = down ? p.roof : p.floor
    const steps = mass ? apron.length : 0
    const caps = !down && !column ? Math.min(radius * 0.85, length * 0.42) : 0
    const last = column ? rows - 1 : rows
    const fail = () => { bd.rollback(cp); return false }
    let prev = -1
    for (let j = 0; j <= rows; j++) {
      const top = column && j >= last, foot = j <= 1
      const outside = !j || (column && j === rows)
      const ledge = j < steps
      const t = Math.max(0, Math.min(1, (j - 1) / (last - 1)))
      const cap = caps && j >= rows - 3 ? (j - rows + 3) * Math.PI / 8 : 0
      const h = ledge ? apron[j][0] : mass ? 0.84 + (length - 0.84) * (j - steps + 1) / (last - steps + 1)
        : caps ? Math.min(1, (j - 1) / (rows - 4)) * (length - caps) + caps * Math.sin(cap)
          : t * length
      const u = Math.max(0, Math.min(1, h / length))
      const at = bd.pos.length / 3
      for (let i = 0; i < n; i++) {
        const angle = tau * i / n + phase
        const rib = angle + 0.045 * Math.sin(u * 6 + phase)
        const ridges = 0.065 * Math.sin(rib * (mass ? 11 : 5)) + 0.035 * Math.cos(rib * 7 + u)
        // Three joined lobes thicken at different heights. Keep the
        // channels between them all the way from the floor to the vault.
        const lobes = 0.17 * Math.cos(3 * rib + phase) - 0.044 * Math.cos(6 * rib + 2 * phase)
          + 0.09 * Math.sin(2 * angle + 4 * u) + 0.08 * Math.sin(4 * angle - 3 * u)
        const flare = top || foot ? (outside ? 1.45 : 1.26) : 1
        const size = mass ? (ledge ? apron[j][1] : 0.88 + 0.15 * (1 - u) ** 4 + 0.23 * u ** 7 + (outside ? 0.09 : 0))
          : column ? flare * (0.75 + 0.31 * Math.sin(3 * u + phase) + 0.22 * (1 - u) ** 5 + 0.28 * u ** 4)
            : down ? flare * (kind === 'straw' ? 0.65 : 0.05 + 0.95 * (1 - u) ** 1.32)
              : flare * Math.cos(cap) * (0.84 + 0.25 * (1 - u) ** 4)
        const r = radius * size * (1 + ridges + lobes * (mass ? 1 : 0.43))
        const sway = Math.sin(u * Math.PI)
        const x = p.x + r * Math.cos(angle) + radius * sway * lean
        const z = p.z + r * Math.sin(angle) + radius * sway * 0.18 * Math.sin(5 * u + phase)
        if (foot || top) {
          const ceiling = down || top
          const host = sample(x, z, (top ? p.roof : root).y, !ceiling, ceiling ? 5.5 : 1.4)
          if (!host) return fail()
          vertex(x, host.y + (ceiling ? -1 : 1) * (outside ? -host.embed : 0.035), z, p, 0, host, outside ? 1 : 0.8)
        } else {
          const y = root.y + (down ? -h : h)
          const ripple = ledge ? Math.min(1, h * 3) * 0.09 * Math.sin(3 * angle + phase) : sway * lobes * radius * 0.22
          vertex(x, y + ripple, z, p, caps ? 0.38 + 0.62 * u : 0.55 + 1.5 * ridges)
        }
      }
      if (prev >= 0) join(prev, at, n, down)
      prev = at
    }
    if (!column) {
      const tip = vertex(p.x, root.y + (down ? -length - radius * 0.04 : length), p.z, p, 1)
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n
        bd.idx.push(prev + (down ? j : i), tip, prev + (down ? i : j))
      }
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) return fail()
    return true
  }

  const group = bd.checkpoint()
  let anchor: typeof sites[number] | undefined
  let width = 0
  for (const s of sites) {
    const r = Math.min(2.86, s.p.h * 0.236, (clearLaneDistance(c, s.p.s, s.p.t) - CLEAR_LANE_HALF - 0.55) * 0.52)
    if (r < 1.95 || !grow(s.p, r, s.p.h, 'mass')) continue
    anchor = s
    width = r
    break
  }
  if (!anchor) return
  const { p: focus, sign } = anchor
  const away = focus.s > hall.s + a * 0.33 ? -1 : 1
  const distance = (p: Site, q: Site) => Math.hypot(p.s - q.s, p.t - q.t)
  const grown = [focus]
  let pillars = 1, pairs = 0
  function pair(p: Site, r: number, foot: number, gap: number) {
    const cp = bd.checkpoint()
    if (grow(p, r, p.h - foot - gap, 'drop') && grow(p, r, foot, 'floor')) return true
    bd.rollback(cp)
    return false
  }

  // Place the smaller spires at staggered depths along the same wall.
  // Leave the open floor in the middle for a turning vehicle.
  const fringe = sites.filter(s => s.sign === sign && (s.p.s - focus.s) * away > 1)
  for (const [reach, depth, r, gap] of [[1.12, 0.57, 1.04, 0], [0.34, 0.48, 0.84, 2.1], [0.83, 0.21, 0.62, 0], [0.55, 0.76, 0.58, 1.45]]) {
    const ds = focus.s + away * a * reach, dt = hall.t + sign * b * depth
    const cost = (p: Site) => Math.hypot(p.s - ds, p.t - dt)
    fringe.sort((l, r) => cost(l.p) - cost(r.p))
    for (const { p } of fringe) {
      if (distance(p, focus) < width * 1.8 + r || grown.some(q => distance(p, q) < 3.3)) continue
      if (gap ? !pair(p, r, p.h * (0.24 + random() * 0.22), gap) : !grow(p, r, p.h, 'shaft')) continue
      grown.push(p)
      if (gap) pairs++
      else pillars++
      break
    }
  }

  const axis = Math.atan2(sign * (hall.s - focus.s) * b / a, Math.abs(focus.t - hall.t) * a / b)
  const ds = Math.cos(axis), dt = Math.sin(axis)
  const offset = (p: Site, along: number, across: number, radius: number) =>
    site(p.s + along * ds - across * dt, p.t + along * dt + across * ds, radius)
  const inward = -sign
  const joint = offset(focus, away * (width + 3.6), inward * 1.4, 0.55)
    ?? offset(focus, away * (width + 2.8), -inward, 0.5)
    ?? grown[1] ?? focus
  // A single pleated sheet along the joint, both faces meeting at a
  // scalloped hem. Pin each fold to its own point on the roof.
  function curtain(p: Site) {
    const cp = bd.checkpoint()
    const steps = [82, 44, 19][lod], rows = [9, 6, 4][lod]
    const phase = random() * tau
    const angle = axis + Math.atan2(c.dirZ, c.dirX)
    const ux = Math.cos(angle), uz = Math.sin(angle)
    const run = Math.min(a * 0.48, 11)
    const start = bd.pos.length / 3
    for (let i = 0; i <= steps; i++) {
      const u = i / steps, along = (u - 0.5) * run
      const fold = tau * 5.5 * u + phase + 0.64 * Math.cos(u * 12)
      const pleat = Math.sin(fold) * 0.38 + Math.sin(fold * 2) * 0.07 + Math.cos(u * 6) * 0.41
      const x = p.x + along * ux - pleat * uz, z = p.z + along * uz + pleat * ux
      const roof = sample(x, z, p.roof.y, false, 5)
      if (!roof) { bd.rollback(cp); return }
      // Run one slow, round hem through the folds. Small bumps on
      // the roof should not repeat at the free edge of the curtain.
      const drop = 0.31 + 0.26 * Math.sin(Math.PI * u) + 0.09 * Math.sin(9 * u + phase) + 0.025 * Math.cos(fold)
      const hem = p.roof.y - p.h * drop
      const length = roof.y - Math.max(p.floor.y + 4.45, Math.min(hem, roof.y - 0.6))
      if (length < 0.45) { bd.rollback(cp); return }
      for (let j = 0; j <= rows * 2; j++) {
        const v = Math.sin((1 - Math.abs(j / rows - 1)) * Math.PI / 2)
        const side = Math.sign(j - rows)
        const width = (0.33 * (1 - v) ** 8 + 0.064 * (1 - v) + 0.028) * side
        const off = width + v * pleat * 0.54 + 0.16 * Math.sin(v * Math.PI + u * 8)
        const px = x - off * uz, pz = z + off * ux
        if (!v) {
          const rim = sample(px, pz, roof.y, false, 1.7)
          if (!rim) { bd.rollback(cp); return }
          vertex(px, rim.y + rim.embed, pz, p, 0, rim)
        } else vertex(px, roof.y - v * length, pz, p, 0.38 + 0.6 * v)
        if (i && j) {
          const k = bd.pos.length / 3 - 1, l = k - rows * 2 - 1
          bd.idx.push(l - 1, k - 1, k, l - 1, k, l)
        }
      }
    }
    // Close the two narrow ends of the sheet.
    for (const end of [0, 1]) {
      const base = start + end * (2 * rows + 1) * steps
      for (let j = 1; j < 2 * rows; j++) bd.idx.push(base, base + j + end, base + j + 1 - end)
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) bd.rollback(cp)
  }

  const beforeCurtain = bd.idx.length
  curtain(joint)
  const pleats = bd.idx.length > beforeCurtain
  const gaps = pairs
  for (const u of [-3.25, -1.4, 0.18, 1.66, 3.15]) {
    const p = offset(joint, u, inward * (0.75 + random()), 0.78)
    if (!p || grown.some(q => distance(p, q) < (q === focus ? 1.7 * width : 1.7))) continue
    const foot = 0.82 + random() * 1.58
    if (pair(p, 0.3 + random() * 0.27, foot, p.h * 0.55 - foot)) pairs++
  }
  let straws = 0
  for (let i = 0; i < [27, 13, 6][lod]; i++) {
    const p = offset(joint, (i % 2 ? 2.3 : -2.5) + random() * 1.2, inward * (0.72 + random() * 0.48), 0.2)
    if (p && grow(p, 0.038 + random() * 0.044, 0.6 + random() ** 2 * 2.4, 'straw')) straws++
  }
  return { pillars, focus, joint, pleats, pairs, gaps, straws, width, grown, triangles: (bd.idx.length - group.idx) / 3 }
}
