/**
 * Pillar 1: Sculpted Dripstone Speleothems (#805 Track B).
 *
 * Procedurally builds ribbed, tapered ceiling stalactites, wall-hugging stalagmites, and
 * folded flowstone curtains keyed to each cavern's biome geology (karst limestone,
 * volcanic basalt, glacial icicles, sandstone ochre, mossy slate).
 *
 * Strict #705 clearance:
 *  - Hanging stone clears the higher of the planned floor and the driven ground.
 *  - Check every vertex, including the roof seams, before accepting a formation.
 */
import { drain } from '../../../../core/sliced'
import { hash2 } from '../../noise'
import type { HeightSampler } from '../../sampler'
import type { CavernRockMesh } from '../cavernVolume'
import { type RockHit, type RockSampler, rockSampler } from './surface'
import {
  CLEAR_LANE_HALF,
  CLEAR_LANE_TOP,
  type CavernBranch,
  type CavernPlacement,
  branchPlanDistance,
  centreline,
  chamberCentreS,
  clearLaneDistance,
  floorAt,
  planDistance,
  planReachBoxes,
  toWorld,
  tunnelEndS,
  hasChamber,
  isBurrow,
  mouthThroat,
} from '../cavernShape'
import {
  type BiomeWonderPalette,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  fitHangingStone,
  verticesReachClearLane,
} from './types'

export interface SpeleothemSite {
  kind: 'stalactite' | 'stalagmite' | 'curtain'
  x: number
  y: number
  z: number
  /** Length along vertical axis (m). */
  length: number
  /** Base radius (m). */
  radius: number
  light: number
  seed: number
}

interface Cell {
  x: number
  z: number
  /** At a mouth, where no stone hangs. */
  mouth: boolean
  floor: number
  gallery: number
  seed: number
  rank: number
  overLane: boolean
  vault?: number
  passage?: boolean
  fold?: boolean
  neighbour?: boolean
  threshold: number
}

const ROOF_GAP = 4.2
const MIDDLE = 0.3 // fraction of the vault's plan area

/** How far behind the lip of a mouth the first stone may hang, and how far its skirt reaches, metres. */
const MOUTH_CLEAR = 4, SKIRT = 1.2

/**
 * Whether (s, t) lies in front of a mouth, in its lip or within MOUTH_CLEAR behind it (#1842). Dripstone needs the still, wet air
 * of a cave, and a pale cone hung before the Archipelago's arch like a thing forgotten there. Standing stones stay.
 */
export function atMouth(c: CavernPlacement, s: number, t: number): boolean {
  const clear = mouthThroat(c) + MOUTH_CLEAR + SKIRT
  const behind = Math.min(s - c.portal, c.through && c.exitPortal !== undefined ? c.exitPortal - s : Infinity)
  return behind < clear && Math.abs(t - centreline(c, s)) < c.tunnelHalf * 1.25 + MOUTH_CLEAR
}

const fraction = (seed: number, stream: number) => hash2(seed, stream, 0x51e107a) / 0x100000000

