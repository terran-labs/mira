import type { RecipeId } from '../../../shared/recipes'
import { archRng, type ArchPalette, type DomeSpec, type SpaceBasePlan } from './grammar'
import type { BaseDetail, SpaceBaseLod } from './meshBuilder'
import { railheadDetail } from './aresRailhead'

type Point = [number, number, number]
type Builder = Parameters<BaseDetail>[0]
type Garden = {
  name: string
  palette: Partial<ArchPalette>
  bays: number
  twist: number
  // At each height return the radius, elevation and fraction of a bay covered.
  profile: (t: number, side: number, bay: number) => Point
}

const tau = Math.PI * 2
const arch = (t: number) => Math.sin(t * Math.PI)
const gardens: Partial<Record<RecipeId, Garden>> = {
  volcanic: {
    name: 'Ember Kiln',
    palette: { shell: '#553e38', deck: '#b5a699', trim: '#29252c', glow: '#ffac54', accent: '#e28a46', glass: '#6ebfc6' },
    bays: 12, twist: 0.66,
    // The flue opens again above the throat. Staggered fins catch the last light.
    profile: (t, s, i) => [1 - 0.45 * t + 0.08 * Math.sin(t * tau) + 0.21 * t ** 6,
      0.04 + (1.91 + 0.26 * (i % 2) + 0.12 * s) * t, 0.16 + 0.66 * t],
  },
  desert: {
    name: 'House of the Noon Star',
    palette: { shell: '#f6dbad', deck: '#e7d5b7', trim: '#1a5058', accent: '#df9f42', glow: '#ffde86', glass: '#40bfb9' },
    bays: 12, twist: 0,
    profile: (t, s, i) => [1 - 0.81 * t ** 2 + 0.16 * arch(t) ** 2 * t,
      0.04 + 1.51 * t + (0.19 * (i % 2) - 0.21 * Math.abs(s)) * t ** 3, 0.09 + 0.90 * t],
  },
  alpine: {
    name: 'Fir Hall',
    palette: { shell: '#f5ebd5', deck: '#c8c5bb', trim: '#303e46', accent: '#be7948', glass: '#6cbba9', glow: '#ffcc76' },
    bays: 6, twist: 0,
    // Deep folded eaves with an open ridge between adjacent timber frames.
    profile: (t, s) => [1 - 0.92 * t ** 2.4, 0.04 + 1.96 * t - 0.35 * Math.abs(s) * t, 0.14 + 0.80 * Math.sin(1.75 * t) ** 2],
  },
  archipelago: {
    name: 'Trade Wind Gardens',
    palette: { shell: '#fff8e5', deck: '#d4d1bf', trim: '#205560', glow: '#59e7d5', accent: '#d89550', glass: '#49c8c1' },
    bays: 5, twist: -0.92,
    // Asymmetric sail edges leave the sea visible between the membranes.
    profile: (t, s, i) => [1 - 0.64 * t ** 2 + 0.11 * s * arch(t) ** 2,
      0.04 + t * (1.83 + 0.33 * Math.cos(i * tau / 5) + 0.39 * s * t), 0.10 + 0.55 * arch(0.78 * t) ** 2],
  },
  ice: {
    name: 'Prism Observatory',
    palette: { shell: '#ebf8ff', deck: '#bdcbd9', trim: '#293d61', accent: '#5b81bc', glow: '#8beeff', glass: '#84b5ff' },
    bays: 9, twist: 0.16,
    profile: (t, s, i) => [1 - t * t * (0.36 + 0.22 * Math.abs(s)),
      0.04 + t * (2.00 + 0.58 * Math.cos(i * tau / 9)) - 0.33 * t ** 3 * Math.abs(s), 0.21 + 0.60 * arch(t) - 0.16 * t],
  },
  moon: {
    name: 'Small Orrery',
    palette: { shell: '#f2f0e9', deck: '#bcbfc7', trim: '#343448', accent: '#cb9349', glow: '#ffe3a3', glass: '#8f9bdf' },
    bays: 4, twist: 0.34,
    profile: t => [1 - 0.89 * t ** 2, 0.04 + 1.42 * t, 0.11 + 0.32 * t ** 3],
  },
  ares: {
    name: 'Dust Devil Vanes',
    palette: { shell: '#e9dccb', deck: '#c9b8a4', trim: '#5a2f24', accent: '#c2603a', glow: '#8fd4ff', glass: '#7fd0d8' },
    bays: 8, twist: 1.55,
    // Narrow blades wind up to a point well above the glass, as a dust devil does.
    profile: (t, s, i) => [1 - 0.66 * t ** 1.6, 0.04 + t * (2.18 + 0.22 * (i % 2)) - 0.08 * Math.abs(s) * t, 0.36 - 0.27 * t],
  },
  swamp: {
    name: 'Lantern Fen',
    palette: { shell: '#37696b', deck: '#a6bdb6', trim: '#202d40', accent: '#b093cc', glow: '#4bffce', glass: '#65d7b7' },
    bays: 7, twist: 1.18,
    profile: (t, s, i) => [1 - 0.77 * t ** 2 + 0.15 * t ** 5,
      0.04 + t * (1.92 + 0.35 * Math.sin(i * tau / 7) - 0.12 * s * s), 0.10 + 0.58 * arch(t) ** 2],
  },
  obsidian: {
    name: 'Black Mirror Cloister',
    palette: { shell: '#1d1b25', deck: '#8f8b99', trim: '#0f0e15', accent: '#40395a', glow: '#c77dff', glass: '#7f6ddb' },
    bays: 9, twist: 0.38,
    // Tall volcanic glass blades in three heights. They stay thin so the dome reads between them.
    profile: (t, s, i) => [1 - 0.30 * t ** 3 + 0.03 * s * t,
      0.04 + t * (2.46 - 0.36 * (i % 3)), 0.03 + 0.33 * (1 - t) ** 1.4],
  },
  ares: {
    name: 'Long Sol Greenhouse',
    palette: { shell: '#c9825a', deck: '#cdbba6', trim: '#3a2a26', accent: '#f1e6d2', glow: '#ffc27a', glass: '#7fd0c4' },
    bays: 8, twist: 0,
    // Low regolith shields lean over the glass and stop short of the crown,
    // leaving a round skylight for the mast.
    profile: (t, s, i) => [1 - 0.60 * t ** 1.6, 0.04 + (1.10 + 0.07 * (i % 2)) * t - 0.10 * s * s * t,
      0.88 - 0.34 * t],
  },
}

