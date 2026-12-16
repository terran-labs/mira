/**
 * The craft classes (#630). Each builder draws its form, proportions and lights from the
 * seed and writes metres into a `CraftMeshes`. Pure TypeScript: this module and everything it
 * imports (the mesh core, the craft types and the architecture's seeded grammar) load without
 * three.js or the physics engine.
 *
 * Conventions: +Y is up, +X is the nose for craft that have one, the origin sits roughly at
 * the hull's centre (the build step recentres on the bounding box).
 */
import { range, rangeInt } from '../../architecture/grammar'
import { CRAFT_TRIANGLE_BUDGET, type CraftClassId, type CraftLight, type Vec3 } from './types'
import {
  CraftMeshes, lathe, resampleProfile, splineProfile, turnUpToNose,
  type ProfilePoint, type V3,
} from './mesh'
import { TAU, annulus, outerTube, sculptedHull } from './sculpture'

export type Rng = () => number

/** Detail per level: ring segments, profile rows, tube sides. */
export interface Detail { seg: number; rows: number; tube: number; level: 0 | 1 | 2 }
export const DETAIL: readonly Detail[] = [
  { seg: 96, rows: 64, tube: 10, level: 0 },
  { seg: 36, rows: 22, tube: 6, level: 1 },
  { seg: 14, rows: 9, tube: 4, level: 2 },
]

/** What a soft veil belonging to the form looks like; drawn by the build step. */
export type VeilSpec =
  | { kind: 'aura'; centre: V3; radii: V3; colour: V3 }
  | { kind: 'disc'; centre: V3; radius: number; normal: V3; colour: V3 }
  | { kind: 'cloud'; centre: V3; radius: number; height: number; count: number; colour: V3 }

export interface ClassResult {
  variant: string
  lights: CraftLight[]
  /** Underside emitter, if the class has an opinion; else the bottom centre is used. */
  emitter?: { position: Vec3; normal: Vec3; radius: number }
  veils: VeilSpec[]
  glowColour: V3
  /** Parts with slow motion of their own, read by `Craft.update`. */
  spin?: { role: 'hull' | 'trim'; axis: V3; rate: number }
  /** Glow vertices that belong to each light (orbs): light index, first and end vertex. */
  lightBodies?: [number, number, number][]
  /** A second arrangement of the lights for `Craft.setFormation` (formations only). */
  formationB?: V3[]
}

export type ClassBuilder = (m: CraftMeshes, rng: Rng, form: string, S: number, d: Detail) => ClassResult

/** Light colours, linear RGB. Warm white leads; Mira's own gold is among them. */
const LIGHTS: Record<string, V3> = {
  white: [1, 0.9, 0.76], amber: [1, 0.52, 0.16], red: [1, 0.1, 0.06], ice: [0.55, 0.82, 1],
  green: [0.36, 1, 0.55], violet: [0.72, 0.46, 1], gold: [1, 0.74, 0.36], teal: [0.25, 1, 0.86],
}
const LIGHT_NAMES = Object.keys(LIGHTS)
export function pick<T>(rng: Rng, list: readonly T[]): T { return list[Math.floor(rng() * list.length) % list.length] }
function lightColour(rng: Rng, bias?: string): V3 {
  return LIGHTS[bias && rng() < 0.55 ? bias : pick(rng, LIGHT_NAMES)]
}
function light(position: V3, colour: V3, size: number, kind: CraftLight['kind'], phase: number): CraftLight {
  return { position, colour, size, kind, phase }
}

/** The plasma body has a pinched waist and two offset crests. Its anchor stays at its centre. */
function plasma(m: CraftMeshes, centre: V3, radius: number, rows: number, seg: number, phase: number): void {
  m.ringGrid('glow', Array.from({ length: rows + 1 }, (_, i) => {
    const theta = Math.PI * i / rows
    const sin = i === 0 || i === rows ? 0 : Math.sin(theta)
    const y = Math.cos(theta)
    return Array.from({ length: seg }, (_, j): V3 => {
      const a = -TAU * j / seg
      const twist = 2 * a + y * 2.5 + phase
      const waist = 1 - 0.23 * Math.exp(-10 * (y + 0.11) ** 2)
      const r = radius * sin * (waist + 0.12 * sin * Math.cos(twist))
      return [centre[0] + r * Math.cos(a), centre[1] + 1.07 * radius * y, centre[2] + r * Math.sin(a)]
    })
  }))
}

/** Triangles in a plasma body (the two rows at the poles lose one triangle per segment). */
const sphereTriangles = (rows: number, seg: number) => 2 * seg * (rows - 1)

/**
 * Sphere detail for `count` orbs that together stay inside this level's triangle budget, by
 * construction: the near detail, coarsened only as far as the budget needs.
 */
function orbDetail(count: number, d: Detail): { rows: number; seg: number } {
  const share = (CRAFT_TRIANGLE_BUDGET[d.level] * 0.9) / Math.max(1, count)
  let seg = Math.max(10, d.seg >> 1), rows = Math.max(6, d.rows >> 1)
  while (sphereTriangles(rows, seg) > share && seg > 6) { seg -= 2; rows = Math.max(3, Math.round(seg * 0.6)) }
  return { rows, seg }
}

/** A thin glowing band hugging a lathe hull at radius r and height y. */
function glowBand(m: CraftMeshes, r: number, y: number, h: number, d: Detail) {
  const t = h * 0.5
  lathe(m, 'glow', [
    { r: r - t * 0.2, y: y + t }, { r: r + t * 0.35, y: y + t * 0.5 }, { r: r + t * 0.45, y },
    { r: r + t * 0.35, y: y - t * 0.5 }, { r: r - t * 0.2, y: y - t },
  ], d.seg)
}

// ---------------------------------------------------------------------------------------
// Orbs and formations: light with no hull.

