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
  CraftMeshes, lathe, onionDomeProfile, resampleProfile, splineProfile, turnUpToNose,
  type ProfilePoint, type V3,
} from './mesh'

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

/** A sphere as a lathe; used by orbs, domes and shells. */
function sphere(m: CraftMeshes, role: 'hull' | 'trim' | 'glow', c: V3, r: number, d: Detail, rows = d.rows >> 1, seg = Math.max(10, d.seg >> 1)) {
  const prof: ProfilePoint[] = []
  for (let i = 0; i <= rows; i++) {
    const a = (i / rows) * Math.PI
    prof.push({ r: Math.sin(a) * r, y: Math.cos(a) * r })
  }
  const start = m.parts[role].positions.length
  lathe(m, role, prof, seg)
  offset(m, role, start, c)
}

/** Triangles a `sphere` of these rings and segments draws (its pole triangles are dropped). */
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

/** Move the vertices a builder just wrote. */
function offset(m: CraftMeshes, role: 'hull' | 'trim' | 'glow', start: number, c: V3) {
  const p = m.parts[role].positions
  for (let i = start; i < p.length; i += 3) { p[i] += c[0]; p[i + 1] += c[1]; p[i + 2] += c[2] }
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
    sphere(m, 'glow', c, r, d, detail.rows, detail.seg)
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

const saucer: ClassBuilder = (m, rng, form, S, d) => {
  const R = S / 2
  const glowColour = lightColour(rng, 'ice')
  let ctrl: ProfilePoint[]
  let variant = ''
  let bottom = 0
  if (form === 'lenticular') {
    variant = 'Lenticular disc'
    const top = R * range(rng, 0.12, 0.24), low = top * range(rng, 0.55, 1)
    ctrl = [{ r: 0, y: top }, { r: R * 0.5, y: top * 0.8 }, { r: R * 0.9, y: top * 0.25 }, { r: R, y: 0, crease: true }, { r: R * 0.9, y: -low * 0.25 }, { r: R * 0.5, y: -low * 0.8 }, { r: 0, y: -low }]
    bottom = -low
  } else if (form === 'domed') {
    variant = 'Domed saucer'
    const t = R * range(rng, 0.07, 0.12), dome = R * range(rng, 0.28, 0.42), dh = dome * range(rng, 0.6, 1)
    ctrl = [{ r: 0, y: t + dh }, { r: dome * 0.7, y: t + dh * 0.72 }, { r: dome, y: t, crease: true }, { r: R * 0.7, y: t * 0.7 }, { r: R, y: 0, crease: true },
      { r: R * 0.8, y: -t * 0.8 }, { r: R * 0.35, y: -t * 1.5 }, { r: 0, y: -t * 1.6 }]
    bottom = -t * 1.6
  } else if (form === 'bell') {
    variant = 'Bell'
    const h = R * range(rng, 0.55, 0.8)
    ctrl = [{ r: 0, y: h }, { r: R * 0.32, y: h * 0.93 }, { r: R * 0.58, y: h * 0.55 }, { r: R * 0.82, y: h * 0.12 }, { r: R, y: 0, crease: true },
      { r: R * 0.92, y: -h * 0.06 }, { r: R * 0.6, y: -h * 0.1 }, { r: 0, y: -h * 0.12 }]
    bottom = -h * 0.12
  } else if (form === 'flanged') {
    variant = 'Flanged hub'
    const hub = R * range(rng, 0.3, 0.45), hh = R * range(rng, 0.18, 0.3), f = R * range(rng, 0.02, 0.04)
    ctrl = [{ r: 0, y: hh }, { r: hub * 0.75, y: hh * 0.9 }, { r: hub, y: f, crease: true }, { r: R * 0.97, y: f * 0.4 }, { r: R, y: 0 }, { r: R * 0.97, y: -f * 0.4, crease: true },
      { r: hub, y: -f }, { r: hub * 0.7, y: -hh * 0.6 }, { r: 0, y: -hh * 0.7 }]
    bottom = -hh * 0.7
  } else {
    // Temple: a lens with an onion cupola, drawn with the architecture system's own profile.
    variant = 'Temple saucer'
    const t = R * range(rng, 0.08, 0.12), dome = R * range(rng, 0.2, 0.3), dh = dome * range(rng, 1.4, 2.0)
    const swell = range(rng, 1.12, 1.24)
    ctrl = []
    for (let i = 10; i >= 1; i--) ctrl.push({ r: dome * onionDomeProfile(i / 10, swell), y: t + dh * (i / 10) })
    ctrl[0].r = 0
    ctrl.push({ r: dome * 0.93, y: t, crease: true }, { r: R * 0.7, y: t * 0.6 }, { r: R, y: 0, crease: true }, { r: R * 0.6, y: -t * 0.9 }, { r: 0, y: -t * 1.1 })
    bottom = -t * 1.1
  }
  lathe(m, 'hull', splineProfile(ctrl, d.rows), d.seg)
  // Underside light ring and rim lights.
  const lights: CraftLight[] = []
  const rimLights = rng() < 0.75 ? rangeInt(rng, 6, 24) : 0
  const rimColour = lightColour(rng, 'white')
  for (let i = 0; i < rimLights; i++) {
    const a = (i / rimLights) * Math.PI * 2
    lights.push(light([Math.cos(a) * R * 1.004, 0, Math.sin(a) * R * 1.004], rimColour, R * 0.025, 'running', i / rimLights))
  }
  const ringR = R * range(rng, 0.25, 0.5)
  if (form !== 'bell') glowBand(m, ringR, bottom * 0.85 + (form === 'lenticular' ? bottom * 0.05 : 0), R * 0.02, d)
  lights.push(light([0, bottom, 0], glowColour, R * 0.12, 'core', 0))
  return { variant, lights, glowColour, veils: [], emitter: { position: [0, bottom, 0], normal: [0, -1, 0], radius: ringR } }
}

// ---------------------------------------------------------------------------------------
// The lens with its own aura (the 2015 "Gimbal" shape).

const lens: ClassBuilder = (m, rng, _form, S, d) => {
  const R = S / 2
  const t = R * range(rng, 0.14, 0.26)
  const bump = R * range(rng, 0.08, 0.16)
  lathe(m, 'hull', splineProfile([
    { r: 0, y: t + bump }, { r: bump * 1.4, y: t + bump * 0.6 }, { r: bump * 2.4, y: t * 0.92 }, { r: R * 0.7, y: t * 0.6 }, { r: R, y: 0 },
    { r: R * 0.7, y: -t * 0.6 }, { r: bump * 2.4, y: -t * 0.92 }, { r: bump * 1.4, y: -t - bump * 0.6 }, { r: 0, y: -t - bump },
  ], d.rows), d.seg, range(rng, 0.92, 1))
  const glowColour = lightColour(rng, pick(rng, ['white', 'ice']))
  return {
    variant: 'Lens with halo',
    lights: [light([0, 0, 0], glowColour, R * 0.2, 'core', rng())],
    veils: [{ kind: 'aura', centre: [0, 0, 0], radii: [R * 1.45, (t + bump) * 2.6, R * 1.45], colour: glowColour }],
    glowColour,
    emitter: { position: [0, -t - bump, 0], normal: [0, -1, 0], radius: bump * 2 },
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

interface Section { a: number; b: number; e: number; bend: number; twist: number; lean: number; fold: number }

function loftSections(m: CraftMeshes, sections: { y: number; s: Section }[], seg: number) {
  const rows: V3[][] = []
  for (let i = sections.length - 1; i >= 0; i--) {
    const { y, s } = sections[i]
    const ring: V3[] = []
    for (let j = 0; j < seg; j++) {
      const th = -(j / seg) * Math.PI * 2
      const c = Math.cos(th), sn = Math.sin(th)
      const px = Math.sign(c) * Math.abs(c) ** (2 / s.e) * s.a
      let pz = Math.sign(sn) * Math.abs(sn) ** (2 / s.e) * s.b
      const u = s.a > 0 ? px / s.a : 0
      pz += s.bend * u * u * s.a
      // A fold presses a long shallow valley into one face: the seam of the folded leaf.
      if (sn > 0) pz -= s.fold * s.b * Math.exp(-u * u * 18)
      const ct = Math.cos(s.twist), st = Math.sin(s.twist)
      ring.push([px * ct - pz * st + s.lean, y, px * st + pz * ct])
    }
    rows.push(ring)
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
  const sections: { y: number; s: Section }[] = []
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
      const waist = 1 - 0.18 * Math.sin(t * Math.PI) ** 2
      w = Math.min(1, Math.sin(t * Math.PI) ** 0.25 * 1.05) * waist
      thick = 0.52
    } else {
      variant = 'Folded leaf'
      w = Math.sin(t * Math.PI) ** 0.6
      thick = 0.3
    }
    w = Math.max(0, w)
    sections.push({ y, s: { a: (W / 2) * w, b: (W / 2) * w * thick, e, bend: bend * w, twist: twistTotal * t, lean: lean * (t - 0.5) * 2, fold: form === 'folded-leaf' ? 0.85 : 0 } })
  }
  loftSections(m, sections, d.seg)
  if (form === 'folded-leaf' && d.level < 2) {
    // A thread of light lies in the bottom of the fold.
    const path: V3[] = [], rad: number[] = []
    for (let i = 2; i <= n - 2; i += Math.max(1, n >> 4)) {
      const { y, s } = sections[i]
      const ct = Math.cos(s.twist), st = Math.sin(s.twist)
      const pz = s.b * (1 - s.fold) + 0.002 * H
      path.push([-pz * st + s.lean, y, pz * ct])
      rad.push(H * 0.0035 * Math.sin((i / n) * Math.PI))
    }
    if (path.length > 1) m.tube('glow', path, rad, d.tube)
    lights.push(light([0, 0, (W / 2) * 0.3 * 0.2], glowColour, H * 0.03, 'core', 0))
  } else if (rng() < 0.5) {
    lights.push(light([sections[n >> 1].s.lean, -H * 0.08, 0], glowColour, H * 0.02, 'core', rng()))
  }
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
  const sections: { y: number; s: Section }[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    // Lengthwise envelope: rounded ends, one end fuller, the waist never pinched.
    const w = Math.sin(t * Math.PI) ** 0.55 * (1 + asym * (t - 0.5))
    // Built standing up along Y, then turned so Y becomes the length along X:
    // a section's X is the height (its lean lifts the keel into an arch), Z the depth.
    sections.push({ y: (t - 0.5) * L, s: { a: tall * w, b: deep * w, e: 2.3, bend: 0, twist: 0, lean: -arch * Math.sin(t * Math.PI), fold: 0.7 } })
  }
  const start = m.parts.hull.positions.length
  loftSections(m, sections, d.seg)
  turnUpToNose(m, 'hull', start)
  const lights: CraftLight[] = []
  if (d.level < 2) {
    // The lit thread at the back of the slot, and a row of lamps behind the shade.
    const path: V3[] = [], rad: number[] = []
    for (let i = 1; i < n; i += Math.max(1, n >> 4)) {
      const { y, s } = sections[i]
      path.push([y, arch * Math.sin((i / n) * Math.PI), s.b * 0.3 + L * 0.002])
      rad.push(tall * 0.05 * Math.sin((i / n) * Math.PI) ** 0.5)
    }
    if (path.length > 1) m.tube('glow', path, rad, d.tube)
  }
  // Small lamps at the mouth of the slot, just proud of the hull, so their halos sit in front
  // of it as soft points rather than being cut into wedges by the shade around them.
  const lamps = rangeInt(rng, 3, 6)
  for (let k = 0; k < lamps; k++) {
    const t = (k + 0.5) / lamps * 0.8 + 0.1
    const w = Math.sin(t * Math.PI) ** 0.55 * (1 + asym * (t - 0.5))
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
    const sections: { y: number; s: Section }[] = []
    for (let i = 0; i <= n; i++) {
      const t = i / n
      const w = Math.sin(t * Math.PI) ** 0.5 * (1 - 0.35 * t)
      // Apart at the foot, leaning in so the tips nearly touch.
      const lean = side * (gap * (1 - 0.82 * t ** 1.4) + W * 0.14)
      sections.push({ y: -H / 2 + t * h, s: { a: W * 0.14 * w, b: (W / 2) * w, e: 2, bend: 0, twist: side * twist * t, lean, fold: 0 } })
    }
    loftSections(m, sections, d.seg)
  }
  const lights: CraftLight[] = []
  const top = -H / 2 + H * shorter * 0.92
  if (d.level < 2) m.tube('glow', [[0, -H / 2 + H * 0.06, 0], [0, (top - H / 2) / 2, 0], [0, top, 0]], [H * 0.002, H * 0.004, H * 0.0015], d.tube)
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
  const R = S * range(rng, 0.22, 0.3)
  const h = R * range(rng, 0.7, 1.1)
  const lip = R * range(rng, 0.05, 0.12)
  lathe(m, 'hull', splineProfile([
    { r: 0, y: h }, { r: R * 0.55, y: h * 0.88 }, { r: R * 0.9, y: h * 0.45 }, { r: R, y: 0, crease: true },
    { r: R - lip, y: -lip * 0.3 }, { r: R * 0.55, y: h * 0.2 }, { r: 0, y: h * 0.32 },
  ], d.rows), d.seg)
  const count = rangeInt(rng, 6, d.level === 2 ? 6 : 14)
  const length = S - h
  const steps = Math.max(4, d.rows >> 1)
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rng() * 0.3
    const r0 = R * range(rng, 0.45, 0.92)
    const len = length * range(rng, 0.55, 1)
    const curl = range(rng, -0.5, 0.5), wob = range(rng, 0.5, 2)
    const path: V3[] = [], rad: number[] = []
    for (let s = 0; s <= steps; s++) {
      const t = s / steps
      const ra = r0 * (1 - t * 0.4) + Math.sin(t * Math.PI * wob) * R * 0.12
      const aa = a + curl * t
      path.push([Math.cos(aa) * ra, -t * len, Math.sin(aa) * ra])
      rad.push(S * 0.008 * (1 - t * 0.85))
    }
    m.tube('trim', path, rad, d.tube, true)
  }
  const glowColour = lightColour(rng, pick(rng, ['violet', 'teal', 'gold']))
  const lights: CraftLight[] = []
  const inner = rangeInt(rng, 3, 6)
  for (let i = 0; i < inner; i++) {
    const a = (i / inner) * Math.PI * 2
    lights.push(light([Math.cos(a) * R * 0.4, h * 0.45, Math.sin(a) * R * 0.4], rng() < 0.5 ? glowColour : lightColour(rng), R * 0.12, 'core', i / inner))
  }
  return { variant: 'Jellyfish', lights, glowColour, veils: [], emitter: { position: [0, 0, 0], normal: [0, -1, 0], radius: R * 0.8 } }
}

// ---------------------------------------------------------------------------------------
// A dark cube held in a clear sphere.

const cubeSphere: ClassBuilder = (m, rng, _form, S, d) => {
  const R = S / 2
  const k = R * range(rng, 0.3, 0.5)
  box(m, [-k, -k, -k], [k, k, k], range(rng, 0.03, 0.08))
  // Tilt the cube to stand on a corner, a third of the time.
  if (rng() < 0.35) {
    const p = m.parts.hull.positions, n = m.parts.hull.normals
    const rx = Math.atan(Math.SQRT1_2), rz = Math.PI / 4
    const rot = (a: number[], i: number) => {
      let [x, y, z] = [a[i], a[i + 1], a[i + 2]]
      ;[x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)]
      ;[y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)]
      a[i] = x; a[i + 1] = y; a[i + 2] = z
    }
    for (let i = 0; i < p.length; i += 3) { rot(p, i); rot(n, i) }
  }
  sphere(m, 'trim', [0, 0, 0], R, d, d.rows >> 1)
  const glowColour = lightColour(rng, 'ice')
  return {
    variant: 'Cube in a sphere', lights: [], glowColour, veils: [],
    spin: { role: 'hull', axis: [0.2, 1, 0.1], rate: range(rng, 0.05, 0.25) * (rng() < 0.5 ? -1 : 1) },
    emitter: { position: [0, -R, 0], normal: [0, -1, 0], radius: k },
  }
}