function orb(m: Builder, [x, cy, z]: Point, size: number, lod: SpaceBaseLod) {
  const slices = lod >= 2 ? 6 : 12
  const rings = slices / 2
  const pole: Point = [x, cy - size, z], top: Point = [x, cy + size, z]
  let last: Point[] = Array(slices).fill(pole)
  for (let k = 1; k <= rings; k++) {
    const a = Math.PI * k / rings
    const row = Array.from({ length: slices }, (_, i): Point => k === rings ? top : [
      x + size * Math.sin(a) * Math.cos(tau * i / slices), cy - size * Math.cos(a),
      z + size * Math.sin(a) * Math.sin(tau * i / slices),
    ])
    for (let i = 0; i < slices; i++) {
      const j = (i + 1) % slices
      m.addQuad('glow', last[i], row[i], row[j], last[j])
    }
    last = row
  }
}

/** Mars: a comms mast through the skylight, a dish turned to the sky and a beacon to steer by. */
function mast(m: Builder, d: DomeSpec, lod: SpaceBaseLod, phase: number) {
  const r = d.radius
  const foot = d.y + r * 0.98, top = d.y + r * 2.15
  m.addCylinder('trim', d.x, foot, d.z, r * 0.035, r * 0.014, top - foot, lod >= 2 ? 5 : 8)
  m.addTorusRing('accent', d.x, foot + r * 0.05, d.z, r * 0.30, r * 0.022, lod === 0 ? 28 : 14, 4)
  // Three stays from the collar ring to the mast keep it a structure, not a pole.
  for (let i = 0; i < 3; i++) {
    const a = phase + i * tau / 3
    m.addBeam('trim', [d.x + r * 0.30 * Math.cos(a), foot + r * 0.05, d.z + r * 0.30 * Math.sin(a)],
      [d.x, d.y + r * 1.72, d.z], r * 0.007)
  }
  // The dish is a shallow bowl on a short yoke, tilted off the mast.
  const yaw = phase * 1.7, tilt = 0.62
  const cx = d.x + r * 0.16 * Math.cos(yaw), cz = d.z + r * 0.16 * Math.sin(yaw), cy = d.y + r * 1.62
  m.addBeam('trim', [d.x, cy - r * 0.05, d.z], [cx, cy, cz], r * 0.014)
  const ux = Math.cos(yaw) * Math.sin(tilt), uy = Math.cos(tilt), uz = Math.sin(yaw) * Math.sin(tilt)
  const sx = -Math.sin(yaw), sz = Math.cos(yaw)
  const tx = uy * sz, ty = uz * sx - ux * sz, tz = -uy * sx
  const ringCount = lod === 0 ? 4 : 2, sides = lod === 0 ? 20 : lod === 1 ? 12 : 8
  const rim = (k: number, i: number): Point => {
    const q = k / ringCount, a = i * tau / sides, w = r * 0.30 * q, h = r * 0.10 * q * q
    return [cx + ux * h + (sx * Math.cos(a) + tx * Math.sin(a)) * w, cy + uy * h + ty * Math.sin(a) * w,
      cz + uz * h + (sz * Math.cos(a) + tz * Math.sin(a)) * w]
  }
  for (let k = 0; k < ringCount; k++) for (let i = 0; i < sides; i++) {
    m.addQuad('accent', rim(k, i), rim(k + 1, i), rim(k + 1, i + 1), rim(k, i + 1))
    m.addQuad('accent', rim(k, i + 1), rim(k + 1, i + 1), rim(k + 1, i), rim(k, i))
  }
  const feed: Point = [cx + ux * r * 0.20, cy + uy * r * 0.20, cz + uz * r * 0.20]
  for (let i = 0; i < 3; i++) m.addBeam('trim', rim(ringCount, Math.round(i * sides / 3)), feed, r * 0.006)
  orb(m, feed, r * 0.022, lod)
  orb(m, [d.x, top + r * 0.035, d.z], r * 0.04, lod)
}

