import { rng } from '../../noise'
import type { HeightSampler } from '../../sampler'
import { centreline, chamberCentreS, clearLaneDistance, CLEAR_LANE_HALF, floorAt, toLocal, toWorld, type CavernPlacement } from '../cavernShape'
import type { CavernRockMesh } from '../cavernVolume'
import { rockSampler, type RockHit } from './surface'
import { HallSurface } from './hallSurface'
import { buildHallFloor } from './hallFloor'
import { fitHangingStone, verticesReachClearLane, WONDER_MODE_STONE, type BiomeWonderPalette, type WonderBuilder, type WonderLod } from './types'

/** The largest vault by volume, including the ones off the main drive. */
export function hallVault(c: CavernPlacement) {
  const s = chamberCentreS(c)
  let hall = { s, t: centreline(c, s), radiusLong: c.chamberLong, radiusWide: c.chamberWide, height: c.chamberHeight }
  for (const ch of c.chambers ?? []) {
    if (ch.radiusLong * ch.radiusWide * ch.height > hall.radiusLong * hall.radiusWide * hall.height) hall = ch
  }
  return hall
}

/** Skip the rock search entirely in small chambers. */
export function hasHallSpace(c: CavernPlacement): boolean {
  if (c.yetiSanctuary || c.magmaPool || c.kind === 'burrow') return false
  const { radiusLong, radiusWide, height } = hallVault(c)
  return radiusLong >= 12 && radiusWide >= 10 && height >= 10
}