function candidateCells(c: CavernPlacement, allBranches: readonly CavernBranch[]) {
  const roofs: Cell[] = [], feet: Cell[] = []
  const pitch = 3.2
  // A branch's terminal pocket identifies it even when two galleries share a fork.
  const pockets = allBranches.map(b => hash2(
    Math.round((b.startS + b.dirS * b.length) / pitch),
    Math.round((b.startT + b.dirT * b.length) / pitch), c.seed))
  const end = tunnelEndS(c)
  const cs = chamberCentreS(c)
  const vaults = [{ s: cs, t: centreline(c, cs), radiusLong: c.chamberLong, radiusWide: c.chamberWide }, ...(c.chambers ?? [])]
  const boxes = planReachBoxes(c, 0)
  const visited = new Set<number>()
  const world = { x: 0, z: 0 }
  // The boxes can overlap at forks. Visit each along/across cell only once.
  for (let b = 0; b < boxes.length; b += 4) {
    if (!Number.isFinite(boxes[b])) continue
    const last = Math.ceil(boxes[b + 2] / pitch)
    for (let i = Math.max(0, Math.floor(boxes[b] / pitch)); i <= last; i++) {
      for (let j = Math.floor(boxes[b + 1] / pitch); j <= Math.ceil(boxes[b + 3] / pitch); j++) {
        const key = i * 65536 + j
        if (visited.has(key)) continue
        visited.add(key)
        const jitter = hash2(i, j, c.seed)
        const s = pitch * (i + 0.7 * (fraction(jitter, 0) - 0.5))
        const t = pitch * (j + 0.7 * (fraction(jitter, 1) - 0.5))
        if (s < c.portal + 4.5 || (c.through && c.exitPortal !== undefined && s > c.exitPortal - 4.5)) continue
        const d = planDistance(c, s, t)
        if (d > -0.55) continue
        toWorld(c, s, t, world)
        const pool = c.magmaPool
        if (pool && (world.x - pool.x) ** 2 + (world.z - pool.z) ** 2 < (pool.radius + 2.2) ** 2) continue
        const gallery = allBranches.findIndex(branch => branchPlanDistance(branch, s, t) <= 2.4)
        const salt = pockets[gallery] ?? c.seed
        const lane = clearLaneDistance(c, s, t)
        const x = world.x - c.centreX, z = world.z - c.centreZ
        const floor = floorAt(c, Math.min(s, end))
        const overLane = lane < CLEAR_LANE_HALF + 0.9
        if (d > -3 && lane >= CLEAR_LANE_HALF + 1.25) {
          const seed = hash2(i, j, salt ^ 0x6c8e9cf5)
          feet.push({ x, z, mouth: false, floor, overLane, gallery, seed, threshold: seed, rank: fraction(seed, 2) + Math.abs(d + 1.4) * 0.45 })
        }
        if (d > -1.8 || c.skylights?.some(sk => (s - sk.s) ** 2 + (t - sk.t) ** 2 <= (sk.radius + 2) ** 2)) continue
        // Give the middle of every vaulted room first pick of the ceiling,
        // including the main chamber when a larger one lies off the drive.
        let vault = -1, passage = true
        for (let k = 0; k < vaults.length; k++) {
          const v = vaults[k]
          if (v.radiusLong < 12 || v.radiusWide < 10) continue
          const d2 = ((s - v.s) / v.radiusLong) ** 2 + ((t - v.t) / v.radiusWide) ** 2
          if (d2 < 1) passage = false
          if (d2 < MIDDLE) { vault = k; break }
        }
        const seed = hash2(i, j, salt ^ 0x51e107a)
        const rank = fraction(seed, 2) - (vault >= 0 ? 1 : 0)
        roofs.push({ x, z, mouth: atMouth(c, s, t), floor, overLane, gallery, seed, threshold: seed, rank, vault, passage })
      }
    }
  }
  return { roofs, feet, vaults }
}

/** Reserve the quotas against the cave plan first. A lost attachment leaves a
 * vacancy, never a replacement in a different gallery. */
