import { clamp01, perlin, smoothstep } from './noise'
import type { TerrainLayout, Volcano } from './generate'
import { LOOK_KALRAITH, LOOK_OBSIDIAN } from './regionalGeology'
import type { TerrainSettings } from './settings'
import { canyonOffset } from './massifCanyon'
import { graniteBench } from './alpineGranite'

function length(x: number, z: number): number {
  return Math.sqrt(x * x + z * z)
}

/** Only the breached Fire massif, including saved Obsidian worlds. Mars shares
 * the horseshoe but has a different basin and drainage. */
export function hasGlassCrown(layout: TerrainLayout, settings: TerrainSettings): boolean {
  return layout.massif === 1 && !settings.dry && (settings.look === LOOK_KALRAITH || settings.look === LOOK_OBSIDIAN)
}

export function crownReach(v: Volcano): number {
  return v.calderaRadius + 0.28 * v.radius
}

/** Fractured caldera on the native collision grid. Work in unit directions so
 * each joint runs from the lake out along the flank with no angular seam. */
export function crownHeight(
  layout: TerrainLayout, ux: number, uz: number, r: number, roughness: number, ground: number,
): number {
  const v = layout.volcano, rc = v.calderaRadius, R = v.radius
  const u = ux * v.gentleX + uz * v.gentleZ
  const w = uz * v.gentleX - ux * v.gentleZ
  // Leave daylight over the approach and follow the actual winding overflow.
  const downstream = Math.max(0, -u * r)
  const bank = Math.abs(w * r + canyonOffset(downstream, R, layout.seeds.gully))
  const breach = smoothstep(0, -0.5, u) * smoothstep(0.75 * rc, 0.21 * rc, bank)
  const gate = (1 - breach) * smoothstep(0.85, 0.37, u)
  // Taper into the original flank as the side springs begin. Carrying the
  // full-height fins down to the springs cuts cliffs across their channels.
  const blend = gate * smoothstep(crownReach(v), rc + 0.11 * R, r)
  if (blend === 0) return ground

  const seed = layout.seeds.rim
  const sector = perlin(u * 2.3, w * 2.3, seed)
  const slip = perlin(u * 6, w * 6, seed + 1)
  const run = (r - rc) / R
  // Two joint sets shear past one another. Broad fault blocks set the skyline,
  // narrower dikes continue out beyond the horns into the talus.
  const shear = run * (0.28 + sector * 0.52)
  const a = u - w * shear, b = w + u * shear
  const joint = Math.abs(perlin(a * 4.7, b * 4.7, seed + 2))
  const fin = Math.max(0, 1 - 3.2 * Math.abs(perlin(a * 10, b * 10, seed + 3)))
  const horn = Math.max(0, 1 - 2.1 * joint)
  const crest = 0.115 + 0.086 * sector + 0.045 * slip
  const offset = run - crest
  const spine = clamp01(1 - Math.abs(offset) * (offset < 0 ? 9 : 5))
  const shoulder = clamp01(1 - Math.abs(offset) * (offset < 0 ? 5.6 : 3.1))
  const broken = 0.5 + roughness
  const block = (0.23 + w * 0.075 + sector * 0.17) * shoulder
  const teeth = broken * (0.30 * horn * spine + 0.13 * fin * shoulder)

  // Each block slipped by a different distance. The two exposed treads are
  // several grid cells wide and end in steep scarps above the submerged shore.
  const wall = r / rc + 0.10 * slip + 0.06 * sector
  const shelf = (0.038 + 0.026 * sector) * smoothstep(0.68, 0.79, wall)
    + (0.057 + 0.024 * slip + 0.021 * fin) * smoothstep(0.91, 1.03, wall)
  const face = clamp01((wall - 1.10) * 3.5)
  const ledges = shelf * smoothstep(0.35, 0.13, run)
  const relief = ledges + face * (block + teeth)
  const rock = v.floorHeight + v.height * relief
  return ground + blend * (rock - ground)
}

/** Coordinates follow the seeded ascent flank. Distances scale with the footprint so
 * a small tile keeps both the ridgeline and the pass between its peaks. */