const orb: ClassBuilder = (m, rng, form, S, d) => {
  const colour = lightColour(rng, pick(rng, ['white', 'amber', 'red', 'gold']))
  const lights: CraftLight[] = []
  const lightBodies: [number, number, number][] = []
  let detail = orbDetail(1, d)
  const add = (c: V3, r: number, phase: number, col = colour) => {
    const start = m.parts.glow.positions.length / 3
    plasma(m, c, r, detail.rows, detail.seg, TAU * phase)
    lightBodies.push([lights.length, start, m.parts.glow.positions.length / 3])
    lights.push(light(c, col, r, 'orb', phase))
  }
  let variant = 'Single orb'
  if (form === 'single') {
    // Some orbs carry faint satellites close in.
    const sats = rng() < 0.4 ? rangeInt(rng, 1, 3) : 0
    detail = orbDetail(1 + sats, d)
    add([0, 0, 0], S / 2, rng())
    for (let i = 0; i < sats; i++) {
      const a = rng() * Math.PI * 2
      add([Math.cos(a) * S * 0.9, range(rng, -0.3, 0.3) * S, Math.sin(a) * S * 0.9], S * range(rng, 0.06, 0.12), rng())
    }
    if (sats) variant = 'Orb with satellites'
  } else if (form === 'pair') {
    variant = 'Paired orbs'
    detail = orbDetail(2, d)
    const r = S * range(rng, 0.12, 0.2)
    const gap = S / 2 - r
    const tilt = range(rng, -0.25, 0.25)
    add([gap, gap * tilt, 0], r, 0)
    add([-gap, -gap * tilt, 0], r * range(rng, 0.7, 1), 0.5, rng() < 0.3 ? lightColour(rng) : colour)
  } else {
    const shape = pick(rng, ['line', 'V', 'arc', 'ring', 'irregular'] as const)
    variant = { line: 'Lights in a line', V: 'V of lights', arc: 'Arc of lights', ring: 'Ring of lights', irregular: 'Loose cluster of lights' }[shape]
    const n = rangeInt(rng, shape === 'ring' ? 5 : 3, shape === 'irregular' ? 7 : 9)
    detail = orbDetail(n, d)
    const r = S * range(rng, 0.015, 0.035)
    const half = S / 2 - r
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0 : i / (n - 1) * 2 - 1
      let c: V3
      if (shape === 'line') c = [t * half, 0, 0]
      else if (shape === 'V') c = [-Math.abs(t) * half * 0.6 + half * 0.3, 0, t * half]
      else if (shape === 'arc') c = [Math.cos(t * 1.1) * half - half * 0.5, 0, Math.sin(t * 1.1) * half]
      else if (shape === 'ring') { const a = (i / n) * Math.PI * 2; c = [Math.cos(a) * half, 0, Math.sin(a) * half] }
      else c = [range(rng, -1, 1) * half, range(rng, -0.15, 0.15) * half, range(rng, -1, 1) * half]
      add(c, r * range(rng, 0.8, 1.2), shape === 'line' ? i / n : rng())
    }
    // The pattern the formation rearranges into: another shape of the same span.
    const other = pick(rng, (['line', 'V', 'arc', 'ring'] as const).filter(x => x !== shape))
    const formationB: V3[] = lights.map((_, i) => {
      const t = n === 1 ? 0 : i / (n - 1) * 2 - 1
      if (other === 'line') return [t * half, 0, 0]
      if (other === 'V') return [-Math.abs(t) * half * 0.6 + half * 0.3, 0, t * half]
      if (other === 'arc') return [Math.cos(t * 1.1) * half - half * 0.5, 0, Math.sin(t * 1.1) * half]
      const a = (i / n) * Math.PI * 2
      return [Math.cos(a) * half, 0, Math.sin(a) * half]
    })
    return { variant, lights, veils: [], glowColour: colour, lightBodies, formationB }
  }
  return { variant, lights, veils: [], glowColour: colour, lightBodies }
}

// ---------------------------------------------------------------------------------------
// Saucers and discs: lathes with creases where the design wants an edge.

type DiscProfile = readonly (readonly [number, number])[]
const SAUCER_PROFILES: Record<string, DiscProfile> = {
  lenticular: [[0, 0.54], [0.3, 0.53], [0.56, 0.37], [0.84, 0.15], [0.99, 0.04], [1, -0.02], [0.92, -0.18], [0.63, -0.58], [0.36, -0.70], [0.23, -0.54], [0, -0.51]],
  domed: [[0, 1.4], [0.22, 1.31], [0.39, 0.82], [0.45, 0.45], [0.72, 0.25], [0.95, 0.08], [1, -0.02], [0.93, -0.23], [0.52, -0.57], [0.28, -0.65], [0, -0.49]],
  bell: [[0, 1.9], [0.26, 1.78], [0.43, 1.36], [0.51, 0.81], [0.70, 0.32], [0.96, 0.16], [1, 0.02], [0.94, -0.22], [0.69, -0.30], [0.42, -0.19], [0.32, -0.06], [0, -0.08]],
  flanged: [[0, 0.80], [0.29, 0.75], [0.41, 0.40], [0.46, 0.18], [0.77, 0.10], [0.97, 0.13], [1, 0], [0.96, -0.18], [0.56, -0.30], [0.37, -0.58], [0.26, -0.72], [0, -0.59]],
  temple: [[0, 1.57], [0.10, 1.39], [0.25, 1.15], [0.32, 0.81], [0.29, 0.51], [0.39, 0.33], [0.73, 0.24], [0.96, 0.15], [1, 0], [0.89, -0.28], [0.52, -0.49], [0.28, -0.61], [0, -0.46]],
}