export function planSpeleothems(c: CavernPlacement, rock: CavernRockMesh, density = 1): SpeleothemSite[] {
  const allBranches = [...(c.branches ?? []), ...(c.subBranches ?? [])]
  const branchBonus = Math.min(18, allBranches.length * 3)
  const lengthBudget = Math.min(28, Math.max(5, Math.round(c.length / 14)))
  const chamberBonus = (hasChamber(c) ? (c.archetype === 'grand-cathedral' ? 10 : 6) : 0) + Math.min(8, (c.chambers?.length ?? 0) * 4)
  const maxStalactites = isBurrow(c)
    ? Math.min(16, lengthBudget + Math.floor(branchBonus * 0.5))
    : Math.min(40, lengthBudget + chamberBonus + branchBonus)
  const maxStalagmites = isBurrow(c)
    ? Math.min(8, Math.max(2, Math.round(lengthBudget * 0.45) + Math.floor(allBranches.length * 0.5)))
    : Math.min(18, Math.max(4, Math.round(lengthBudget * 0.55) + Math.floor(chamberBonus * 0.5) + Math.min(8, allBranches.length * 2)))

  const { roofs, feet, vaults } = candidateCells(c, allBranches)
  const chosen: Cell[] = []
  const reserve = (cells: Cell[], up: boolean, limit: number) => {
    const first = chosen.length
    const gap = up ? 4.6 : ROOF_GAP
    cells.sort((a, b) => a.rank - b.rank)
    const take = (gallery: number, quota: number) => {
      for (const a of cells) {
        if (quota <= 0 || chosen.length - first >= limit) break
        if (gallery >= 0 && a.gallery !== gallery) continue
        // A ceiling is at least this high even before the rock is sampled.
        if (chosen.some((p, k) => {
          const dy = k < first ? Math.max(0, p.floor + CLEAR_LANE_TOP + 1.15 - (a.floor - 0.25)) : 0
          return (a.x - p.x) ** 2 + (a.z - p.z) ** 2 + dy * dy < gap * gap
        })) continue
        chosen.push(a)
        quota--
      }
    }
    allBranches.forEach((branch, i) => take(i, up
      ? Math.min(2, Math.max(1, Math.round(branch.length / 26)))
      : Math.min(3, Math.max(2, Math.round(branch.length / 18)))))
    take(-1, limit)
  }
  reserve(roofs, false, maxStalactites)
  groupVaults(chosen, vaults)
  const roofCount = chosen.length
  reserve(feet, true, maxStalagmites)
  // Taken out last: every other stone, hanging or standing, stays where it was.
  return attachToRock(rock, chosen.filter(a => !a.mouth), roofCount - chosen.filter(a => a.mouth).length, density)
}

function groupVaults(chosen: Cell[], vaults: readonly { radiusLong: number; radiusWide: number }[]) {
  // Give the middle one priority site per two spacing squares. Trade
  // density thresholds with narrow passages, leaving the total unchanged
  // at every density. Only the plan participates, never the rock hits.
  const passages = chosen.filter(a => a.passage).sort((a, b) => a.seed - b.seed)
  let donor = 0
  vaults.forEach((v, k) => {
    const middle = chosen.filter(a => a.vault === k).sort((a, b) => a.rank - b.rank)
    if (!middle.length) return
    const lead = middle[0]
    lead.fold = true
    const area = Math.PI * v.radiusLong * v.radiusWide * MIDDLE
    const share = Math.max(1, Math.round(area / (2 * ROOF_GAP ** 2)))
    for (const [i, a] of middle.entries()) {
      a.neighbour = i > 0 && (a.x - lead.x) ** 2 + (a.z - lead.z) ** 2 < (1.65 * ROOF_GAP) ** 2
      const p = passages[donor]
      if (i < share && p && p.seed < a.seed) {
        a.threshold = p.seed
        p.threshold = a.seed
        donor++
      }
      // Even at low density the fold appears before its neighbours.
      if (a.threshold < lead.threshold) {
        const later = lead.threshold
        lead.threshold = a.threshold
        a.threshold = later
      }
    }
  })
}

