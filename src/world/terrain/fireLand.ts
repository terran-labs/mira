import { pressure, type Crust } from './fireCrust'
import type { TerrainData, TerrainLayout } from './generate'
import type { Road } from './roads'
import type { TerrainSettings } from './settings'
import { length2D, hash2, perlin, smoothstep } from './noise'
import { wrapDelta } from './landforms'
import { canyonOffset } from './massifCanyon'

/** Each centre carries a stack of flows. The perpendicular bisectors between
 * centres are the joints. A change of block across a joint opens it to melt.
 * One extra row on each side repeats the same centres across the planet seam. */
function joints(l: TerrainLayout) {
  const n = Math.max(5, Math.round(2 * l.half / 250))
  const pitch = 2 * l.half / n
  const centres = []
  for (let j = -1; j <= n; j++) for (let i = -1; i <= n; i++) {
    const h = hash2((i + n) % n, (j + n) % n, l.seeds.crag)
    centres.push({
      x: (i + .19 + .62 * (h & 1023) / 1023) * pitch - l.half,
      z: (j + .19 + .62 * ((h >>> 10) & 1023) / 1023) * pitch - l.half,
      beds: (h >>> 20) & 3, block: (h >>> 22) & 1,
    })
  }
  return { n, pitch, centres }
}

const plates = new WeakMap<TerrainLayout, ReturnType<typeof joints>>()

function slab(l: TerrainLayout, s: TerrainSettings, x: number, z: number, tilt: number, chip: number, mask: Crust) {
  let plan = plates.get(l)
  if (!plan) plates.set(l, plan = joints(l))
  const { n, pitch, centres } = plan
  const col = Math.max(0, Math.min(n - 1, Math.floor((x + l.half) / pitch)))
  const row = Math.max(0, Math.min(n - 1, Math.floor((z + l.half) / pitch)))
  let left = Infinity, right = Infinity
  let a = Infinity, b = Infinity, c = Infinity, d = Infinity
  for (let j = row; j <= row + 2; j++) {
    const start = j * (n + 2) + col
    for (let i = start; i < start + 3; i++) {
      const p = centres[i], dx = x - p.x, dz = z - p.z
      const dist = dx * dx + dz * dz
      if (p.block) left = Math.min(left, dist)
      else right = Math.min(right, dist)
      if (!p.beds) a = Math.min(a, dist)
      else if (p.beds === 1) b = Math.min(b, dist)
      else if (p.beds === 2) c = Math.min(c, dist)
      else d = Math.min(d, dist)
    }
  }

  // Differences of squared distances are planes. Use the nearest site on
  // either side of each contact, so there is no seam at a three-way joint.
  const scale = .5 / pitch
  const high = Math.min(c, d)
  // Two contacts make three elevations. Breaches in the contacts give
  // the long way up when the direct path is too steep.
  const pass = smoothstep(.44, .14, Math.abs(tilt))
  const run = 7 + pass * pass * 24
  const level = smoothstep(-run, run, (a - Math.min(b, high)) * scale)
    + smoothstep(-run, run, (Math.min(a, b) - high) * scale)
  const fold = pressure(l, s, x, z, mask)
  // Loose cinders settle under a varying fill line on each bench.
  // Follow the exposed relief, including breaks in overlapping folds.
  mask.glass = smoothstep(2.65, 6.15, fold + tilt * 4 + chip * 1.6 + level * .25)
  const top = 8 + 1.2 * level + tilt * 2.8 + fold
  mask.lift = 13 * level
  if (s.dry || s.landlocked) return top
  const distance = Math.abs(left - right) * scale
  const margin = distance - (9 + tilt + .2 * chip)
  if (margin > 12 + (top + mask.lift) * 2.4) return top

  // Leave a continuous strand below the scarp, even under a high table.
  // A driver can climb onto it, turn, and follow it to a breach.
  const strand = Math.min(margin, 8) * .30
  const scarp = Math.max(0, margin - 8) * (.55 + (1 - pass) * 1.55)
  const bed = Math.min(top, strand + scarp)
  mask.lift = Math.min(mask.lift, strand + scarp - bed)
  mask.flatten = Math.max(0, bed - (top - mask.flatten))
  return bed
}

function cone(l: TerrainLayout, x: number, dz: number, r: number, ux: number, uz: number) {
  const v = l.volcano, R = v.radius, rc = v.calderaRadius
  const along = x * v.gentleX + dz * v.gentleZ
  const across = dz * v.gentleX - x * v.gentleZ
  const side = across + canyonOffset(Math.max(0, -along), R, l.seeds.gully)
  const gate = along < 0 ? smoothstep(.2 * rc, .93 * rc, Math.abs(side)) : 1
  // The shoulder follows broad radial folds. Keep the shorter breaks
  // on the rim, where a whole sector of the crater has fallen in.
  const rib = perlin(ux * 1.65, uz * 1.65, l.seeds.ridge)
  const upper = perlin(ux * 1.8, uz * 1.8, l.seeds.rim)
  const radius = R + Math.max(0, along) * .23
  const crest = rc + R * (.077 + .032 * upper)
  const t = Math.max(0, 1 - (Math.max(r, crest) - crest) / (radius - crest))
  const shoulder = t * (.2 + .8 * t)
  const lip = smoothstep(.85 * rc, crest, r)
  const ridge = gate * lip * (.103 + .097 * upper + .061 * rib)
  // Six buttresses split the long slope into planar faces. Measure the
  // distance to each spine in metres so the sides keep a sharp crease.
  const flank = Math.min(Math.abs(across - .23 * along), Math.abs(.46 * across + .89 * along),
    Math.abs(.74 * across - .67 * along))
  const spur = Math.max(0, Math.min((r - crest) * .56, (radius - r) * .2, R * .081) - flank * .69)
  const y = 14 + v.height * shoulder * (.44 + ridge) + spur * gate
  return Math.max(y, v.floorHeight * (1 - lip))
}