const saucer: ClassBuilder = (m, rng, form, S, d) => {
  const R = S / 2, H = R * range(rng, 0.14, 0.23), phase = rng() * TAU
  const formProfile = SAUCER_PROFILES[form] ?? SAUCER_PROFILES.temple
  const glowColour = lightColour(rng, 'ice')
  const ribs = form === 'temple' ? 8 : form === 'bell' ? 6 : 3
  const bell = form === 'bell'
  sculptedHull(m, 'hull', formProfile, R, H, d.rows, d.seg, (p, a) => {
    const flutes = Math.cos(ribs * a + phase + p.r * 1.8)
    const span = p.r * p.r
    const sill = bell ? 0.062 : 0.026
    return [p.r * (1 + sill * span * flutes), p.y + span * (0.08 * flutes + 0.08 * Math.cos(3 * a + phase))]
  })
  const wellR = R * (bell ? 0.36 : 0.28), floor = H * formProfile[formProfile.length - 1][1]
  const leads = bell ? 6 : 3
  const lights: CraftLight[] = []
  // One recessed lamp assembly. The crown, lip, sill and lamp have different scales.
  glowBand(m, wellR * 0.60, floor - H * 0.09, H * 0.13, d)
  const rimLights = leads * 2
  for (let i = 0; i < rimLights; i++) {
    const a = phase + TAU * i / rimLights + (i % 2) * 0.075
    lights.push(light([R * 0.91 * Math.cos(a), -H * 0.27, R * 0.91 * Math.sin(a)], glowColour, R * 0.008, 'running', i / rimLights))
  }
  lights.push(light([0, floor - H * 0.08, 0], glowColour, R * 0.035, 'core', 0))
  const variants: Record<string, string> = { lenticular: 'Lenticular disc', domed: 'Domed saucer', bell: 'Bell', flanged: 'Flanged hub', temple: 'Temple saucer' }
  const variant = variants[form] ?? 'Temple saucer'
  return { variant, lights, glowColour, veils: [], emitter: { position: [0, floor - H * 0.10, 0], normal: [0, -1, 0], radius: wellR } }
}

// The lens is split at the edge. Both curved shells turn back towards the core across the gap.
const lens: ClassBuilder = (m, rng, _form, S, d) => {
  const R = S / 2, H = R * range(rng, 0.15, 0.23), eccentricity = range(rng, 0.76, 0.89)
  const phase = rng() * TAU
  const glowColour = lightColour(rng, 'ice')
  const upper: DiscProfile = [[0, 1.24], [0.17, 1.17], [0.43, 0.84], [0.73, 0.60], [0.95, 0.33], [1, 0.19], [0.98, 0.10], [0.82, 0.09], [0.49, 0.21], [0, 0.27]]
  const lower: DiscProfile = [[0, -0.22], [0.42, -0.24], [0.71, -0.12], [0.89, -0.17], [0.96, -0.24], [0.91, -0.42], [0.64, -0.67], [0.31, -0.99], [0.13, -1.18], [0, -1.20]]
  for (const profile of [upper, lower]) {
    sculptedHull(m, 'hull', profile, R, H, Math.max(6, d.rows >> 1), d.seg, (p, a) => {
      const outline = 1 + 0.04 * Math.cos(3 * a + phase)
      const oval = 1 - (1 - eccentricity) * Math.sin(a) ** 2
      return [p.r * outline * oval, p.y + 0.10 * p.r * Math.sin(a + phase)]
    })
  }
  const throat = R * 0.43
  const band: DiscProfile = [[0.86, 0.08], [1, 0.06], [1, -0.09], [0.86, -0.12]]
  annulus(m, 'glow', band, Math.max(12, d.seg >> 1), (r, y, a) => [r * throat * Math.cos(a), H * y, r * throat * Math.sin(a)])
  return {
    variant: 'Lens with halo',
    lights: [light([0, 0, 0], glowColour, R * 0.045, 'core', rng())],
    veils: [{ kind: 'aura', centre: [0, 0, 0], radii: [R * 1.32, H * 2.8, R * 1.32], colour: glowColour }],
    glowColour,
    emitter: { position: [0, -H * 1.20, 0], normal: [0, -1, 0], radius: R * 0.22 },
  }
}

// ---------------------------------------------------------------------------------------
// Pyramids and faceted solids. Facets are the design: flat faces, rounded machined edges.

const pyramid: ClassBuilder = (m, rng, form, S, d) => {
  const glowColour = lightColour(rng, pick(rng, ['gold', 'ice', 'green']))
  const bevel = range(rng, 0.025, 0.06)
  const inverted = rng() < 0.3
  const lights: CraftLight[] = []
  const edges: [V3, V3][] = []
  let verts: V3[] = []
  let faces: number[][] = []
  let variant = ''
  const B = S / 2
  if (form === 'stepped') {
    variant = 'Stepped pyramid'
    const tiers = rangeInt(rng, 3, d.level === 2 ? 3 : 6)
    const H = S * range(rng, 0.35, 0.6)
    for (let k = 0; k < tiers; k++) {
      const w = B * (1 - (k / tiers) * 0.85), y0 = -H / 2 + (H * k) / tiers, y1 = y0 + H / tiers * 0.96
      box(m, [w, y0, w], [-w, y1, -w], bevel * 0.5, inverted)
      if (k === tiers - 1) lights.push(light([0, inverted ? -y1 : y1, 0], glowColour, B * 0.05, 'core', 0))
    }
    // The stack spans -H/2 to H/2 either way up, so its underside is always at -H/2.
    return { variant: inverted ? 'Inverted stepped pyramid' : variant, lights, glowColour, veils: [], emitter: { position: [0, -H / 2, 0], normal: [0, -1, 0], radius: inverted ? B * 0.15 : B * 0.3 } }
  }
  const sides = form === 'tetrahedron' ? 3 : 4
  const H = form === 'tetrahedron' ? S * range(rng, 0.7, 0.95) : S * range(rng, 0.45, 0.85)
  const base: V3[] = []
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2 + (sides === 4 ? Math.PI / 4 : Math.PI / 2)
    base.push([Math.cos(a) * B, -H / 2, Math.sin(a) * B])
  }
  const apex: V3 = [0, H / 2, 0]
  if (form === 'bipyramid') {
    variant = 'Bipyramid'
    const low: V3 = [0, -H / 2 - H * range(rng, 0.3, 0.8), 0]
    for (const v of base) v[1] = 0
    apex[1] = H * 0.55
    verts = [...base, apex, low]
    for (let k = 0; k < sides; k++) {
      faces.push([sides, (k + 1) % sides, k])
      faces.push([sides + 1, k, (k + 1) % sides])
    }
  } else {
    variant = sides === 3 ? 'Tetrahedron' : 'Square pyramid'
    verts = [...base, apex]
    for (let k = 0; k < sides; k++) faces.push([sides, (k + 1) % sides, k])
    faces.push(base.map((_, k) => k))
  }
  for (const f of faces) for (let k = 0; k < f.length; k++) {
    const a = f[k], b = f[(k + 1) % f.length]
    if (a < b) edges.push([verts[a], verts[b]])
  }
  const flip = (p: V3): V3 => inverted ? [p[0], -p[1], -p[2]] : p
  m.bevelledSolid('hull', verts, faces, bevel, flip)
  if (rng() < 0.6 && d.level < 2) for (const [a, b] of edges) m.tube('glow', [flip(a), flip(b)], [S * 0.004, S * 0.004], 4)
  const top = flip(apex)
  lights.push(light(top, glowColour, S * 0.03, 'core', 0))
  for (const v of form === 'bipyramid' ? base : base) lights.push(light(flip(v), glowColour, S * 0.018, 'running', rng()))
  const low = verts.reduce((lo, v) => (flip(v)[1] < lo[1] ? flip(v) : lo), flip(verts[0]))
  return { variant: (inverted ? 'Inverted ' + variant.toLowerCase() : variant), lights, glowColour, veils: [], emitter: { position: [0, low[1], 0], normal: [0, -1, 0], radius: B * 0.25 } }
}