function attachToRock(rock: CavernRockMesh, chosen: Cell[], roofCount: number, density: number): SpeleothemSite[] {
  // Only the nearest piece of supporting rock supplies height and light.
  // Bucket all points, with no mesh-size stride or dependence on insertion order.
  const { positions, normals, skin, occlusion } = rock
  const bins = new Int32Array(128 * 128), links = new Int32Array(skin.length)
  const bin = (x: number, z: number) => (x & 127) + ((z & 127) << 7)
  for (let v = 0; v < skin.length; v++) {
    if (skin[v] > 0.04 || normals[3 * v + 1] >= 0.48) continue
    const k = bin(Math.floor(positions[v * 3] / 4), Math.floor(positions[v * 3 + 2] / 4))
    links[v] = bins[k]
    bins[k] = v + 1
  }
  const sites: SpeleothemSite[] = []
  for (const [i, a] of chosen.entries()) {
    if (a.threshold / 0x100000000 >= density) continue
    const up = i >= roofCount
    const { x, z, seed, overLane } = a
    const reach = up ? 3 : 2
    let best = reach * reach, hit = -1
    for (let u = Math.floor((x - reach) / 4); u <= Math.floor((x + reach) / 4); u++) {
      for (let w = Math.floor((z - reach) / 4); w <= Math.floor((z + reach) / 4); w++) {
        for (let k = bins[bin(u, w)]; k; k = links[k - 1]) {
          const v = k - 1, p = v * 3
          const dist = (positions[p] - x) ** 2 + (positions[p + 2] - z) ** 2
          if (dist > best) continue
          const h = positions[p + 1] - a.floor, ny = normals[p + 1]
          if (up ? Math.abs(ny) >= 0.48 || h < 0.45 || h > 2.4
            : ny >= -0.58 || h < CLEAR_LANE_TOP + (overLane ? 1.7 : 1.15)) continue
          // Break exact ties by the two values used from the vertex.
          if (dist === best && hit >= 0 && (positions[p + 1] < positions[hit * 3 + 1] ||
            (positions[p + 1] === positions[hit * 3 + 1] && occlusion[v] <= occlusion[hit]))) continue
          hit = v
          best = dist
        }
      }
    }
    if (hit < 0) continue
    const y = up ? a.floor - 0.25 : positions[hit * 3 + 1]
    const variation = fraction(seed, 3)
    const desired = a.fold ? 3.7 + variation * 0.65 : a.neighbour ? 1.1 + variation * 0.65
      : 1.45 + variation * (overLane ? 2.1 : 2.9)
    const length = up ? 0.9 + variation * 2.25
      : Math.min(y - a.floor - (overLane ? CLEAR_LANE_TOP + 0.85 : 1.5), desired)
    const radius = Math.min(up ? 0.62 : 0.55, Math.max(up ? 0.2 : 0.14, length * ((up ? 0.2 : 0.14) + fraction(seed, 4) * 0.08)))
    const kind = up ? 'stalagmite' : length > 1.5 && (a.fold || fraction(seed, 5) < 0.26) ? 'curtain' : 'stalactite'
    sites.push({ kind, x, y, z, length, radius, light: Math.max(0.32, Math.min(1, 0.3 + 0.7 * occlusion[hit])), seed })
  }
  return sites
}

/** The first two rings lie on the actual vault. Interpolate the roof normals
 * through the shoulder so grazing light continues across the join. */