// ---------------------------------------------------------------------------------------
// The cloud ship: a vast underside whose edges hide in its own lit cloud bank. Fiction.

const cloudship: ClassBuilder = (m, rng, _form, S, d) => {
  const R = S * 0.38
  const t = R * range(rng, 0.06, 0.12)
  const facets = rangeInt(rng, 0, 1) ? 1 : 0.92
  lathe(m, 'hull', splineProfile([
    { r: 0, y: t * 1.6 }, { r: R * 0.6, y: t * 1.2 }, { r: R, y: 0, crease: true }, { r: R * 0.82, y: -t * 0.5 }, { r: R * 0.3, y: -t * 0.8 }, { r: 0, y: -t * 0.85 },
  ], d.rows), d.seg, facets)
  const glowColour = lightColour(rng, pick(rng, ['gold', 'amber', 'ice']))
  const apertures = rangeInt(rng, 3, 9)
  const lights: CraftLight[] = []
  for (let i = 0; i < apertures; i++) {
    const a = (i / apertures) * Math.PI * 2 + rng() * 0.2
    const r = R * range(rng, 0.25, 0.7)
    const c: V3 = [Math.cos(a) * r, -t * 0.72, Math.sin(a) * r]
    // Aperture rims at the near levels; far off, the lights alone mark them.
    if (d.level < 2) {
      const start = m.parts.glow.positions.length
      glowBand(m, R * 0.05, 0, R * 0.01, d.level === 0 ? DETAIL[1] : DETAIL[2])
      offset(m, 'glow', start, c)
    }
    lights.push(light(c, glowColour, R * 0.04, 'core', i / apertures))
  }
  lights.push(light([0, -t * 0.85, 0], glowColour, R * 0.1, 'core', 0))
  return {
    variant: 'Cloud ship', lights, glowColour,
    veils: [{ kind: 'cloud', centre: [0, 0, 0], radius: R * 1.18, height: t * 4, count: d.level === 0 ? 220 : d.level === 1 ? 90 : 30, colour: glowColour }],
    emitter: { position: [0, -t * 0.85, 0], normal: [0, -1, 0], radius: R * 0.2 },
  }
}