/** An axis-aligned bevelled box between corners a and b. */
function box(m: CraftMeshes, a: V3, b: V3, bevel: number, inverted = false) {
  const [x0, y0, z0] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])]
  const [x1, y1, z1] = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])]
  const v: V3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]
  const f = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]]
  m.bevelledSolid('hull', v, f, bevel, inverted ? p => [p[0], -p[1], -p[2]] : undefined)
}

// ---------------------------------------------------------------------------------------
// Monolith shells: our own family of vast smooth still forms. Lofts of superellipse sections
// that can twist, lean, fold and lie down: a lantern along the horizon, a pair of blades
// leaning together, a twisting column and a folded leaf with a lit seam.

interface Section {
  a: number
  b: number
  e: number
  bend: number
  twist: number
  lean: number
  fold: number
  relief: number
}
interface Station { y: number; s: Section }

function monolithPoint({ y, s }: Station, th: number): V3 {
  const c = Math.cos(th), sn = Math.sin(th)
  const u = Math.sign(c) * Math.abs(c) ** (2 / s.e)
  const x = u * s.a
  const rib = Math.cos(5 * th + s.twist * 2)
  let z = Math.sign(sn) * Math.abs(sn) ** (2 / s.e) * s.b * (1 + s.relief * rib)
  z += s.bend * u * u * s.a
  // A split shoulder rolls back around a longitudinal valley.
  if (sn > 0) z -= s.fold * s.b * Math.exp(-u * u * 11)
  const ct = Math.cos(s.twist), st = Math.sin(s.twist)
  return [x * ct - z * st + s.lean, y, x * st + z * ct]
}

function loftSections(m: CraftMeshes, sections: Station[], seg: number) {
  const rows: V3[][] = []
  for (let i = sections.length - 1; i >= 0; i--) {
    rows.push(Array.from({ length: seg }, (_, j) => monolithPoint(sections[i], -TAU * j / seg)))
  }
  m.ringGrid('hull', rows)
}

const monolith: ClassBuilder = (m, rng, form, S, d) => {
  const glowColour = lightColour(rng, pick(rng, ['gold', 'teal', 'white']))
  if (form === 'lantern') return lantern(m, rng, S, d, glowColour)
  if (form === 'pair') return pair(m, rng, S, d, glowColour)
  const H = S
  const W = H * range(rng, 0.22, 0.38)
  const n = d.rows
  const sections: Station[] = []
  const lights: CraftLight[] = []
  const veils: VeilSpec[] = []
  let variant = ''
  const lean = range(rng, -0.06, 0.06) * H
  const twistTotal = form === 'tide-column' ? range(rng, 0.6, 2.4) * (rng() < 0.5 ? -1 : 1) : range(rng, -0.25, 0.25)
  const bend = form === 'folded-leaf' ? range(rng, 0.15, 0.3) : range(rng, 0, 0.2)
  const e = form === 'tide-column' ? range(rng, 2, 3.2) : 2
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const y = (t - 0.5) * H
    let w: number, thick: number
    if (form === 'tide-column') {
      variant = 'Tide column'
      const waist = 1 - 0.31 * Math.exp(-((t - 0.57) ** 2) * 23)
      w = Math.sin(t * Math.PI) ** 0.34 * waist * (1 + 0.19 * Math.sin(TAU * t))
      thick = 0.49 + 0.16 * t
    } else {
      variant = 'Folded leaf'
      w = Math.sin(t * Math.PI) ** 0.59 * (0.64 + 0.80 * t)
      thick = 0.32 + 0.08 * Math.sin(t * Math.PI)
    }
    if (i === 0 || i === n) w = 0
    const fold = form === 'folded-leaf' ? 0.68 + 0.17 * Math.sin(Math.PI * t) : 0.14 * Math.sin(Math.PI * t)
    sections.push({ y, s: {
      a: W * 0.5 * w, b: W * 0.5 * w * thick, e, bend: bend * w,
      twist: twistTotal * t, lean: lean * (2 * t - 1) + W * 0.13 * Math.sin(TAU * t),
      fold, relief: d.level < 2 ? 0.085 * Math.sin(Math.PI * t) : 0,
    } })
  }
  loftSections(m, sections, d.seg)
  const foldAngle = Math.PI / 2
  if (d.level < 2) {
    // Short interruptions leave dark sections in the seam instead of outlining the hull.
    for (const [start, end] of [[0.16, 0.44], [0.53, 0.82]]) {
      const path: V3[] = [], radii: number[] = []
      for (let k = 0; k <= 8; k++) {
        const t = start + (end - start) * k / 8
        const station = sections[Math.round(t * n)]
        const p = monolithPoint(station, foldAngle)
        p[0] -= Math.sin(station.s.twist) * H * 0.002
        p[2] += Math.cos(station.s.twist) * H * 0.002
        path.push(p)
        radii.push(H * 0.0022 * (0.22 + 0.78 * Math.sin(Math.PI * k / 8)))
      }
      // Mid detail has fewer stations than the full arc. Remove repeated knots from the sweep.
      const distinct = path.map((p, i) => i === 0 || p[1] !== path[i - 1][1])
      outerTube(m, 'glow', path.filter((_, i) => distinct[i]), radii.filter((_, i) => distinct[i]), d.tube)
    }
  }
  const p = monolithPoint(sections[Math.round(n * 0.48)], foldAngle)
  lights.push(light(p, glowColour, H * 0.013, 'core', 0))
  return { variant, lights, glowColour, veils, emitter: { position: [lean * -1, -H / 2, 0], normal: [0, -1, 0], radius: W * 0.2 } }
}

