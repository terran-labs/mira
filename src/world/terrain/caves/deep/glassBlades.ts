/**
 * Blades of glass round an open shaft (#1999): melt ran over its rim once, froze as it hung and split along its length. They hang
 * close in, longest at the rim, turned along it like a torn curtain. They are far thinner than the cave's 1 m field can hold, so
 * they are added to its rock as plain triangles with the numbers of the roof they grow from: same stone, same light, same draw,
 * and what is drawn is what a grapple or a flyer meets.
 */
import type { CavernRockMesh } from '../cavernVolume'
import { type CaveFrame, toWorld } from '../cavernShape'
import { noise3 } from '../field'
import { type DeepPlan, deepFloorAt } from './deepPlan'
import { deepCavity } from './deepRock'

/** One blade, in the cave's frame. (acrossS, acrossT) runs along its width, (outS, outT) away from the shaft. */
export interface GlassBlade { s: number; t: number; roof: number; top: number; long: number; wide: number; thick: number; acrossS: number; acrossT: number; outS: number; outT: number; side: number; curl: number; sweep: number; twist: number; cut: number; seed: number }

/** Rings round the shaft's widest part: metres beyond it, blades asked for, and their shortest and longest. */
const RINGS = [[1.2, 10, 7, 13], [4.6, 9, 4.5, 9], [8.2, 8, 2.5, 5.5]] as const
/** Nothing hangs lower than this over a floor, metres, and nothing stands in a fall or between it and its wall. */
const CLEAR = 14, FALL_SIDE = 3, FALL_BEHIND = 7
/** A blade begins this far up in the rock, metres: the 2 m mesh of the roof lies up to a metre off the 1 m one. */
const ROOT = 1.5
/** It widens into the roof over this many metres, and the roof is asked at these places along its width. */
const FLARE = 2, SPAN = [-0.9, -0.45, 0, 0.45, 0.9]

const hash = (i: number, seed: number): number => { let h = Math.imul(i ^ 0x51ed270b, 0x85ebca6b) ^ Math.imul(seed, 0xc2b2ae35); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); return ((h ^ (h >>> 13)) >>> 0) / 4294967296 }
/** A point of the unit circle, `k` quarters round, from arithmetic alone: every engine places a blade alike. */
function circle(k: number): [number, number] {
  const q = Math.floor(k), m = (k - q) * (Math.SQRT2 - 1), d = 1 + m * m, x = (1 - m * m) / d, y = 2 * m / d
  return [[x, y], [-y, x], [-x, -y], [y, -x]][((q % 4) + 4) % 4] as [number, number]
}

/** Where the roof begins over a place, looking up from under the shaft's rim. NaN where the shaft itself is, or rock all the way. */
function roofAt(plan: DeepPlan, seed: number, s: number, t: number, from: number): number {
  if (deepCavity(plan, seed, s, t, from - 11) > 0) return NaN
  for (let y = from - 10.75; y < from + 12; y += 0.25) if (deepCavity(plan, seed, s, t, y) > 0) return y
  return NaN
}