function emitDrip(
  bd: WonderBuilder, s: SpeleothemSite, pal: BiomeWonderPalette, lod: WonderLod,
  sample: RockSampler, c: CavernPlacement, ground: HeightSampler,
): boolean {
  const startFloat = bd.pos.length
  const up = s.kind === 'stalagmite'
  const dir = up ? 1 : -1
  const centre = sample(s.x, s.z, s.y, up, up ? 1.5 : 1.2)
  if (!centre) return false
  const sheet = s.kind === 'curtain'
  const sides = (sheet ? [18, 14, 8] : [18, 9, 7])[lod]
  const phase = (s.seed % 251) * (2 * Math.PI / 251)
  const r = s.radius
  const rim: RockHit[] = []
  const rx: number[] = [], rz: number[] = []
  const flutes = lod === 0 ? 5 : 3
  for (let i = 0; i < sides; i++) {
    const a = i * Math.PI * 2 / sides + phase
    const rib = Math.sin(flutes * a + phase + 0.57 * Math.sin(a * 2))
    const span = r * (3.25 + 0.25 * rib + 0.37 * Math.cos(a * 3 + phase))
    let dx = span * Math.cos(a), dz = span * Math.sin(a)
    let hit = sample(s.x + dx, s.z + dz, centre.y, up, 1.6 * span)
    // Follow a narrowing ledge inwards instead of bridging empty space.
    for (let j = 0; !hit && j < 3; j++) {
      dx *= 0.75; dz *= 0.75
      hit = sample(s.x + dx, s.z + dz, centre.y, up, span)
    }
    if (!hit) return false
    rim.push(hit)
    rx.push(dx); rz.push(dz)
  }
  const length = Math.max(0.55, s.length + dir * (s.y - centre.y))
  const triangle = (a: number, b: number, d: number) => {
    if (up) bd.idx.push(a, d, b)
    else bd.idx.push(a, b, d)
  }
  const join = (from: number[], to: number[]) => {
    for (let i = 0; i < from.length; i++) {
      const k = (i + 1) % from.length
      triangle(from[i], from[k], to[i])
      triangle(from[k], to[k], to[i])
    }
  }
  const point = (x: number, y: number, z: number, host: RockHit, u: number, rib: number) => {
    const f = Math.min(1, 2 * u)
    const wet = f * f * (3 - 2 * f)
    const tone = lerpRGB(pal.stone, pal.wetStone, wet)
    const light = host.light * (1 + wet * (0.39 + 0.16 * rib))
    bd.rockData.push(wet ? -wet : host.skin, light, host.glow, host.volcanic)
    bd.fill.push(host.fill)
    bd.mouth.push(host.mouth)
    return bd.vertex(x, y, z, scaleRGB(tone, light), WONDER_MODE_STONE, 0, wet, phase)
  }
  let ring: number[] = []
  for (let j = 0; j < 2; j++) {
    const row: number[] = []
    for (let i = 0; i < sides; i++) {
      const w = j === 0 ? 1 : 0.68
      const x = s.x + rx[i] * w, z = s.z + rz[i] * w
      const host = j === 0 ? rim[i] : sample(x, z, centre.y, up, 4 * r)
      if (!host) return false
      bd.roots.push(bd.pos.length, host.nx, host.ny, host.nz, j === 0 ? 1 : 0.88)
      row.push(point(x, host.y + dir * (j === 0 ? -host.embed : 0.042), z, host, 0, 0))
    }
    join(ring, row)
    ring = row
  }

  // The saddle is two round sections with one common chord. Omit the
  // chord on the way down from the roof, then walk it in opposite directions
  // on the two lobes. The same corner indices carry the normals through.
  const tau = Math.PI * 2
  const half = Math.floor(sides / 2)
  const joint = Math.atan2(c.dirZ, c.dirX) + 0.48 * Math.sin(phase)
  const start = sheet ? (sides + Math.round((joint - phase) * sides / tau) % sides) % sides : 0
  const angle = sheet ? joint : phase
  const cs = Math.cos(angle), sn = Math.sin(angle)
  const shoulder = sheet ? 0.255 : 0.085
  const radius = r * (sheet ? 0.79 : 1.14)
  const offset = radius * Math.cos(Math.PI / (half + 1))
  const around = (i: number, side: number) => side === 0 ? tau * i / sides
    : (2 * i + 1) * Math.PI / (half + 1) - side * Math.PI / 2
  ring = ring.slice(start).concat(ring.slice(0, start))
  if (sheet) {
    for (const u of lod === 2 ? [shoulder] : [0.095, shoulder]) {
      const row: number[] = []
      for (let i = 0; i < sides; i++) {
        const side = i < half ? 1 : -1
        const a = around(i % half, side)
        const x = radius * Math.cos(a), z = side * offset + radius * Math.sin(a)
        const flare = u === shoulder ? 0 : 0.34
        const k = (i + start) % sides
        const dx = (cs * x - sn * z) * (1 - flare) + rx[k] * flare * 0.68
        const dz = (sn * x + cs * z) * (1 - flare) + rz[k] * flare * 0.68
        const y = centre.y - u * length + (rim[k].y - centre.y) * flare
        row.push(point(s.x + dx, y, s.z + dz, centre, u, 0))
      }
      join(ring, row)
      ring = row
    }
  }

  // Narrow each lobe around its own bent axis, ending on a rounded cap.
  const drop = (first: number[], side: number) => {
    const n = first.length
    const rows = (sheet ? [11, 6, 3] : [8, 5, 3])[lod]
    const spin = phase + side * 1.8
    const short = side < 0
    const height = length * (short ? 0.68 + 0.06 * Math.sin(phase) : 1)
    const cap = Math.min(radius * 0.38, up ? 0.14 : 0.077)
    const baseY = length * shoulder
    let row = first
    let cx = s.x, cz = s.z
    // For a fork the saddle already supplied row zero. Carry its exact
    // section into the taper before introducing bend and fluting.
    for (let j = sheet ? 1 : 0; j < rows; j++) {
      const t = Math.min(1, j / (rows - 2))
      const round = j === rows - 1
      const h = baseY + t * (height - cap - baseY) + (round ? 0.72 * cap : 0)
      const bend = 0.14 * (Math.sin(3.5 * t + spin) - (sheet ? Math.sin(spin) : 0)) + 0.11 * t
      const spread = side * (offset / r + 0.18 * t)
      cx = s.x + r * (cs * bend - sn * spread)
      cz = s.z + r * (sn * bend + cs * spread)
      const taper = Math.pow(1 - t, up ? 0.56 : 1.12)
      const width = round ? 0.69 * cap : cap + (radius - cap) * taper
      const rings = 0.066 * Math.sin(21 * t + spin + 1.4 * Math.sin(5 * t))
      const relief = (1 - t) * (sheet ? Math.min(1, 3 * t) : 1)
      const next: number[] = []
      for (let i = 0; i < n; i++) {
        const a = angle + around(i, side)
        const rib = Math.sin((n > 12 ? 5 : 3) * a + spin + 0.64 * t + 0.25 * Math.sin(2 * a))
        const w = width * (1 + (rings + 0.14 * rib) * relief)
        const slope = sheet ? 0 : (rim[i].y - centre.y) * 0.33 * (1 - t) ** 2
        next.push(point(cx + w * Math.cos(a), centre.y + slope + dir * h, cz + w * Math.sin(a),
          centre, sheet ? shoulder + (1 - shoulder) * (h - baseY) / (height - baseY) : h / height,
          sheet ? rib * Math.min(1, 3 * t) : rib))
      }
      join(row, next)
      row = next
    }
    const tip = point(cx, centre.y + dir * height, cz, centre, 1, 0)
    for (let i = 0; i < n; i++) triangle(row[i], row[(i + 1) % n], tip)
  }
  if (sheet) {
    drop(ring.slice(0, half + 1), 1)
    drop([...ring.slice(half), ring[0]], -1)
  } else drop(ring, 0)
  if (up) return !verticesReachClearLane(c, bd.pos, startFloat, 0.45, ground)
  const free = startFloat + 2 * sides * 3
  return fitHangingStone(c, bd.pos, startFloat, ground, i => i < free ? bd.pos[i + 1] : centre.y)
}