/**
 * The lantern: a long low body lying along the horizon, wider than it is tall, fuller at one
 * end than the other and arched a little along its keel. A slot runs the length of its face
 * and the light inside shows through it, as if the hull were a shade over a lamp.
 */
function lantern(m: CraftMeshes, rng: Rng, S: number, d: Detail, glowColour: V3): ClassResult {
  const L = S
  const tall = L * range(rng, 0.14, 0.2), deep = L * range(rng, 0.12, 0.18)
  const asym = range(rng, 0.35, 0.7) * (rng() < 0.5 ? -1 : 1)
  const arch = L * range(rng, 0.02, 0.06)
  const n = d.rows
  const sections: Station[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    // Lengthwise envelope: rounded ends, one end fuller, the waist never pinched.
    const w = Math.sin(t * Math.PI) ** 0.55 * (1 + asym * (t - 0.5)) * (1 - 0.16 * Math.exp(-((t - 0.40) ** 2) * 34))
    // Built standing up along Y, then turned so Y becomes the length along X:
    // a section's X is the height (its lean lifts the keel into an arch), Z the depth.
    sections.push({ y: (t - 0.5) * L, s: { a: tall * w, b: deep * w, e: 2.3, bend: 0, twist: 0, lean: -arch * Math.sin(t * Math.PI), fold: 0.63 + 0.2 * Math.sin(t * Math.PI), relief: d.level < 2 ? 0.075 : 0 } })
  }
  const start = m.parts.hull.positions.length
  loftSections(m, sections, d.seg)
  turnUpToNose(m, 'hull', start)
  const lights: CraftLight[] = []
  if (d.level < 2) {
    // The lit thread at the back of the slot, and a row of lamps behind the shade.
    const path: V3[] = [], rad: number[] = []
    for (let i = 1; i < n; i += Math.max(1, n >> 4)) {
      const [x, y, z] = monolithPoint(sections[i], Math.PI / 2)
      path.push([y, -x, z + L * 0.002])
      rad.push(tall * 0.023 * Math.sin((i / n) * Math.PI) ** 0.5)
    }
    if (path.length > 1) outerTube(m, 'glow', path, rad, d.tube)
  }
  // Small lamps at the mouth of the slot, just proud of the hull, so their halos sit in front
  // of it as soft points rather than being cut into wedges by the shade around them.
  const lamps = rangeInt(rng, 3, 6)
  for (let k = 0; k < lamps; k++) {
    const t = (k + 0.5) / lamps * 0.8 + 0.1
    const w = Math.sin(t * Math.PI) ** 0.55 * (1 + asym * (t - 0.5)) * (1 - 0.16 * Math.exp(-((t - 0.40) ** 2) * 34))
    lights.push(light([(t - 0.5) * L, arch * Math.sin(t * Math.PI), deep * w * 1.02], glowColour, tall * 0.045, 'core', k / lamps))
  }
  return { variant: 'Lantern', lights, glowColour, veils: [], emitter: { position: [0, -tall + arch, 0], normal: [0, -1, 0], radius: deep * 0.6 } }
}

/**
 * The pair: two tall thin blades of unequal height, standing apart and leaning together so
 * their tips almost meet. A thread of light hangs in the gap between them.
 */
function pair(m: CraftMeshes, rng: Rng, S: number, d: Detail, glowColour: V3): ClassResult {
  const H = S
  const gap = H * range(rng, 0.12, 0.2)
  const W = H * range(rng, 0.12, 0.18)
  const shorter = range(rng, 0.72, 0.9)
  const twist = range(rng, 0.2, 0.6)
  const n = d.rows
  const blades: { side: number; h: number }[] = [{ side: -1, h: H }, { side: 1, h: H * shorter }]
  if (rng() < 0.5) blades.reverse()
  for (const { side, h } of blades) {
    const sections: Station[] = []
    for (let i = 0; i <= n; i++) {
      const t = i / n
      const w = Math.sin(t * Math.PI) ** 0.56 * (1 - 0.22 * t + 0.16 * Math.sin(TAU * t + side))
      // Apart at the foot, leaning in so the tips nearly touch.
      const lean = side * (gap * (1 - 0.82 * t ** 1.4 + 0.26 * Math.sin(Math.PI * t)) + W * 0.14)
      sections.push({ y: -H / 2 + t * h, s: {
        a: W * 0.17 * w, b: W * 0.50 * w, e: 2.45, bend: 0.38,
        twist: side * twist * t, lean, fold: 0.19, relief: 0.065 * Math.sin(t * Math.PI),
      } })
    }
    loftSections(m, sections, d.seg)
  }
  const lights: CraftLight[] = []
  const top = -H / 2 + H * shorter * 0.92
  if (d.level < 2) {
    const pts: V3[] = [], radii: number[] = []
    for (let i = 0; i <= 10; i++) {
      const t = i / 10
      pts.push([W * 0.11 * Math.sin(TAU * t), -H * 0.44 + (top + H * 0.44) * t, W * 0.22 * Math.sin(Math.PI * t)])
      radii.push(H * 0.0022 * Math.sin(Math.PI * t))
    }
    outerTube(m, 'glow', pts, radii, d.tube)
  }
  lights.push(light([0, -H * 0.1, 0], glowColour, H * 0.025, 'core', 0))
  lights.push(light([0, top * 0.8, 0], glowColour, H * 0.015, 'core', 0.5))
  return { variant: 'Pair', lights, glowColour, veils: [], emitter: { position: [0, -H / 2, 0], normal: [0, -1, 0], radius: gap * 0.6 } }
}

