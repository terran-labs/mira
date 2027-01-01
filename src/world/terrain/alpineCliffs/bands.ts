import { clearsWater } from '../rockWater'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { homeIn, multiLakeFaunaFrame, SIERRA_DEER_FAMILY } from '../../creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../creatures/worldFauna/speciesSmall'
import { nearCavern } from '../caves/cavernLayout'
import { freshwaterLakesOf, isMultiLakeWorld } from '../forestLayout'
import { asLaid, laidOnce, madeGround, settled, skirtLeft } from '../madeGround'
import { hash2 } from '../noise'
import { distanceToPolylineCapped } from '../raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../roadConstants'
import { onGraniteShelf } from '../alpineGeo/shelfKeepOut'
import type { HeightSampler } from '../sampler'
import type { TerrainOutcropping } from '../TerrainOutcroppings'
import { seatKnob } from './meadow'

interface Site {
  x: number
  z: number
  nx: number
  nz: number
  score: number
}

/** Fixed capacity shared by each distance batch. */
export const MAX_PIECES = 115

// The same unit shell can cover a short foothill or a tall wall. Bound
// the regional dip after nonuniform scale, before local weathering.
export const DIP_X = 0.081
export const DIP_Z = -0.04
/** The least cliff worth standing, metres from its foot to its top. */
const LEAST_FACE = 16
const MIN_SLOPE = Math.tan(6 * Math.PI / 180)
const MAX_SLOPE = Math.tan(16 * Math.PI / 180)

/** The cliffs that stand, and the whole plan with the places of those the ground does not back: loose rock
 * is planted from the plan (TerrainOutcroppings), so a cliff left out never moves a stone (#1169). */
export interface BandPlan { standing: TerrainOutcropping[]; planned: TerrainOutcropping[] }

export function composeBands(now: HeightSampler, anchors: TerrainOutcropping[]): TerrainOutcropping[] {
  return planBands(now, anchors).standing
}

/**
 * The cliff bands, on the ground as it now is (madeGround.ts): composed round the outcrops the world was
 * made with, and the plan is that world's. Each cliff that stands is the caller's own copy: the ground baked
 * for one is written on it (contact.ts), and on the planting every stroke starts from it would pass for the
 * ground of the next world.
 */
export function planBands(now: HeightSampler, anchors: TerrainOutcropping[]): BandPlan {
  const laid = asLaid(anchors) as TerrainOutcropping[]
  const plan = laidOnce(now, `cliffs ${laid.length}`, () => layBands(madeGround(now), laid))
  const cliffs = settled(now, 'cliffs', plan.standing, ROAD_FLAT_HALF + 6, skirtLeft)
  // In place: `asLaid` knows this list.
  for (let i = 0; i < cliffs.length; i++) cliffs[i] = { ...cliffs[i] }
  return { standing: cliffs, planned: plan.planned }
}

