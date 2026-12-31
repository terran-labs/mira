import { pressure, type Crust } from './fireCrust'
import type { TerrainLayout } from './generate'
import type { TerrainSettings } from './settings'
import { hash2, perlin, smoothstep } from './noise'
import { wrapDelta } from './landforms'
import { canyonOffset } from './massifCanyon'

/** Each centre carries a stack of flows. The perpendicular bisectors between
 * centres are the joints. A change of block across a joint opens it to melt.
 * One extra row on each side repeats the same centres across the planet seam. */
function joints(l: TerrainLayout, canyon: number) {
  const n = Math.max(5, Math.round(2 * l.half / (214 + 105 * canyon)))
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
  const canyon = smoothstep(124, 182, s.mesaHeight)
  let plan = plates.get(l)
  if (!plan) plates.set(l, plan = joints(l, canyon))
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
  const step = 1.2 + 18 * canyon
  // Two contacts make three elevations. Breaches in the contacts give
  // the long way up when the direct path is too steep.
  const pass = smoothstep(.44, .14, Math.abs(tilt))
  const run = 7 + canyon * (pass * pass * 24)
  const level = smoothstep(-run, run, (a - Math.min(b, high)) * scale)
    + smoothstep(-run, run, (Math.min(a, b) - high) * scale)
  const fold = pressure(l, s, x, z, mask)
  const top = 8 + step * level + tilt * (1 + 3 * s.cragDensity) + fold
  if (s.dry || s.landlocked) return top
  const distance = Math.abs(left - right) * scale
  const margin = distance - (8 + 5 * canyon + tilt + .2 * chip)
  if (margin > 12 + top * 2.4) return top

  // The lower bench runs out into the lava. Where the scarp is breached
  // a tongue of scree continues up the full bank, providing a way out.
  const beach = 12 + pass * (17 + 12 * canyon)
  // A channel cuts a plane through the folds. Multiplying the full
  // relief by a bank mask carries each bump down to the waterline.
  return Math.min(top, Math.max(0, margin) * (16 + step * level) / beach) + Math.min(0, margin * .42)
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
  const y = 14 + v.height * shoulder * (.44 + ridge)
  return Math.max(y, v.floorHeight * (1 - lip))
}

/** The water mask, summit lake and spawn deck still belong to generate.ts. */
export function fireLand(l: TerrainLayout, s: TerrainSettings, x: number, z: number, dz: number,
  r: number, ux: number, uz: number, roll: number, fine: number, coast: number, bottom: number, mask: Crust) {
  const chip = fine * 2.4 * s.roughness
  const R = l.volcano.radius
  let h = slab(l, s, x, z, roll, chip, mask)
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
  return Math.min(0, bottom) * (1 - edge) + (h + .44 * chip) * edge
}