export function glassBlades(plan: DeepPlan, seed: number): GlassBlade[] {
  const out: GlassBlade[] = []
  plan.shafts.forEach((shaft, n) => {
    let id = 1000 * n
    for (const [beyond, count, least, most] of RINGS) for (let k = 0; k < count; k++) {
      id += 10
      const h = (i: number) => hash(id + i, seed)
      // A torn curtain has gaps.
      if (h(0) < 0.12) continue
      const [outS, outT] = circle(4 * (k + 0.75 * h(1)) / count), r = shaft.radius + shaft.flare + beyond + 1.6 * (h(2) - 0.5), long = least + (most - least) * h(3)
      // One blade, or two or three grown together that split at different lengths.
      const parts = 1 + Math.floor(2.5 * h(4)), aside = h(5) < 0.5 ? 1 : -1
      for (let p = 0; p < parts; p++) {
        const g = (i: number) => hash(id + 131 * (p + 1) + i, seed + 7), share = p === 0 ? 1 : 0.42 + 0.4 * g(0)
        const wide = (0.9 + 0.24 * long) * (p === 0 ? 1 : 0.5 + 0.3 * g(1)) * (0.8 + 0.4 * g(2)), skew = 0.9 * (g(3) - 0.5)
        // Along the rim, and turned off it a little.
        let acrossS = -outT + skew * outS, acrossT = outS + skew * outT; const l = Math.sqrt(acrossS * acrossS + acrossT * acrossT); acrossS /= l; acrossT /= l
        const off = p === 0 ? 0 : (p === 1 ? 1 : -1) * aside * (0.45 + 0.25 * g(4)) * (0.9 + 0.24 * long), depth = p === 0 ? 0 : 1.1 * (g(5) - 0.5)
        const s = shaft.s + outS * (r + depth) + acrossS * off, t = shaft.t + outT * (r + depth) + acrossT * off
        if (plan.falls.some(f => { const a = s - f.s, b = t - f.t; return Math.abs(a * f.dirS + b * f.dirT) < f.width / 2 + FALL_SIDE && Math.abs(a * f.dirT - b * f.dirS) < FALL_BEHIND })) continue
        const roof = roofAt(plan, seed, s, t, shaft.from), ends = SPAN.map(e => roofAt(plan, seed, s + acrossS * wide * e, t + acrossT * wide * e, shaft.from))
        const held = (y: number) => SPAN.every(e => [-0.5, 0.5].every(o => deepCavity(plan, seed, s + acrossS * wide * e + outS * o, t + acrossT * wide * e + outT * o, y) > 0.3))
        let top = Math.max(roof, ...ends) + ROOT
        for (let i = 0; i < 4 && !held(top); i++) top += 0.5
        // Where the roof falls away steeply under one end, or the shaft cuts into it, a blade would be half in the air.
        if (!(top - Math.min(roof, ...ends) < 5 + ROOT) || !held(top)) continue
        const length = long * share
        if (roof - length < deepFloorAt(plan, s, t) + CLEAR) continue
        out.push({ s, t, roof, top, long: length, wide, thick: 0.16 + 0.11 * wide, acrossS, acrossT, outS, outT, side: g(6) < 0.5 ? -1 : 1, curl: 0.25 + 0.5 * g(7), sweep: 0.3 * (g(8) - 0.35), twist: 0.9 * (g(9) - 0.5), cut: g(10) < 0.3 ? 0.14 + 0.2 * g(11) : 0, seed: seed + id + p })
      }
    }
  })
  return out
}

/** The blade's surface at `v` (0 at the top in the rock, 1 at its tip), `a` (-1 to 1 over its width), on one face. */
function bladePoint(b: GlassBlade, v: number, a: number, face: number, out: number[]): void {
  const full = b.top - b.roof + b.long, down = v * full, hung = Math.max(0, down - (b.top - b.roof)) / b.long, u = hung * (1 - b.cut)
  // Broad at the shoulder, one edge nearly straight and the other swept to the point, both chipped.
  const flare = Math.max(0, 1 - hung * b.long / FLARE), root = flare * flare
  const w = (1 - u * u) * (1 + 0.35 * u) * (1 + 0.45 * root) * (1 + 0.2 * noise3(down * 0.55, a > 0 ? 3.1 : 9.7, 0.5, b.seed)), x = b.wide / 2 * (a * w + (1 - w) * 0.75 * b.side)
  const belly = 1 - a * a
  // Both ends close to an edge, the upper one deep in the rock: a whole body, so the cave stays one closed wall.
  const thick = v >= 1 || v <= 0 ? 0 : b.thick * belly * (0.3 + 0.7 * (1 - u)) * (1 + 2.4 * root) * (1 + 0.45 * noise3(down * 0.8, a * 1.7 + 4 * face, 2.5, b.seed + 5))
  const depth = (face > 0 ? 0.65 : -0.35) * thick - b.curl * x * x / b.wide + b.sweep * hung * hung * b.long * 0.5
  const turn = b.twist * hung, n = Math.sqrt(1 + turn * turn), aS = (b.acrossS + b.outS * turn) / n, aT = (b.acrossT + b.outT * turn) / n
  out[0] = b.s + aS * x + b.outS * depth; out[1] = b.t + aT * x + b.outT * depth
  // A broken one ends in a slanting cut.
  out[2] = b.top - down - b.cut * 2.2 * a * b.side * (b.wide / 2) * Math.max(0, hung - 0.6)
}