function layBands(sampler: HeightSampler, anchors: TerrainOutcropping[]): BandPlan {
  const data = sampler.data
  const { size, resolution, heights, cell, seed } = data
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const distance = (x: number, z: number, p: { x: number; z: number }) =>
    Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size))
  const out: TerrainOutcropping[] = []
  // Pieces the ground does not back. They keep their places while the layout is planned and are left
  // out of the result. Filling a gap would shift every piece planned after it, and put rock over open
  // ground where someone in a saved world may be parked: a world can lose a cliff here, never gain one.
  // Reject after planning so an unsafe seat cannot shuffle the remaining walls or their talus.
  const visible = (it: TerrainOutcropping) => !unbacked.has(it) && clearsWater(data, it.x, it.z, it.radius)
  const unbacked = new Set<TerrainOutcropping>()

  // The minimum over every grid vertex in the padded footprint also bounds every
  // barycentric height inside it. Include the seam cell on both sides of a wrap.
  function seat(it: TerrainOutcropping): void {
    const pad = Math.ceil(it.radius / cell) + 1
    const cx = Math.round((it.x + size / 2) / cell)
    const cz = Math.round((it.z + size / 2) / cell)
    let bottom = it.footMinY
    for (let dz = -pad; dz <= pad; dz++) {
      const row = ((cz + dz + resolution - 1) % (resolution - 1)) * resolution
      for (let dx = -pad; dx <= pad; dx++) {
        bottom = Math.min(bottom, heights[row + (cx + dx + resolution - 1) % (resolution - 1)])
      }
    }
    // A piece is about 60 m wide right up to its crown. Set to the height of a summit a few metres
    // wide it stood clear of the mountain on every side, a sheer tower on the peak (#1169). So it
    // rises only as far as the ground at its back, across its own width: a crest thinner than the
    // piece is deep does not hold it up.
    const nx = Math.sin(it.yaw), nz = Math.cos(it.yaw)
    const across = (depth: number, half: number) => {
      const x = it.x - nx * it.sz * depth, z = it.z - nz * it.sz * depth
      const dx = it.sx * half * nz, dz = it.sx * half * nx
      return { middle: height(x, z), low: Math.min(height(x + dx, z - dz), height(x - dx, z + dz)) }
    }
    let ridge = -Infinity
    for (const depth of [1, 1.4]) {
      const back = across(depth, 0.6)
      ridge = Math.max(ridge, Math.min(back.middle, back.low))
    }
    // Nor does it stand on a shoulder with open air past both its ends. The lower side carries it,
    // and it may stand one storey over that.
    ridge = Math.min(ridge, across(0.6, 1.15).low + LEAST_FACE)
    const top = Math.min(it.y + it.sy, ridge + Math.min(4, it.sy * 0.07))
    const gradient = Math.hypot(DIP_X / it.sx, DIP_Z / it.sz)
    const sy = Math.max(top - it.y, (top - bottom + 5) / 1.75, MIN_SLOPE / gradient)
    const dipCorrection = Math.min(0, MAX_SLOPE / gradient - sy)
    const y = top - sy
    const piece = { ...it, y, sy, dipCorrection, pitch: 0, roll: 0, solid: true, topY: top, skirtBottomY: y - 0.75 * sy }
    out.push(piece)
    if (top < it.footMinY + LEAST_FACE) unbacked.add(piece)
  }

  // Keep the original basin anchors up to the budget. For landlocked Alpine retain the large
  // lake anchors and let the actual steep terrain dictate the rest of the chain.
  // The basin world (revision 1) has no surveyed chains: its cliff anchors stay walls, and so does
  // a hillside anchor that leans on one (the outer slabs of its great walls are planted as
  // archetype 3, overlapping the slab beside them). A hillside anchor that stands alone is a
  // meadow outcrop and is seated as a bedrock knob, as below (#1033). Seated as walls those were
  // the same sunk buttress the owner asked about: on four seeds 25 of the 56 of the lowest kind
  // (archetype 2) stood lower than a third of their width.
  if (!isMultiLakeWorld(data)) {
    const drawn = anchors.slice(0, MAX_PIECES)
    const walls = drawn.filter(it => it.archetype < 2)
    // In the plan a knob keeps the footprint its anchor had as a wall, so loose rock is dealt out round
    // it exactly as before (talus.ts). In the newer worlds the knobs come after every wall and it cannot matter.
    const planned: TerrainOutcropping[] = []
    for (const it of drawn) {
      if (it.archetype < 2 || walls.some(w => distance(it.x, it.z, w) < it.radius + w.radius)) {
        seat(it)
        planned.push(out[out.length - 1])
      } else {
        const knob = seatKnob(sampler, it)
        out.push(knob)
        planned.push({ ...knob, sx: it.sx, sz: it.sz })
      }
    }
    return { standing: out.filter(visible), planned }
  }
  for (const it of anchors) if (it.sy >= 58 && out.length < 18) seat({ ...it, sy: it.sy * 0.81 })

  const frame = multiLakeFaunaFrame(data, sampler)
  const homes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(frame, g))
  const lakes = freshwaterLakesOf(data)
  const origin = frame.pad
  function clear(x: number, z: number, r: number): boolean {
    // Granite shelves and their approaches stay open (#820).
    if (onGraniteShelf(data, x, z, r)) return false
    // Beyond the painted shoulder roadDist may already read its sentinel.
    // Test the actual centreline, including its other image near a tile edge.
    for (const road of data.roads) {
      const margin = Math.max(ROAD_SHOULDER, road.width / 2) + r + 6
      const xs = Math.abs(x) + margin > size / 2 ? [x, x - Math.sign(x) * size] : [x]
      const zs = Math.abs(z) + margin > size / 2 ? [z, z - Math.sign(z) * size] : [z]
      for (const px of xs) for (const pz of zs) {
        if (distanceToPolylineCapped(road.points, road.closed, px, pz, margin) < margin) return false
      }
    }
    if (data.layout.spawns.some(p => distance(x, z, p) < r + frame.pad.keepOut + 15)) return false
    if (distance(x, z, frame.inlet) < r + 28 || nearCavern(data, x, z, r + 30)) return false
    if (homes.some(h => distance(x, z, h.home) < h.home.radius + h.reach + r + 4)) return false
    if (data.caves?.some(c => distance(x, z, c) < c.clearRadius + r + 8)) return false
    if (data.arches?.some(a => distance(x, z, a) < a.halfSpan + a.pierRadius + r + 12)) return false
    if (data.spaceBases?.some(b => distance(x, z, b) < Math.max(b.footprintRadius, b.gradeRadius ?? 0) + r + 12)) return false
    if (data.monument && distance(x, z, data.monument) < data.monument.radius + r + 16) return false
    return true
  }

  // Central differences across a buttress width suppress single-cell noise.
  // A hollow between shoulders scores higher than an isolated spike.
  function survey(x: number, z: number): Site | undefined {
    const dx = height(x - 18, z) - height(x + 18, z)
    const dz = height(x, z - 18) - height(x, z + 18)
    const rise = Math.hypot(dx, dz)
    if (rise < 38) return
    const nx = dx / rise, nz = dz / rise
    const shoulder = (height(x + nz * 30, z - nx * 30) + height(x - nz * 30, z + nx * 30)) / 2
    const hollow = Math.max(-25, Math.min(25, shoulder - height(x, z)))
    const reach = Math.max(0, 1 - distance(x, z, origin) / 480)
    const shore = lakes.some(l => distance(x, z, l) < l.radius + 120)
    return { x, z, nx, nz, score: Math.min(145, rise) + hollow * 0.45 + reach * 180 + (shore ? 74 : 0) }
  }

  const sites: Site[] = []
  for (let z = -size / 2; z < size / 2; z += 16) {
    for (let x = -size / 2; x < size / 2; x += 16) {
      const site = survey(x, z)
      if (site) sites.push(site)
    }
  }
  sites.sort((a, b) => b.score - a.score)

  function place(site: Site, step: number): boolean {
    const { x, z, nx, nz } = site
    const bits = hash2(x, z, seed)
    const sx = 30 + (bits & 7) - step * 2
    const sz = sx * 0.68
    const radius = sx * 1.13
    if (out.some(o => distance(x, z, o) < (o.radius + radius) * (step ? 0.38 : 0.88))) return false
    if (!clear(x, z, radius)) return false
    const footMinY = height(x + nx * sz, z + nz * sz)
    const footMaxY = height(x - nx * sz, z - nz * sz)
    if (footMinY < 3 || footMaxY < footMinY + 30) return false
    if (lakes.some(l => distance(x, z, l) < l.radius + radius && footMinY < l.elevation + 2)) return false
    const y = footMinY + (footMaxY - footMinY) * 0.18
    const sy = footMaxY - y + 12 + ((bits >>> 4) & 15) - step * 5
    seat({ x, y, z, sx, sy, sz, yaw: Math.atan2(nx, nz), pitch: 0, roll: 0,
      archetype: step === 0 ? 0 : step === 1 ? 1 : 3, radius, solid: true,
      footMinY, footMaxY, skirtBottomY: y - 0.75 * sy, topY: y + sy })
    return true
  }

  for (const site of sites) {
    if (out.length >= MAX_PIECES - 15) break
    const start = out.length
    if (!place(site, 0)) continue
    for (const side of [-1, 1]) {
      let last = site
      for (let step = 1; step <= 2; step++) {
        const x = wrapCoord(last.x + last.nz * side * 33, size)
        const z = wrapCoord(last.z - last.nx * side * 33, size)
        const next = survey(x, z)
        if (!next || next.nx * last.nx + next.nz * last.nz < 0.52 || !place(next, step)) break
        last = next
      }
    }
    // A solitary extrusion reads as a pillar. Give a nearby contour the slot.
    if (out.length === start + 1) out.pop()
  }
  // Meadow outcrops (#1033): the hillside anchors no wall took, each seated as a bedrock knob. Every
  // Alpine world with outcrops gets the knob, old links and saves too (the owner, 24 December 2026,
  // #1054: better terrain reaches every world), so there is no setting and no old seat to keep.
  // The revision 1 basin world seated its own above.
  for (const it of anchors) {
    if (out.length >= MAX_PIECES) break
    if (it.archetype < 2 || out.some(o => distance(it.x, it.z, o) < it.radius + o.radius)) continue
    out.push(seatKnob(sampler, it))
  }
  return { standing: out.filter(visible), planned: out }
}