// ---------------------------------------------------------------------------------------
// The corona: Mira's own. A vast slow ring whose opening holds a soft light of its own.

function ring(m: CraftMeshes, role: 'hull' | 'glow', R: number, a: number, b: number, e: number, segU: number, segV: number, tilt: number) {
  const rows: V3[][] = []
  for (let i = 0; i < segV; i++) {
    const th = (i / segV) * Math.PI * 2
    const c = Math.cos(th), s = Math.sin(th)
    const px = Math.sign(c) * Math.abs(c) ** (2 / e) * a, py = Math.sign(s) * Math.abs(s) ** (2 / e) * b
    const row: V3[] = []
    for (let j = 0; j < segU; j++) {
      const ph = -(j / segU) * Math.PI * 2
      const x = Math.cos(ph) * (R + px), z = Math.sin(ph) * (R + px)
      // Stand the ring on end about X by `tilt`.
      row.push([x, py * Math.cos(tilt) - z * Math.sin(tilt), py * Math.sin(tilt) + z * Math.cos(tilt)])
    }
    rows.push(row)
  }
  m.ringGrid(role, rows, true, true)
}

const corona: ClassBuilder = (m, rng, form, S, d) => {
  const R = S / 2
  const a = R * range(rng, 0.03, 0.08), b = R * range(rng, 0.06, 0.16)
  const e = range(rng, 2, 3.5)
  const upright = rng() < 0.6
  const tilt = upright ? Math.PI / 2 : 0
  const Rm = R - a
  ring(m, 'hull', Rm, a, b, e, d.seg, Math.max(8, d.rows >> 1), tilt)
  ring(m, 'glow', Rm - a * 1.02, a * 0.06, b * 0.5, 2, d.seg, 6, tilt)
  if (form === 'double-ring') {
    const r2 = Rm * range(rng, 0.55, 0.75)
    const tilt2 = tilt + range(rng, 0.3, 1.2)
    ring(m, 'hull', r2, a * 0.7, b * 0.7, e, d.seg, Math.max(8, d.rows >> 2), tilt2)
  }
  const glowColour = lightColour(rng, pick(rng, ['gold', 'white', 'teal']))
  const normal: V3 = upright ? [0, 0, 1] : [0, 1, 0]
  const lights: CraftLight[] = []
  const nl = rangeInt(rng, 0, 6)
  for (let i = 0; i < nl; i++) {
    const ph = (i / Math.max(1, nl)) * Math.PI * 2
    const x = Math.cos(ph) * (Rm + a), z = Math.sin(ph) * (Rm + a)
    lights.push(light([x, -z * Math.sin(tilt), z * Math.cos(tilt)], glowColour, R * 0.012, 'rim', i / Math.max(1, nl)))
  }
  return {
    variant: form === 'double-ring' ? 'Double corona' : 'Corona', lights, glowColour,
    veils: [{ kind: 'disc', centre: [0, 0, 0], radius: Rm - a, normal, colour: glowColour }],
    spin: { role: 'hull', axis: normal, rate: range(rng, 0.01, 0.04) },
    emitter: { position: upright ? [0, -R, 0] : [0, -b, 0], normal: [0, -1, 0], radius: upright ? a : Rm * 0.5 },
  }
}

export const CLASS_BUILDERS: Readonly<Record<CraftClassId, ClassBuilder>> = {
  orb, saucer, lens, pyramid, monolith, capsule, triangle, cigar, jellyfish, 'cube-sphere': cubeSphere, cloudship, corona,
}