export function massifRelief(layout: TerrainLayout, x: number, dz: number, roughness: number, granite = false, baseY = 0, peaked = false): number {
  const v = layout.volcano
  const u = (x * v.gentleX + dz * v.gentleZ) / v.radius
  const w = (dz * v.gentleX - x * v.gentleZ) / v.radius
  const ue = u > 0 ? u / 1.3 : u
  const edgeSq = ue * ue + w * w
  if (edgeSq >= 1) return 0
  const edge = Math.sqrt(edgeSq)
  const noise = perlin(u * 4, w * 4, layout.seeds.gully)
  const cross = w + 0.09 * noise
  const apron = smoothstep(1, 0.25, edge)
  const c1 = 1 - Math.abs(perlin(u * 11, w * 8, layout.seeds.ridge))
  const c2 = c1 * c1
  const crags = roughness * c2 * c2
  let relief: number
  // How near a peaked summit's edge this is: beds are not cut into the last of it.
  let summit = 0
  if (layout.massif === 1) {
    // Horseshoe around a high basin. The two horns die away at different
    // distances along the drainage axis, leaving the back wall intact.
    const ring = length(u * 0.95, cross * 1.19)
    const lip = v.calderaRadius / v.radius + 0.14 + 0.045 * noise
    const crest = smoothstep(0.35, 0, Math.abs(ring - lip))
    const downstream = u < 0 ? -u * v.radius : 0
    const channel = w + canyonOffset(downstream, v.radius, layout.seeds.gully) / v.radius
    const back = smoothstep(-0.34, -0.02, u + 1.05 * Math.abs(channel) + channel * 0.35)
    relief = 0.44 + crest * back * (0.40 + cross * 0.30 + 0.24 * crags)
    // Talus on both banks follows the same drainage line as the incised bed.
    relief -= 0.22 * smoothstep(0.25, 0.035, Math.abs(channel)) * smoothstep(-0.10, -0.70, u)
  } else if (layout.massif === 2) {
    // Two ridges pinch the saddle. Their long axes diverge down the flanks.
    const high = length((u + 0.11) * 0.92, (cross - 0.33 + 0.23 * u) * 1.65)
    const low = length((u - 0.04) * 1.12, (cross + 0.36 - 0.12 * u) * 1.48)
    if (peaked) {
      // The glaciated range (#1009) stands this mountain at two fifths of its older height on the
      // same footprint, and a dome that broad and that low is a table: 100 m of level snow over a
      // wall, from the air over seed 349433. There each summit is a ridge instead, its two faces
      // straight up to an edge, with the ribs biting into the edge so that its skyline is broken.
      const a = 1 - high / 0.59, b = 1 - low / 0.55
      const crest = Math.max(a > 0 ? a : 0, b > 0 ? 0.72 * b : 0)
      summit = crest
      relief = 0.40 + crest * (0.62 + 0.27 * c2)
    } else {
      const crest = Math.max(smoothstep(0.59, 0, high), 0.72 * smoothstep(0.55, 0, low))
      relief = 0.40 + crest * (0.71 + 0.16 * crags)
    }
  } else {
    // Two unequal tilted shelves with a winding slot between their scarps.
    const slot = cross - 0.18 * perlin(u * 3.8, 0.6, layout.seeds.rim)
    const scarp = smoothstep(0.075, 0.23, Math.abs(slot))
    const ledge = smoothstep(0.88, 0.58, length(u * 0.93, cross * 1.32))
    relief = 0.20 + ledge * scarp * (0.55 + 0.28 * w - 0.16 * u + 0.08 * crags)
  }
  let flank = apron * relief
  if (granite) {
    // Keep the summit basin, spillway and base profile. The existing ascent fan below
    // still grades the driveable side of the massif independently of the exposed cliffs.
    const rim = v.calderaRadius / v.radius
    const basin = smoothstep(rim * 1.1, rim * 1.7, edge)
    const drainage = 1 - smoothstep(-0.13, -0.48, u) * smoothstep(0.16, 0.045, Math.abs(w))
    const exposure = 0.88 * (1 - smoothstep(0.35, 0.7, summit)) * basin * drainage * smoothstep(0.95, 0.72, edge)
    flank = graniteBench(flank, noise + 0.45 * w, exposure, x, baseY + flank * v.height, dz + v.z, layout.half * 2)
  }
  // The arrival flank is a sloping fan. Skip fan/shoulder math outside the fan envelope.
  if (u <= 0.02 || Math.abs(w) >= 0.82) return v.height * flank
  const fan = smoothstep(0.02, 0.26, u) * smoothstep(0.82, 0.49, Math.abs(w))
  const station = u + 0.28 * w * w
  const landing = Math.max(0.25, (v.calderaRadius + 14) / v.radius)
  const slope = Math.min(1, Math.max(0, (1.06 - station) / (1.06 - landing)))
  const shoulder = 0.48 * slope + 0.025 * noise * slope
  return v.height * (flank * (1 - fan) + shoulder * fan * smoothstep(1, 0.90, edge))
}