// ---------------------------------------------------------------------------------------
// Capsules, cigars and cylinders: lathes about the X axis.

const capsule: ClassBuilder = (m, rng, form, S, d) => {
  const L = S / 2
  const ratio = range(rng, 2.6, 3.8)
  const R = S / (2 * ratio)
  let prof: ProfilePoint[] = []
  if (form === 'tic-tac') {
    const cap = R * range(rng, 0.85, 1)
    const straight = L - cap
    const k = Math.max(6, d.rows >> 2)
    for (let i = 0; i <= k; i++) { const a = (i / k) * Math.PI / 2; prof.push({ r: Math.sin(a) * R, y: straight + Math.cos(a) * cap }) }
    for (let i = 1; i <= Math.max(2, d.rows >> 3); i++) prof.push({ r: R, y: straight - (2 * straight * i) / Math.max(2, d.rows >> 3) })
    for (let i = 1; i <= k; i++) { const a = Math.PI / 2 + (i / k) * Math.PI / 2; prof.push({ r: Math.sin(a) * R, y: -straight + Math.cos(a) * cap }) }
  } else {
    const sharp = range(rng, 0.45, 0.8)
    for (let i = 0; i <= d.rows; i++) { const t = i / d.rows; prof.push({ r: R * Math.sin(t * Math.PI) ** sharp, y: L - 2 * L * t }) }
  }
  lathe(m, 'hull', prof, d.seg, range(rng, 0.92, 1), 'x')
  const glowColour = lightColour(rng, 'white')
  return { variant: form === 'tic-tac' ? 'Capsule' : 'Lozenge', lights: [], glowColour, veils: [], emitter: { position: [0, -R, 0], normal: [0, -1, 0], radius: R * 0.8 } }
}

const cigar: ClassBuilder = (m, rng, form, S, d) => {
  const L = S / 2
  const ratio = range(rng, 4.5, 9)
  const R = S / (2 * ratio)
  const glowColour = lightColour(rng, pick(rng, ['amber', 'white', 'red']))
  let ctrl: ProfilePoint[]
  let variant = ''
  if (form === 'cigar') {
    variant = 'Cigar'
    const nose = range(rng, 0.2, 0.35)
    ctrl = [{ r: 0, y: L }, { r: R * 0.55, y: L * (1 - nose * 0.3) }, { r: R * 0.95, y: L * (1 - nose) }, { r: R, y: 0 }, { r: R * 0.95, y: -L * (1 - nose) }, { r: R * 0.55, y: -L * (1 - nose * 0.3) }, { r: 0, y: -L }]
  } else {
    variant = form === 'banded' ? 'Banded cylinder' : 'Cylinder'
    const round = R * range(rng, 0.12, 0.3)
    ctrl = [{ r: 0, y: L }, { r: R - round, y: L, crease: true }, { r: R, y: L - round, crease: true }, { r: R, y: -L + round, crease: true }, { r: R - round, y: -L, crease: true }, { r: 0, y: -L }]
  }
  const prof = form === 'cigar' ? splineProfile(ctrl, d.rows) : resampleProfile(ctrl, d.rows)
  lathe(m, 'hull', prof, d.seg, 1, 'x')
  const lights: CraftLight[] = []
  if (form === 'banded') {
    const bands = rangeInt(rng, 2, 5)
    // Far off, the bands would cost more than the hull; the window lights carry the look.
    for (let k = 1; k <= (d.level === 2 ? 0 : bands); k++) {
      const x = -L + (2 * L * k) / (bands + 1)
      const start = m.parts.glow.positions.length
      glowBand(m, R, 0, R * 0.08, d)
      // glowBand draws about Y: turn it about Z onto the X axis.
      const p = m.parts.glow.positions, nn = m.parts.glow.normals
      for (let i = start; i < p.length; i += 3) {
        const [px, py] = [p[i], p[i + 1]]; p[i] = py + x; p[i + 1] = -px
        const [nx, ny] = [nn[i], nn[i + 1]]; nn[i] = ny; nn[i + 1] = -nx
      }
    }
  }
  const windows = rng() < 0.55 ? rangeInt(rng, 6, 18) : 0
  for (let i = 0; i < windows; i++) {
    const x = -L * 0.75 + (1.5 * L * i) / Math.max(1, windows - 1)
    for (const side of [-1, 1]) lights.push(light([x, R * 0.15, side * R * 0.99], glowColour, R * 0.08, 'rim', i / windows))
  }
  lights.push(light([L * 0.995, 0, 0], glowColour, R * 0.2, 'core', 0))
  return { variant, lights, glowColour, veils: [], emitter: { position: [0, -R, 0], normal: [0, -1, 0], radius: R * 0.6 } }
}

// ---------------------------------------------------------------------------------------
// Triangles, chevrons and boomerangs: a planform outline lifted into a smooth lens.

/** Round a polygon's corners by Chaikin cutting. */
function chaikin(poly: [number, number][], iterations: number): [number, number][] {
  let p = poly
  for (let it = 0; it < iterations; it++) {
    const q: [number, number][] = []
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length]
      q.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75])
    }
    p = q
  }
  return p
}

/** Distance from c to the outline along direction th (the outline must be star shaped about c). */
function rayToOutline(poly: [number, number][], c: [number, number], th: number): number {
  const dx = Math.cos(th), dz = Math.sin(th)
  let best = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    const ex = b[0] - a[0], ez = b[1] - a[1]
    const den = dx * ez - dz * ex
    if (Math.abs(den) < 1e-12) continue
    const t = ((a[0] - c[0]) * ez - (a[1] - c[1]) * ex) / den
    const u = ((a[0] - c[0]) * dz - (a[1] - c[1]) * dx) / den
    if (t > 0 && u >= 0 && u <= 1) best = Math.max(best, t)
  }
  return best
}