/** The floor and columns have a separate collision surface from the prebuilt cave. */
export function buildGreatHall(bd: WonderBuilder, c: CavernPlacement, pal: BiomeWonderPalette, lod: WonderLod, rock: CavernRockMesh, ground: HeightSampler) {
  if (!hasHallSpace(c)) return
  const hall = hallVault(c)
  const { radiusLong: a, radiusWide: b, height } = hall
  const sample = rockSampler(rock)
  const surface = new HallSurface()
  const random = rng(c.seed ^ 0x34b387a1)
  const tau = 2 * Math.PI
  const medium = lod === 1
  const pool = c.mineralPool
  function site(s: number, t: number, radius: number) {
    if (clearLaneDistance(c, s, t) < CLEAR_LANE_HALF + radius + 0.6) return
    if (c.skylights?.some(k => Math.hypot(s - k.s, t - k.t) < k.radius + radius + 0.8)) return
    const p = toWorld(c, s, t, { x: 0, z: 0 })
    if (pool && Math.hypot(p.x - pool.x, p.z - pool.z) < pool.radius + radius + 0.45) return
    const x = p.x - c.centreX, z = p.z - c.centreZ
    const floor = sample(x, z, floorAt(c, s, t), true, 1.15)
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
  // Distance up the mound and radius of its successive spill lips.
  // The last ring turns inwards around the small basin under the drip.
  const mound = [
    [0, 2.06], [0.06, 1.65], [0.14, 1.51], [0.22, 1.18],
    [0.34, 1.13], [0.4, 0.95], [0.61, 0.86], [0.69, 0.64],
    [0.83, 0.61], [0.94, 0.53], [1, 0.4], [0.965, 0.22],
  ]
  let apronRim: number[] = []
  function grow(p: Site, radius: number, length: number, kind: 'mass' | 'shaft' | 'floor' | 'drop' | 'straw') {
    const cp = bd.checkpoint()
    const mass = kind === 'mass', column = mass || kind === 'shaft'
    const down = kind === 'drop' || kind === 'straw'
    const floor = kind === 'floor'
    const n = (mass ? [54, 30, 14] : column ? [19, 12, 7] : kind === 'straw' ? [5, 4, 3] : floor ? [16, 10, 6] : [13, 8, 5])[lod]
    const rows = (mass ? [39, 25, 17] : column ? [19, 12, 8] : kind === 'straw' ? [3, 3, 2] : floor ? [12, 10, 7] : [11, 10, 5])[lod]
    const phase = random() * tau, lean = random() - 0.5
    const root = down ? p.roof : p.floor
    const steps = mass ? apron.length : 0
    const waist = 0.49 + 0.19 * Math.sin(phase * 3)
    const rimScale = new Float32Array(n)
    const last = column ? rows - 1 : rows
    const fail = () => { bd.rollback(cp); return false }
    let prev = -1
    for (let j = 0; j <= rows; j++) {
      const top = column && j >= last, foot = j <= 1
      const outside = !j || (column && j === rows)
      const ledge = j < steps
      const t = Math.max(0, Math.min(1, (j - 1) / (last - 1)))
      const tier = mound[Math.round(t * (mound.length - 1))]
      // Spend the two extra rings where the pendant turns away from the vault.
      const h = ledge ? apron[j][0] : mass ? 0.84 + (length - 0.84) * (j - steps + 1) / (last - steps + 1)
        : floor ? tier[0] * length
          : medium && down ? t ** 1.42 * length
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
        const neck = (u - waist) / (u < waist ? waist : 1 - waist)
        const groove = 0.12 * Math.cos(5 * rib + phase) + 0.07 * Math.sin(3 * rib + 0.6 * u)
        const onRoof = top || (down && foot)
        const size = mass ? (ledge ? apron[j][1] : 0.88 + 0.15 * (1 - u) ** 4 + 0.23 * u ** 7 + (outside ? 0.09 : 0))
          : onRoof ? 3.25 * (outside ? 1 : 0.68)
            : column ? 0.52 + 0.65 * neck ** 2 + 0.56 * neck ** 6
              : down ? (kind === 'straw' ? 0.65 : 0.05 + 0.95 * (1 - u) ** 1.32 + (1 - u) ** 10)
                : tier[1] * (1 + 0.12 * Math.sin(phase + u * 4))
        const r = radius * size * (1 + ridges + (mass ? lobes : groove + 0.4 * lobes))
        const sway = Math.sin(u * Math.PI)
        const x = p.x + r * Math.cos(angle) + radius * sway * lean
        const z = p.z + r * Math.sin(angle) + radius * sway * 0.18 * Math.sin(5 * u + phase)
        if (onRoof && !mass) {
          // As on the fork, set two concentric rims into the roof.
          // Shorten a rib where its outer edge runs off the ledge.
          // The shaft visits the inner rim first, the pendant the outer.
          // Choose a single span where both points meet the same rock.
          const dx = (x - p.x) / (outside ? 1 : 0.68), dz = (z - p.z) / (outside ? 1 : 0.68)
          const hit = (s: number) => sample(p.x + dx * s, p.z + dz * s, p.roof.y, false, 4 * radius)
          if (!rimScale[i]) {
            let span = 1
            for (let k = 0; k < 3 && (!hit(span) || !hit(span * 0.68)); k++) span *= 0.75
            rimScale[i] = span
          }
          const scale = rimScale[i] * (outside ? 1 : 0.68)
          const host = hit(scale)
          if (!host) return fail()
          vertex(p.x + dx * scale, host.y + (outside ? host.embed : -0.042), p.z + dz * scale, p, 0, host, outside ? 1 : 0.88)
        } else if (foot || top) {
          const host = sample(x, z, top ? p.roof.y : p.floor.y, !top, top ? 5.5 : 1.4)
          if (!host) return fail()
          vertex(x, host.y + (top ? -1 : 1) * (outside ? -host.embed : 0.035), z, p, 0, host, outside ? 1 : 0.8)
        } else {
          const y = root.y + (down ? -h : h)
          const ripple = ledge ? Math.min(1, h * 3) * 0.09 * Math.sin(3 * angle + phase) : sway * lobes * radius * 0.22
          const lip = floor ? Math.min(length * 0.07, radius * 0.21) * u * (Math.sin(2 * angle + phase) + 0.45 * Math.cos(3 * angle)) : 0
          if (medium && down) {
            // Both roof rims keep the host skin. Below them the deposit
            // covers the beds faster than its normal turns away from the roof.
            // The rock material already takes bedding out with the wet share.
            const vault = Math.max(0, 1 - u / 0.28) ** 2
            let lift = 0
            if (vault) {
              const host = sample(x, z, p.roof.y, false, 4 * radius) ?? p.roof
              bd.roots.push(bd.pos.length, host.nx, host.ny, host.nz, 0.8 * vault)
              lift = (host.y - p.roof.y) * Math.max(0, 1 - u / 0.24) ** 2
            }
            vertex(x, y + ripple + lift, z, p, 1 - vault ** 4)
          } else {
            const wet = floor ? 0.67 + 0.33 * u : 0.87 + ridges
            vertex(x, y + ripple + lip, z, p, wet)
          }
        }
      }
      if (prev >= 0) join(prev, at, n, down)
      prev = at
    }
    if (medium && mass) {
      // Carry the incline of the inner roof rim down each flute. A level
      // shoulder can otherwise run out through the downhill side of the roof.
      const rim = cp.pos + last * n * 3
      for (let i = 0; i < n; i++) {
        const dy = bd.pos[rim + i * 3 + 1] - p.roof.y
        for (let j = steps; j < last; j++) {
          const k = cp.pos + 3 * (j * n + i)
          const v = Math.max(0, (bd.pos[k + 1] - p.floor.y) / length * 2 - 1)
          bd.pos[k + 1] += dy * v * v * (3 - 2 * v)
          if (v > 0.55) {
            const share = (v - 0.55) / 0.45
            bd.rockData[k / 3 * 4] *= 1 - share
            bd.roots.push(k, p.roof.nx, p.roof.ny, p.roof.nz, 0.7 * share)
          }
        }
      }
    }
    if (!column) {
      const tip = vertex(p.x, root.y + (down ? -length - radius * 0.04 : 0.91 * length), p.z, p, 1)
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n
        bd.idx.push(prev + (down ? j : i), tip, prev + (down ? i : j))
      }
    }
    if (down) {
      const free = cp.pos + 2 * n * 3
      if (!fitHangingStone(c, bd.pos, cp.pos, ground, i => i < free ? bd.pos[i + 1] : root.y)) return fail()
    } else if (verticesReachClearLane(c, bd.pos, cp.pos, 0.45, ground)) return fail()
    // The first ring is buried. The next follows the sand just above the join.
    if (mass) apronRim = bd.pos.slice(cp.pos + n * 3, cp.pos + n * 6)
    if (!down) surface.rings(bd, cp.pos, n, rows, floor, p.x, p.z)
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
    if (grow(p, r * 0.7, p.h - foot - gap, 'drop') && grow(p, r, foot, 'floor')) return true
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
    const roofs: number[] = []
    const spans = [76, 48, 19][lod], rows = [9, 8, 4][lod]
    // Split just the twelve spans on the broad face. The far lip and
    // the two returns keep their original samples and silhouette.
    const steps = medium ? spans + 12 : spans
    const phase = random() * tau
    const angle = axis + Math.atan2(c.dirZ, c.dirX)
    const ux = Math.cos(angle), uz = Math.sin(angle)
    const run = Math.min(a * 0.48, 11)
    const start = bd.pos.length / 3
    for (let i = 0; i <= steps; i++) {
      const span = medium ? i - Math.min(12, Math.max(0, (i - 6) / 2)) : i
      const u = span / spans, along = (u - 0.5) * run
      const front = medium && span > 6 && span < 18 ? (span - 6) / 12 : 0
      const depth = front ? run * 0.031 * Math.sin(Math.PI * front) ** 2 : 0
      const fold = tau * ((medium ? 3.3 : 4.15) * u + 0.1 * Math.sin(8 * u)) + phase
      // Limit travel along the joint so successive ribs stay in order.
      const lean = depth ? -0.25 * Math.cos(fold) : 0
      const pleat = Math.sin(fold) + 0.17 * Math.sin(2 * fold + phase)
      const seam = Math.sin(5 * u + phase) * 0.45 + pleat * 0.11
      const x = p.x + along * ux - seam * uz, z = p.z + along * uz + seam * ux
      const roof = sample(x, z, p.roof.y, false, 5)
      if (!roof) { bd.rollback(cp); return }
      roofs.push(roof.y)
      // Tuck the ends into the vault. The lobes of the hem echo the
      // deepening folds, with a thin rolled edge along their underside.
      const end = Math.sin(Math.PI * u)
      // The lip runs down the projecting folds in long, uneven tongues.
      // Feather the two end folds into the ceiling instead of leaving a tab.
      const drop = medium
        ? (0.36 + 0.085 * Math.sin(8 * u + phase) + 0.23 * (0.5 + 0.5 * Math.sin(fold + 0.5)) ** 2) * end ** 0.8
        : (0.47 + 0.083 * Math.sin(8 * u + phase) + 0.042 * Math.cos(fold + 0.7)) * Math.sqrt(end)
      const length = Math.max(0.12, Math.min(roof.y - p.floor.y - 4.45, (roof.y - p.roof.y) * end + p.h * drop))
      for (let j = 0; j <= rows * 2; j++) {
        const t = 1 - Math.abs(j / rows - 1)
        const v = medium ? t * t * (3 - 2 * t) : Math.sin(t * Math.PI / 2)
        const side = Math.sign(j - rows)
        const width = side * (0.28 * (1 - v) ** 8 + 0.07 * (1 - v) + 0.025 + 0.035 * v ** 6)
        const wave = Math.sin(fold + v * 0.53 * Math.cos(u * 7))
        // Both sides of the smaller folds bend together below the seam.
        const ripple = depth ? depth * v * Math.sin(tau * 2.75 * front + 0.6 * v) : 0
        const slide = ripple * lean
        const off = width + v * ((medium ? 0.75 : 0.49) * wave + 0.18 * pleat) + ripple
          + (medium ? 0.28 : 0.12) * Math.sin(v * Math.PI) * Math.cos(9 * u)
        const px = x - off * uz + slide * ux, pz = z + off * ux + slide * uz
        const rim = v < 0.4 ? sample(px, pz, roof.y, false, 2.5) : roof
        if (!rim) { bd.rollback(cp); return }
        if (!v) vertex(px, rim.y + rim.embed, pz, p, 0, rim)
        else {
          const y = roof.y + (rim.y - roof.y) * (1 - v) ** 3 - v * length
          const rootShare = medium ? Math.max(0, 1 - v / 0.32) : 0
          if (rootShare) bd.roots.push(bd.pos.length, rim.nx, rim.ny, rim.nz, rootShare)
          // A thin, upturned end drains faster than the adjoining fold.
          const lip = medium ? Math.max(0, 1 - Math.abs(u - 0.9) * 18) * Math.min(1, v * v * 2.5) : 0
          vertex(px, y, pz, p, (0.78 + 0.22 * v) * (1 - rootShare) * (1 - 0.44 * lip))
        }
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
    // Each fold has two edges buried in the rock and its own height at the seam.
    const stride = 2 * rows + 1
    if (!fitHangingStone(c, bd.pos, cp.pos, ground, i => {
      const k = (i - cp.pos) / 3
      const j = k % stride
      return j === 0 || j === stride - 1 ? bd.pos[i + 1] : roofs[Math.floor(k / stride)]
    })) bd.rollback(cp)
  }

  const beforeCurtain = bd.idx.length
  curtain(joint)
  const pleats = bd.idx.length > beforeCurtain
  const gaps = pairs
  // Overlap the aprons below the joint. The hollows stay directly
  // beneath their own tips even where the deposits have grown together.
  for (const [u, rise, r] of [[0, 2.5, 0.63], [1.32, 0.57, 0.56], [-1.25, 1.28, 0.48]]) {
    const p = offset(joint, u, inward * (1.1 + random() * 0.52), 2 * r)
    if (!p || grown.some(q => distance(p, q) < (q === focus ? 1.7 * width : 1.7))) continue
    const foot = rise * (0.88 + 0.24 * random())
    if (pair(p, r, foot, p.h * 0.55 - foot)) pairs++
  }
  let straws = 0
  // The straws are 5 to 11 cm across. At the bend even the widest
  // projects to less than two pixels on Medium and Low.
  for (let i = 0; i < [27, 0, 0][lod]; i++) {
    const p = offset(joint, (i % 2 ? 2.3 : -2.5) + random() * 1.2, inward * (0.72 + random() * 0.48), 0.2)
    if (p && grow(p, 0.038 + random() * 0.044, 0.6 + random() ** 2 * 2.4, 'straw')) straws++
  }
  const floorStart = bd.checkpoint()
  const floor = buildHallFloor(bd, c, pal, lod, sample, hall, focus, joint, sign)
  surface.floor(bd, floorStart.pos, floorStart.idx)
  return { pillars, focus, joint, pleats, pairs, gaps, straws, width, grown, floor, apronRim,
    triangles: (bd.idx.length - group.idx) / 3, solid: surface.mesh(), feet: surface.feet }
}