/** Obsidian: two thin rings hang over the blades, the upper one smaller, like a held breath. */
function halo(m: Builder, d: DomeSpec, lod: SpaceBaseLod) {
  const r = d.radius, seg = lod === 0 ? 48 : lod === 1 ? 28 : 14
  m.addTorusRing('glow', d.x, d.y + r * 1.86, d.z, r * 0.56, r * 0.014, seg, 4)
  m.addTorusRing('glow', d.x, d.y + r * 2.22, d.z, r * 0.33, r * 0.011, seg, 4)
  if (lod >= 2) return
  // Hair-thin ties to the three tallest blades, so the rings read as held, not floating.
  for (let i = 0; i < 3; i++) {
    const a = i * tau / 3
    m.addBeam('trim', [d.x + r * 0.56 * Math.cos(a), d.y + r * 1.86, d.z + r * 0.56 * Math.sin(a)],
      [d.x + r * 0.33 * Math.cos(a + 0.5), d.y + r * 2.22, d.z + r * 0.33 * Math.sin(a + 0.5)], r * 0.004)
  }
}

function orrery(m: Builder, d: DomeSpec, lod: SpaceBaseLod, phase: number) {
  const r = d.radius
  const y = d.y + r * 1.46
  m.addTorusRing('accent', d.x, y, d.z, r * 0.11, r * 0.028, 16, 4)
  m.addCylinder('trim', d.x, y, d.z, r * 0.08, r * 0.025, r * 0.58, 8)
  const planet = (at: Point, size: number) => orb(m, at, size, lod)
  const sun: Point = [d.x, y + 0.58 * r, d.z]
  m.addBeam('trim', [d.x - 0.72 * r, sun[1], d.z], [d.x + 0.72 * r, sun[1], d.z], r * 0.016)
  planet(sun, 0.13 * r)
  for (const tilt of [-0.78, 0.78]) {
    const at = (a: number): Point => [d.x + r * 0.72 * Math.cos(a),
      y + r * (0.58 + 0.72 * Math.sin(a) * Math.sin(tilt)), d.z + r * 0.72 * Math.sin(a) * Math.cos(tilt)]
    const count = lod === 0 ? 40 : 24
    for (let i = 0; i < count; i++) m.addBeam('accent', at(i * tau / count), at((i + 1) * tau / count), 0.017 * r)
    planet(at(phase + tilt), r * (tilt > 0 ? 0.06 : 0.085))
  }
}