const triangle: ClassBuilder = (m, rng, form, S, d) => {
  const L = S / 2
  let corners: [number, number][]
  let c: [number, number] = [0, 0]
  let variant = ''
  if (form === 'black-triangle') {
    variant = 'Black triangle'
    const sweep = range(rng, 0, 0.35)
    corners = [[L, 0], [-L * 0.5 - sweep * L * 0.3, L * (0.866 - sweep * 0.25)], [-L * 0.5 - sweep * L * 0.3, -L * (0.866 - sweep * 0.25)]]
    c = [-L * 0.05, 0]
  } else {
    const span = L * range(rng, 0.8, 1)
    const back = L * range(rng, 0.55, 0.85)
    const notch = back * range(rng, 0.35, 0.6)
    const chord = L * range(rng, 0.25, 0.4)
    corners = [[L * 0.55, 0], [-back + chord * 0.4, span], [-back, span - chord * 0.3], [-notch, 0], [-back, -span + chord * 0.3], [-back + chord * 0.4, -span]]
    c = [(-notch) * 0.75 + L * 0.55 * 0.25, 0]
    if (form === 'boomerang') {
      variant = 'Boomerang'
      // Bow both edges forward into a crescent.
      corners = corners.flatMap((p, i) => {
        const q = corners[(i + 1) % corners.length]
        const mid: [number, number] = [(p[0] + q[0]) / 2 + L * 0.12, (p[1] + q[1]) / 2]
        return [p, mid]
      })
    } else variant = 'Chevron'
  }
  const poly = chaikin(corners, form === 'black-triangle' ? 3 : 2)
  const seg = d.seg
  const radii: number[] = []
  for (let j = 0; j < seg; j++) radii.push(rayToOutline(poly, c, -(j / seg) * Math.PI * 2))
  const T = S * range(rng, 0.035, 0.07)
  const belly = range(rng, 0.3, 0.55)
  const rows: V3[][] = []
  const k = d.rows >> 1
  const ring = (rho: number, y: number): V3[] => radii.map((r, j) => {
    const th = -(j / seg) * Math.PI * 2
    return [c[0] + Math.cos(th) * r * rho, y, c[1] + Math.sin(th) * r * rho]
  })
  for (let i = 0; i <= k; i++) { const rho = Math.sin((i / k) * Math.PI / 2); rows.push(ring(rho, T * Math.sqrt(Math.max(0, 1 - rho ** 2.2)))) }
  for (let i = k - 1; i >= 0; i--) { const rho = Math.sin((i / k) * Math.PI / 2); rows.push(ring(rho, -T * belly * Math.sqrt(Math.max(0, 1 - rho ** 4)))) }
  m.ringGrid('hull', rows)
  const glowColour = lightColour(rng, 'white')
  const centreColour = lightColour(rng, 'red')
  const lights: CraftLight[] = []
  const under = -T * belly * 0.6
  const tips = form === 'black-triangle' ? corners : [corners[0], corners[1], corners[corners.length - 1]]
  for (const [x, z] of tips) {
    const dx = x - c[0], dz = z - c[1], l = Math.hypot(dx, dz) || 1
    lights.push(light([x - (dx / l) * L * 0.08, under, z - (dz / l) * L * 0.08], glowColour, L * 0.035, 'running', rng()))
  }
  if (form !== 'black-triangle') {
    const edge = rangeInt(rng, 2, 6)
    for (const side of [-1, 1]) for (let i = 1; i <= edge; i++) {
      const f = i / (edge + 1)
      const a = corners[0], b = side > 0 ? corners[1] : corners[corners.length - 1]
      lights.push(light([a[0] + (b[0] - a[0]) * f, under * 0.5, (a[1] + (b[1] - a[1]) * f) * 0.95], glowColour, L * 0.02, 'running', f))
    }
  }
  if (rng() < 0.8) lights.push(light([c[0], -T * belly, c[1]], centreColour, L * 0.06, 'core', 0))
  return { variant, lights, glowColour, veils: [], emitter: { position: [c[0], -T * belly, c[1]], normal: [0, -1, 0], radius: L * 0.15 } }
}

// ---------------------------------------------------------------------------------------
// Jellyfish: a bell lit from inside, trailing tendrils that sway.

const jellyfish: ClassBuilder = (m, rng, _form, S, d) => {
  const R = S * range(rng, 0.22, 0.3), H = R * range(rng, 0.95, 1.3)
  const phase = rng() * TAU
  const glowColour = lightColour(rng, pick(rng, ['violet', 'teal', 'gold']))
  // A hollow canopy. Deep alternating scallops frame the tendril roots.
  sculptedHull(m, 'hull', [[0, 1], [0.26, 0.96], [0.53, 0.78], [0.72, 0.48], [0.96, 0.12], [1, -0.04], [0.93, -0.13], [0.67, 0.01], [0.40, 0.38], [0.24, 0.50], [0, 0.48]],
    R, H, d.rows, d.seg, (p, a) => {
      const scallop = p.r ** 3 * Math.cos(5 * (a - phase) + p.y * 1.8)
      return [p.r * (1 + 0.075 * scallop), p.y + 0.12 * scallop]
    })
  const lights: CraftLight[] = []
  const arms = 5, fine = rangeInt(rng, 3, 5)
  const addTendril = (a: number, root: number, length: number, sweep: number, thick: number, steps: number) => {
    const pts: V3[] = [], radii: number[] = []
    for (let j = 0; j <= steps; j++) {
      const t = j / steps
      const theta = a + sweep * t * t
      const r = R * (root + 0.23 * Math.sin(t * Math.PI) - 0.43 * t * t)
      pts.push([r * Math.cos(theta), H * 0.04 - length * t, r * Math.sin(theta)])
      radii.push(thick * (1 - t) * (0.72 + 0.28 * Math.cos(t * Math.PI)))
    }
    outerTube(m, 'trim', pts, radii, d.tube, true)
  }
  for (let i = 0; i < arms; i++) {
    const a = phase + TAU * i / arms
    addTendril(a, 0.75, S * range(rng, 0.53, 0.70), range(rng, 0.45, 0.75), R * 0.089, [24, 11, 5][d.level])
    lights.push(light([R * 0.56 * Math.cos(a), -H * 0.04, R * 0.56 * Math.sin(a)], glowColour, R * 0.042, 'core', i / arms))
  }
  for (let i = 0; i < fine; i++) {
    const a = phase + TAU * (i + 0.45) / fine
    addTendril(a, 0.53, S * range(rng, 0.32, 0.55), range(rng, -0.55, -0.32), R * 0.028, [20, 8, 3][d.level])
  }
  return { variant: 'Jellyfish', lights, glowColour, veils: [], emitter: { position: [0, 0, 0], normal: [0, -1, 0], radius: R * 0.72 } }
}