/** Adds the blades to the rock of a great cave, `voxel` metres fine, and says how many triangles they are. */
export function growGlassBlades(c: CaveFrame & { seed: number; deep?: DeepPlan; centreX: number; centreZ: number }, rock: CavernRockMesh, voxel: number): number {
  const blades = c.deep ? glassBlades(c.deep, c.seed) : []
  if (!blades.length) return 0
  const cols = voxel < 1.5 ? 3 : 2, rows = blades.map(b => Math.max(4, Math.min(14, Math.ceil((b.long + b.top - b.roof) / (1.1 * Math.max(1, voxel))))))
  let verts = 0, tris = 0
  for (const r of rows) { verts += 2 * (r + 1) * (cols + 1); tris += 4 * r * cols }
  const had = rock.skin.length, list = rock.indices.length, place = { x: 0, z: 0 }, q = [0, 0, 0]
  const grow = (a: Float32Array, width: number) => { const g = new Float32Array(a.length + verts * width); g.set(a); return g }
  const P = grow(rock.positions, 3), N = grow(rock.normals, 3), I = new Uint32Array(list + tris * 3); I.set(rock.indices)
  const each = (['volcanic', 'skin', 'occlusion', 'ao', 'fill', 'mouth', 'glow'] as const).map(k => (rock[k] = grow(rock[k], 1)))
  const blend = new Float32Array(verts), from = new Uint32Array(verts)
  let v0 = had, i = list
  blades.forEach((b, n) => {
    // It takes the numbers of the roof's nearest corner.
    const { x, z } = toWorld(c, b.s, b.t, place), px = x - c.centreX, pz = z - c.centreZ
    let near = 0, best = Infinity
    for (let k = 0; k < had; k++) { const d = (P[3 * k] - px) ** 2 + (P[3 * k + 1] - b.roof) ** 2 + (P[3 * k + 2] - pz) ** 2; if (d < best) { best = d; near = k } }
    for (const face of [1, -1]) {
      for (let r = 0; r <= rows[n]; r++) for (let k = 0; k <= cols; k++) {
        bladePoint(b, r / rows[n], 2 * k / cols - 1, face, q)
        const v = v0 + r * (cols + 1) + k; toWorld(c, q[0], q[1], place)
        P[3 * v] = place.x - c.centreX; P[3 * v + 1] = q[2]; P[3 * v + 2] = place.z - c.centreZ
        for (const a of each) a[v] = a[near]
        // Its light turns into the roof's where it grows out of it, so no line is drawn round its root.
        const f = Math.max(0, 1 - Math.max(0, b.roof - q[2]) / FLARE); blend[v - had] = f * f; from[v - had] = near
      }
      for (let r = 0; r < rows[n]; r++) for (let k = 0; k < cols; k++) {
        const a = v0 + r * (cols + 1) + k, d = a + cols + 1
        for (const [e, f, g] of face > 0 ? [[a, d, a + 1], [a + 1, d, d + 1]] : [[a, a + 1, d], [a + 1, d + 1, d]]) {
          const ux = P[3 * f] - P[3 * e], uy = P[3 * f + 1] - P[3 * e + 1], uz = P[3 * f + 2] - P[3 * e + 2], wx = P[3 * g] - P[3 * e], wy = P[3 * g + 1] - P[3 * e + 1], wz = P[3 * g + 2] - P[3 * e + 2]
          const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx
          // A whole blade runs to a point, where half of the last triangles have no face.
          if (nx * nx + ny * ny + nz * nz < 1e-8) continue
          I[i++] = e; I[i++] = f; I[i++] = g
          for (const o of [e, f, g]) { N[3 * o] += nx; N[3 * o + 1] += ny; N[3 * o + 2] += nz }
        }
      }
      // Each face keeps its own corners along the edges, so they stay sharp.
      v0 += (rows[n] + 1) * (cols + 1)
    }
  })
  for (let v = had; v < had + verts; v++) {
    const own = Math.sqrt(N[3 * v] ** 2 + N[3 * v + 1] ** 2 + N[3 * v + 2] ** 2) || 1, k = blend[v - had]
    for (let m = 0; m < 3; m++) N[3 * v + m] = N[3 * v + m] / own * (1 - k) + N[3 * from[v - had] + m] * k
    const l = Math.sqrt(N[3 * v] ** 2 + N[3 * v + 1] ** 2 + N[3 * v + 2] ** 2)
    if (l > 1e-6) { N[3 * v] /= l; N[3 * v + 1] /= l; N[3 * v + 2] /= l } else { N[3 * v] = N[3 * v + 2] = 0; N[3 * v + 1] = -1 }
  }
  rock.positions = P; rock.normals = N; rock.indices = I.slice(0, i)
  return (i - list) / 3
}