export function buildSpeleothems(...args: Parameters<typeof speleothemSteps>): number {
  return drain(speleothemSteps(...args))
}

/** `buildSpeleothems`, one stone at a time: a hall full of them held a frame of play for 10 ms on a fast computer (#1477). */
export function* speleothemSteps(
  bd: WonderBuilder, c: CavernPlacement, sites: readonly SpeleothemSite[],
  pal: BiomeWonderPalette, lod: WonderLod, rock?: CavernRockMesh, ground?: HeightSampler,
): Generator<void, number> {
  if (!rock || !ground || !sites.length) return 0
  const sample = rockSampler(rock)
  let built = 0
  for (let i = 0; i < sites.length; i++) {
    // An absent neighbour must not flip the distant half of the population.
    if (lod === 2 && (sites[i].seed & 1)) continue
    yield
    const cp = bd.checkpoint()
    const start = bd.roots.length
    if (!emitDrip(bd, sites[i], pal, lod, sample, c, ground)) {
      bd.rollback(cp)
      continue
    }
    // Only reserve the roof under skirts that survived the lane and rock checks.
    const { kind, x, z } = sites[i]
    if (kind !== 'stalagmite') {
      let radiusSq = 0
      for (let k = start; k < bd.roots.length; k += 5) {
        const p = bd.roots[k]
        radiusSq = Math.max(radiusSq, (bd.pos[p] - x) ** 2 + (bd.pos[p + 2] - z) ** 2)
      }
      bd.hangingRoots.push({ x, z, radius: Math.sqrt(radiusSq) })
    }
    built++
  }
  return built
}