// A city-scale canopy. The three bays hold the light sources below the windward shelves.
const cloudship: ClassBuilder = (m, rng, _form, S, d) => {
  const R = S / 2, H = R * range(rng, 0.14, 0.22), phase = rng() * TAU
  const glowColour = lightColour(rng, pick(rng, ['gold', 'amber', 'ice']))
  const bayCount = 3
  sculptedHull(m, 'hull', [[0, 1.28], [0.24, 1.25], [0.43, 0.92], [0.61, 0.52], [0.86, 0.37], [1, 0.17], [0.99, -0.06], [0.84, -0.38], [0.61, -0.93], [0.47, -0.99], [0.29, -0.61], [0, -0.58]],
    R, H, d.rows, d.seg, (p, a) => {
      const bay = Math.cos(bayCount * (a - phase) + 0.9 * p.r)
      return [p.r * (1 + 0.15 * p.r * bay), p.y + 0.22 * p.r * p.r * bay]
    })
  const lights: CraftLight[] = []
  for (let i = 0; i < bayCount; i++) {
    const a = phase + TAU * i / bayCount
    const c: V3 = [R * 0.50 * Math.cos(a), -H * 0.99, R * 0.50 * Math.sin(a)]
    const lens = R * range(rng, 0.045, 0.058)
    if (d.level < 2) {
      annulus(m, 'glow', [[0.65, 0.02], [1, -0.01], [0.94, -0.05], [0.67, -0.04]], d.level === 0 ? 24 : 12,
        (r, y, b) => [c[0] + lens * r * Math.cos(b), c[1] + H * y, c[2] + lens * r * Math.sin(b)])
    }
    lights.push(light(c, glowColour, lens * 0.46, 'core', i / bayCount))
  }
  return {
    variant: 'Cloud ship', lights, glowColour,
    veils: [{ kind: 'cloud', centre: [0, 0, 0], radius: R * 1.22, height: H * 3.3, count: d.level === 0 ? 220 : d.level === 1 ? 90 : 30, colour: glowColour }],
    emitter: { position: [0, -H * 0.61, 0], normal: [0, -1, 0], radius: R * 0.20 },
  }
}

// A rolled aperture rim. The heavy outer lip rises and falls around three long bays.
const RIM: DiscProfile = [[-0.95, 0.32], [-0.72, 0.68], [-0.25, 0.89], [0.40, 0.81], [0.86, 0.47], [1, 0.06],
  [0.89, -0.42], [0.49, -0.73], [-0.15, -0.80], [-0.64, -0.66], [-0.89, -0.39], [-1, -0.10]]
const RIM_FAR: DiscProfile = [[-0.9, 0.34], [-0.31, 0.85], [0.47, 0.79], [1, 0.06], [0.56, -0.70], [-0.24, -0.78], [-0.88, -0.43], [-1, -0.1]]
const corona: ClassBuilder = (m, rng, form, S, d) => {
  const R = S / 2, a = R * range(rng, 0.055, 0.105), h = R * range(rng, 0.07, 0.13)
  const upright = rng() < 0.6
  const tilt = upright ? Math.PI / 2 : 0
  const phase = rng() * TAU
  const normal: V3 = upright ? [0, 0, 1] : [0, 1, 0]
  const radius = R - a * 1.14
  const glowColour = lightColour(rng, pick(rng, ['gold', 'white', 'teal']))
  const point = (r: number, y: number, angle: number, roll: number): V3 => {
    const z = r * Math.sin(angle)
    return [r * Math.cos(angle), Math.cos(roll) * y - Math.sin(roll) * z, Math.sin(roll) * y + Math.cos(roll) * z]
  }
  const rim = (centre: number, width: number, height: number, roll: number, offset: number) => {
    annulus(m, 'hull', d.level === 2 ? RIM_FAR : RIM, d.seg, (r, y, t) => {
      const wave = Math.cos(3 * t + offset)
      return point(centre + width * r * (1 + 0.14 * wave), height * (y * (1 + 0.19 * wave) + 0.31 * Math.sin(3 * t + offset)), t, roll)
    })
  }
  rim(radius, a, h, tilt, phase)
  if (form === 'double-ring') rim(radius * range(rng, 0.56, 0.69), a * 0.49, h * 0.61, tilt + range(rng, 0.48, 0.94), phase + 1.7)
  // The light remains a circle while the hull turns. Its recess stays open around the aperture.
  const lip = radius - a * 1.18
  annulus(m, 'glow', [[-0.02, 0.036], [0.018, 0.06], [0.025, -0.055], [-0.019, -0.031]], d.seg,
    (r, y, t) => point(lip + a * r, h * y, t, tilt))
  return {
    variant: form === 'double-ring' ? 'Double corona' : 'Corona', lights: [], glowColour,
    veils: [{ kind: 'disc', centre: [0, 0, 0], radius: lip, normal, colour: glowColour }],
    spin: { role: 'hull', axis: normal, rate: range(rng, 0.01, 0.04) },
    emitter: { position: upright ? [0, -R, 0] : [0, -h, 0], normal: [0, -1, 0], radius: upright ? a : radius * 0.5 },
  }
}

export const CLASS_BUILDERS = {
  orb, saucer, lens, pyramid, monolith, capsule, triangle, cigar, jellyfish, cloudship, corona,
} satisfies Readonly<Record<Exclude<CraftClassId, 'cube-sphere'>, ClassBuilder>>