function shell(m: Builder, d: DomeSpec, garden: Garden, biome: RecipeId, lod: SpaceBaseLod) {
  const r = d.radius
  const phase = archRng(d.biosphere!.seed)() * tau
  const rows = [14, 9, 6, 4][lod]
  const cols = lod === 0 ? 6 : lod === 1 ? 4 : 2
  for (let bay = 0; bay < garden.bays; bay++) {
    const sample = (t: number, s: number): Point => {
      const [radius, height, width] = garden.profile(t, s, bay)
      const angle = phase + (bay + s * width / 2) * tau / garden.bays + garden.twist * t
      // Leave the geodesic frame visible through the openings. All feet land on
      // its existing retaining ring. No column can take space from a driving lane.
      const outer = r * Math.min(1.012, Math.max(radius, Math.sqrt(Math.max(0, 1 - height * height)) + 0.055))
      return [d.x + outer * Math.cos(angle), d.y + height * r, d.z + outer * Math.sin(angle)]
    }
    const grid = Array.from({ length: rows + 1 }, (_, i) =>
      Array.from({ length: cols + 1 }, (_, j) => sample(i / rows, j * 2 / cols - 1)))
    const normals = grid.map((row, i) => row.map((_, j): Point => {
      const a = grid[Math.max(i - 1, 0)][j], b = grid[Math.min(i + 1, rows)][j]
      const c = row[Math.max(j - 1, 0)], e = row[Math.min(j + 1, cols)]
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
      const vx = e[0] - c[0], vy = e[1] - c[1], vz = e[2] - c[2]
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
      const len = Math.hypot(x, y, z) || 1
      return [x / len, y / len, z / len]
    }))
    for (let i = 0; i < rows; i++) {
      const a = grid[i], b = grid[i + 1], na = normals[i], nb = normals[i + 1]
      for (let j = 0; j < cols; j++) {
        const role = biome === 'ice' && j < cols / 2 || (biome === 'volcanic' || biome === 'ares') && bay % 2
          || biome === 'obsidian' && bay % 3 === 1 ? 'accent' : 'shell'
        m.addTri(role, a[j], b[j], b[j + 1], true, [na[j], nb[j], nb[j + 1]])
        m.addTri(role, a[j], b[j + 1], a[j + 1], true, [na[j], nb[j + 1], na[j + 1]])
      }
      if (lod >= 2) continue
      const edge = biome === 'swamp' || biome === 'volcanic' || biome === 'obsidian' ? 'glow' : 'accent'
      m.addBeam(edge, a[0], b[0], r * 0.013)
      if (lod === 0) m.addBeam('trim', a[cols], b[cols], r * 0.009)
      if (biome === 'alpine' || biome === 'desert') m.addBeam('accent', a[cols / 2], b[cols / 2], r * 0.016)
    }
    if (lod <= 1) {
      const end = grid[rows]
      for (let j = 0; j < cols; j++) m.addBeam('glow', end[j], end[j + 1], 0.012 * r)
    }
  }
  if (biome === 'moon') orrery(m, d, lod, phase)
  if (biome === 'ares') mast(m, d, lod, phase)
  if (biome === 'obsidian') halo(m, d, lod)
}

function canShade(plan: SpaceBasePlan, d: DomeSpec) {
  // Satellite observatories already have crossing ribs above their roofs.
  return d.biosphere && !plan.primitives.some(p => p.kind === 'arch' && Math.hypot(p.x - d.x, p.z - d.z) < d.radius)
}

export function gardenView(plan: SpaceBasePlan, biome: RecipeId, aspect: number) {
  const dome = plan.primitives.filter((p): p is DomeSpec => p.kind === 'dome' && !!canShade(plan, p))
    .sort((a, b) => b.radius - a.radius)[0]
  if (!dome) return
  const { x, y, z, radius: r } = dome
  const angle = Math.hypot(x, z) > 1 ? Math.atan2(z, x) + (biome === 'desert' ? -0.48 : 0.52)
    : biome === 'archipelago' ? -1.62 : 1.06
  const distance = r * Math.max(5.1, 4.55 / aspect)
  const centre = biome === 'moon' || biome === 'ice' ? 1.12 : 0.86
  const target: Point = [x, y + r * (centre + (aspect < 1 ? 0.15 : 0)), z]
  const eye: Point = [x + distance * Math.cos(angle), y + r * (biome === 'moon' ? 1.72 : 2.33), z + distance * Math.sin(angle)]
  return { eye, target }
}

export function gardenDesign(biome: RecipeId, source: SpaceBasePlan) {
  const garden = gardens[biome]
  if (!garden) return { plan: source }
  // The Shard Crown keeps its own black glass, seam light and basalt deck under Fire's kiln (#542).
  const own = source.archetype === 'shard-crown'
    ? { trim: source.palette.trim, glow: source.palette.glow, deck: source.palette.deck } : {}
  const plan = { ...source, palette: { ...source.palette, ...garden.palette, ...own } }
  const detail: BaseDetail = (m, base, lod) => {
    if (biome === 'ares') railheadDetail(m, base, lod)
    for (const d of base.primitives) {
      // Mire's beacons stand outside the rail. Fork their footings back
      // into the ring fascia without putting a column in the ramp below.
      if (d.kind === 'spire' && base.archetype === 'mire-spire-atrium' && d.y > 1.5) {
        const ring = base.primitives.find(p => p.kind === 'deck' && p.y === d.y && p.innerRadius)
        if (ring?.kind !== 'deck') continue
        const r = Math.hypot(d.x - ring.x, d.z - ring.z)
        if (r <= ring.radius) continue
        const u = (d.x - ring.x) / r, v = (d.z - ring.z) / r
        const inset = ring.radius - 1
        for (const side of [-1, 1]) {
          const y = d.y - ring.thickness * 0.5
          m.addBeam('trim', [ring.x + u * inset - v * side, y, ring.z + v * inset + u * side],
            [d.x, y, d.z], ring.thickness * 0.45, true)
        }
      }
      if (d.kind !== 'dome' || !canShade(base, d)) continue
      shell(m, d, garden, biome, lod)
    }
  }
  return { plan, detail, name: gardenView(plan, biome, 1) ? garden.name : undefined }
}