/** Carry the high hairpins on spurs of the cone. Without this rock the
 * road grader builds a separate round hill under the outside of the turn.
 * The road is already planned, so its route and elevation stay fixed. */
export function supportFireAscent(data: TerrainData, road: Road) {
  const { volcano: v, summitHeight } = data.layout
  // One buttress per side, reaching from the rim to the highest
  // switchback on that face. The outer slopes run down past the bend.
  for (const sign of [-1, 1]) {
    let bend
    let widest = v.calderaRadius * .48
    for (const p of road.points) {
      if (p.y < .48 * summitHeight) continue
      const across = sign * ((p.z - v.z) * v.gentleX - p.x * v.gentleZ)
      const extent = across * p.y / summitHeight
      if (across > v.calderaRadius && extent > widest) { widest = extent; bend = p }
    }
    if (!bend) continue
    const { cell, resolution: n, heights, size } = data
    const reach = length2D(bend.x, bend.z - v.z)
    const dx = bend.x / reach, dz = (bend.z - v.z) / reach
    const lip = 1.4 * v.calderaRadius
    const grade = (summitHeight * 1.22 - bend.y) / Math.max(cell, reach - lip)
    const radius = Math.min(size / 2, 1.3 * v.radius)
    const lo = Math.ceil((size / 2 - radius) / cell)
    for (let j = 0; j < n; j++) {
      const z = wrapDelta(j * cell - size / 2, v.z, size)
      if (Math.abs(z) > radius) continue
      for (let i = lo; i < n - lo; i++) {
        const x = i * cell - size / 2
        const along = x * dx + z * dz
        if (along <= v.calderaRadius) continue
        const across = Math.abs(z * dx - x * dz)
        const face = bend.y + (reach - Math.max(lip, along)) * grade
        const spine = Math.min(face, bend.y + (reach - along) * 1.37)
        const target = spine - Math.max(.34 * across, 1.43 * across - .17 * v.radius)
        const k = j * n + i
        if (target <= heights[k]) continue
        const feather = smoothstep(v.calderaRadius, lip, along) * smoothstep(radius, radius * .76, Math.max(Math.abs(x), Math.abs(z)))
        heights[k] += (target - heights[k]) * feather
      }
    }
  }
}

/** The water mask, summit lake and spawn deck still belong to generate.ts. */
export function fireLand(l: TerrainLayout, s: TerrainSettings, x: number, z: number, dz: number,
  r: number, ux: number, uz: number, roll: number, fine: number, coast: number, bottom: number, mask: Crust) {
  const chip = fine * 2.4 * s.roughness
  const R = l.volcano.radius
  const bed = slab(l, s, x, z, roll, chip, mask)
  let h = bed
  if (r < 1.3 * R) {
    const rise = cone(l, x, dz, r, ux, uz)
    h = Math.max(h, rise * smoothstep(1.3 * R, R, r))
  }
  for (const p of l.peaks) {
    const dx = wrapDelta(x, p.x, 2 * l.half)
    if (Math.abs(dx) > p.radius) continue
    const dz = wrapDelta(z, p.z, 2 * l.half)
    const t = Math.sqrt(dx * dx + dz * dz) / p.radius
    if (t >= 1) continue
    const rim = .19 + .045 * perlin(dx * .04, dz * .04, p.seed)
    const flank = (1 - Math.max(rim, t)) / (1 - rim)
    const relief = flank * (.65 + .35 * flank) - .19 * smoothstep(rim, 0, t)
    h = Math.max(h, 11 + p.height * relief)
  }
  // Expose the vertical ends of the flows at the shore. Leave a low
  // beach at intervals just as on the inland banks.
  const edge = smoothstep(1.01, .968 - .07 * smoothstep(.42, .2, Math.abs(roll)), coast)
  const strand = Math.max(0, 1.01 - coast)
  mask.lift *= smoothstep(.06, .16, strand) * smoothstep(R * .92, R * 1.34, r) * smoothstep(10, 0, h - bed)
  mask.flatten *= edge * smoothstep(3, 0, h - bed)
  // Extend the strand below sea level. The submerged approach needs
  // the same gentle grade as the visible beach, even on a small cape.
  const shore = Math.min(0, bottom)
  // Keep submerged shoals clear of the flicker band without steepening
  // the exposed sand or changing where the coast crosses sea level.
  const shelf = shore * (.76 + .24 * smoothstep(0, -10, shore))
  // Bring the narrowest shoals clear of the wash before the main rise.
  const beach = Math.min(.46, strand * 32)
  return shelf * (1 - edge) + Math.min((h + .44 * chip) * edge + beach * (1 - edge),
    strand * 36 + Math.max(0, strand - .055) * 530)
}
