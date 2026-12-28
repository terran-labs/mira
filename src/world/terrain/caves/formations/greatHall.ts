import { rng } from '../../noise'
import { centreline, chamberCentreS, clearLaneDistance, CLEAR_LANE_HALF, floorAt, toWorld, type CavernPlacement } from '../cavernShape'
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
  if (c.yetiSanctuary || c.magmaPool || c.kind === 'burrow' || pal.icySpeleothems) return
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

  // Look along one side of the vault. Gaps are deliberate: a near pair,
  // a window on the far wall and a last slender shaft beyond it.
  const spacing = Math.min(4.6, a * 0.25)
  let best = -Infinity
  let line: Site[] = []
  for (const sign of [-1, 1]) for (const start of [-0.55, -0.22, 0.12, 0.45, 0.78]) {
    const row: Site[] = []
    for (const along of [-1.25, -0.3, 0.24, 1.56]) {
      const angle = start + along * spacing / (a * 0.69)
      const r = 0.67 + random() * 0.085
      const point = site(hall.s + a * r * Math.sin(angle), hall.t + b * sign * r * Math.cos(angle), 1.55)
      if (point) row.push(point)
    }
    if (row.length < 2) continue
    const score = row.reduce((sum, p) => sum + 2 + p.h / height + p.roof.light, 0)
    if (score > best) { line = row; best = score }
  }
  if (!line.length) return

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

  // Columns meet both surfaces. Shorter deposits use the same fluted
  // profile but end in a round cap, or a thin tube below the joint.
  function grow(p: Site, radius: number, length: number, kind: 'column' | 'floor' | 'drop' | 'straw') {
    const cp = bd.checkpoint()
    const down = kind === 'drop' || kind === 'straw'
    const column = kind === 'column', straw = kind === 'straw'
    const n = (column ? [24, 14, 8] : straw ? [6, 4, 3] : [12, 8, 5])[lod]
    const rows = (column ? [27, 15, 9] : straw ? [4, 3, 3] : [10, 7, 5])[lod]
    const phase = random() * tau, waist = 0.44 + 0.26 * random()
    const root = down ? p.roof : p.floor
    let prev = -1
    for (let j = 0; j <= rows; j++) {
      const rim = j <= 1 || (column && j >= rows - 1)
      const end = column && j >= rows - 1
      const outside = j === 0 || (column && j === rows)
      const t = Math.max(0, Math.min(1, (j - 1) / (rows - (column ? 2 : 1))))
      const at = bd.pos.length / 3
      const wave = Math.sin(t * 16 + phase)
      const scale = rim ? (outside ? 1.94 : 1.56) : column
        ? 0.58 + 0.72 * Math.pow(1 - t, 4) + 0.8 * Math.pow(t, 5)
          + 0.17 * Math.cos((t - waist) * 8 + Math.PI) + wave * 0.085
        : straw ? 0.43 : down ? 0.065 + 0.96 * (1 - t) ** 1.45
          : 0.12 + 0.83 * Math.pow(1 - t, 0.4) + 0.09 * wave
      for (let i = 0; i < n; i++) {
        const angle = tau * i / n + phase
        const rib = Math.sin(angle * 5 + 0.6 * wave) + 0.52 * Math.cos(angle * 3 - t)
        const ridge = 0.12 * rib + 0.085 * Math.sin(angle * 2 + t * 3)
        const ledge = column ? 0.08 * Math.sin(55 * t + rib * 0.6) : 0
        const r = radius * scale * (1 + ridge + ledge)
        const x = p.x + r * Math.cos(angle) + radius * Math.sin(t * Math.PI) * wave * 0.2
        const z = p.z + r * Math.sin(angle) + radius * Math.sin(t * tau) * 0.14
        if (rim) {
          const ceiling = down || end
          const host = sample(x, z, (end ? p.roof : root).y, !ceiling, ceiling ? 3.8 : 1.4)
          if (!host) { bd.rollback(cp); return false }
          const y = host.y + (ceiling ? -1 : 1) * (outside ? -host.embed : 0.035)
          vertex(x, y, z, p, 0, host, outside ? 1 : 0.8)
        } else {
          const y = root.y + (down ? -1 : 1) * length * t
          vertex(x, y + Math.sin(t * Math.PI) * rib * radius * 0.105, z, p, 0.68 + 0.18 * rib)
        }
      }
      if (prev >= 0) join(prev, at, n, down)
      prev = at
    }
    if (!column) {
      const tip = vertex(p.x, root.y + (down ? -1 : 1) * (length + radius * 0.08), p.z, p, 1)
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n
        bd.idx.push(prev + (down ? j : i), tip, prev + (down ? i : j))
      }
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) { bd.rollback(cp); return false }
    return true
  }

  const focus = line[Math.floor(line.length / 2)]
  const last = line[line.length - 1]
  const dx = last.s - line[0].s, dz = last.t - line[0].t
  const axis = Math.atan2(dz, dx)
  const ds = Math.cos(axis), dt = Math.sin(axis)
  const offset = (p: Site, along: number, across: number, radius: number) =>
    site(p.s + along * ds - across * dt, p.t + along * dt + across * ds, radius)
  const group = bd.checkpoint()
  let pillars = 0
  for (const p of line) {
    const r = Math.min(p.h * 0.105, p === focus ? 1.34 : 0.51 + 0.45 * random())
    if (grow(p, r, p.h, 'column') || grow(p, r * 0.64, p.h, 'column')) pillars++
    if (p === focus) {
      const twin = offset(p, 0.72 * r, 0.42 * r, 1.45)
      if (twin && grow(twin, r * 0.6, twin.h, 'column')) pillars++
    }
  }
  if (pillars < 2) { bd.rollback(group); return }

  // A single pleated sheet along the joint, both faces meeting at a
  // scalloped hem. Pin each fold to its own point on the roof.
  function curtain(p: Site) {
    const cp = bd.checkpoint()
    const steps = [62, 38, 19][lod], rows = [8, 6, 4][lod]
    const phase = random() * tau
    const angle = axis + Math.atan2(c.dirZ, c.dirX)
    const ux = Math.cos(angle), uz = Math.sin(angle)
    const run = Math.min(a * 0.47, 8)
    const start = bd.pos.length / 3
    for (let i = 0; i <= steps; i++) {
      const u = i / steps, along = (u - 0.5) * run
      const fold = 41 * u + phase + 0.55 * Math.cos(u * 13)
      const pleat = Math.sin(fold) * 0.21 + Math.sin(fold * 2) * 0.055 + Math.cos(u * 6) * 0.28
      const x = p.x + along * ux - pleat * uz, z = p.z + along * uz + pleat * ux
      const roof = sample(x, z, p.roof.y, false, 5)
      if (!roof) { bd.rollback(cp); return }
      const length = Math.min(roof.y - p.floor.y - 4.4, p.h * (0.18 + 0.31 * u + 0.09 * Math.cos(u * 11)
        + 0.055 * Math.sin(fold - 1.2) + 0.028 * Math.sin(fold * 2)))
      if (length < 0.45) { bd.rollback(cp); return }
      for (let j = 0; j <= rows * 2; j++) {
        const v = 1 - Math.abs(j / rows - 1)
        const side = Math.sign(j - rows)
        const width = (0.33 * (1 - v) ** 8 + 0.064 * (1 - v) + 0.028) * side
        const off = width + v * pleat * 0.38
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

  const inward = Math.sign((hall.t - focus.t) * ds - (hall.s - focus.s) * dt) || 1
  const joint = offset(line[0], -1.2, inward * 1.25, 0.7) ?? line[0]
  const beforeCurtain = bd.idx.length
  curtain(joint)
  const pleats = bd.idx.length > beforeCurtain
  let pairs = 0, straws = 0
  for (const u of [-2.3, -1.3, 0.15, 0.94, 2.7]) {
    const p = offset(joint, u, inward * (1 + random()), 0.96)
    if (!p) continue
    const r = 0.23 + random() * 0.24
    const cp = bd.checkpoint()
    if (!grow(p, r * 0.64, p.h * (0.24 + random() * 0.33), 'drop')
      || !grow(p, r, 0.85 + random() * 1.65, 'floor')) bd.rollback(cp)
    else pairs++
  }
  for (let i = 0; i < [34, 20, 7][lod]; i++) {
    const p = offset(joint, (i % 2 ? 1.8 : -1.6) + random() * 1.4, (random() - 0.5) * 0.83, 0.2)
    if (p && grow(p, 0.052 + random() * 0.052, 0.6 + random() ** 2 * 2.4, 'straw')) straws++
  }
  return { pillars, focus, joint, pleats, pairs, straws, triangles: (bd.idx.length - group.idx) / 3 }
}
