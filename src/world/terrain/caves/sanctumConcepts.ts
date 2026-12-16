/**
 * Three sanctum concepts for the back of a grotto (#724, owner on 15 December 2026: the faceted
 * tide-ring "is using a hard poly art style ... Do something better"). Concept frames only: built
 * as far as a still needs, chosen with the link switch `?sanctum=1|2|3` on this concept branch,
 * with `?sanctumNear=1` baking the state a vehicle close by brings about. None is the final build;
 * the chosen one is folded into an existing material when it is built out.
 *
 *  1 Lantern colony (grown): a ring of tall soft lantern polyps on a smooth rock pedestal, light
 *    travelling up each stalk into its bell, each on its own slow swell. Close by, the bells fold
 *    shut one after another and reopen behind you.
 *  2 Tide orrery (made): three bronze rings on a slender spindle over a carved basin, turning
 *    slowly at odd tilts with the world clock. Close by, they settle level and in line, and the
 *    world's stars appear as points of light across the cave roof.
 *  3 Glow-worm sky (grown): silk threads with beads of light hanging from the roof in the shape of
 *    constellations. Faint while your lamps are on; switch them off and the sky brightens.
 *
 * Smooth shared normals on everything grown; crisp edges only on the orrery's made parts.
 * Generated, no bitmaps, no collider. Placed where the current sanctum stands.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, float, mix, positionWorld, pow, renderGroup, sin, smoothstep, time, uniform,
} from 'three/tsl'
import { headlightCones } from '../../../vehicles/effects/cones'
import { headlightsEnabled } from '../../../vehicles/effects/headlights'
import { caveSurfaceMinimumAt } from '../../sky/terminatorNodes'
import { bioSwell, nightVisNode, wakeStir } from '../bioGlow'
import { rng } from '../noise'
import type { CavernVolume } from './cavernVolume'
import type { GrottoEasterEggPlacement } from './grottoEasterEggs'

export type SanctumConcept = 1 | 2 | 3

/** The concept asked for by the link switch, read once; null when absent. */
export const SANCTUM_CONCEPT: SanctumConcept | null = (() => {
  if (typeof location === 'undefined') return null
  const v = Number(new URLSearchParams(location.search).get('sanctum'))
  return v === 1 || v === 2 || v === 3 ? v : null
})()
const NEAR_STATE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('sanctumNear') === '1'

type V3 = [number, number, number]
/** Part of a concept, for the material: stone, living tissue, made metal, a point of light. */
const STONE = 0, LIVING = 1, METAL = 2, LIGHT = 3

/** Living light colours, one per cave, in the world's bioluminescent language. */
const LIGHTS: readonly V3[] = [
  [0.25, 0.9, 0.78], [1.0, 0.72, 0.36], [0.62, 0.52, 1.0], [1.0, 0.56, 0.66], [0.6, 0.95, 0.42],
]

class Geo {
  pos: number[] = []; col: number[] = []; glow: number[] = []; gcol: number[] = []; idx: number[] = []
  v(p: V3, c: V3, g: [number, number, number, number], gc: V3): number {
    this.pos.push(...p); this.col.push(...c); this.glow.push(...g); this.gcol.push(...gc)
    return this.pos.length / 3 - 1
  }
  /** A grid of rows × cols vertices, shared, wrapping round when `wrap`. */
  grid(rows: number, cols: number, wrap: boolean, at: (i: number, j: number) => { p: V3; c: V3; g: [number, number, number, number]; gc: V3 }, flip = false): void {
    const base = this.pos.length / 3
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) { const q = at(i, j); this.v(q.p, q.c, q.g, q.gc) }
    const jc = wrap ? cols : cols - 1
    for (let i = 0; i < rows - 1; i++) for (let j = 0; j < jc; j++) {
      const a = base + i * cols + j, b = base + i * cols + ((j + 1) % cols)
      const c = a + cols, d = b + cols
      if (flip) this.idx.push(a, b, c, b, d, c)
      else this.idx.push(a, c, b, b, c, d)
    }
  }
  geometry(name: string): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.name = name
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('sanctumGlow', new THREE.Float32BufferAttribute(this.glow, 4))
    g.setAttribute('sanctumLight', new THREE.Float32BufferAttribute(this.gcol, 3))
    g.setIndex(this.idx)
    // Shared vertices give smooth normals; made parts are built from separate strips, so their
    // edges stay crisp.
    g.computeVertexNormals()
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const mixC = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
const scaleC = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
const ROCK: V3 = [0.2, 0.19, 0.18]
const BRONZE: V3 = [0.55, 0.38, 0.2]

function ringNoise(seed: number, a: number, harmonics = 4): number {
  const r = rng(seed)
  let v = 0, norm = 0
  for (let k = 1; k <= harmonics; k++) { const amp = 1 / k, ph = r() * Math.PI * 2; v += Math.sin(a * (k + 1) + ph) * amp; norm += amp }
  return v / norm
}

/** The lowest rock above (x, y, z) straight up, cavern-local, or null. */
function roofAbove(rock: CavernVolume['rock'], x: number, y: number, z: number): number | null {
  const P = rock.positions, I = rock.indices
  let best = Infinity
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3
    const ax = P[a], az = P[a + 2], bx = P[b], bz = P[b + 2], cx = P[c], cz = P[c + 2]
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
    if (Math.abs(d) < 1e-9) continue
    const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d
    const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d
    const l3 = 1 - l1 - l2
    if (l1 < 0 || l2 < 0 || l3 < 0) continue
    const h = l1 * P[a + 1] + l2 * P[b + 1] + l3 * P[c + 1]
    if (h > y && h < best) best = h
  }
  return best < Infinity ? best : null
}

/** Sanctum frame (x right, y up, z out, origin on the floor) to cavern-local. */
function framer(egg: GrottoEasterEggPlacement): (x: number, y: number, z: number) => V3 {
  const c = Math.cos(egg.yaw), s = Math.sin(egg.yaw)
  return (x, y, z) => [egg.localX + c * x + s * z, egg.localY + y, egg.localZ - s * x + c * z]
}

/** A smooth weathered rock pedestal from the floor to `top`, its rim wandering. */
function pedestal(g: Geo, at: (x: number, y: number, z: number) => V3, seed: number, top: number, radius: number, dish: number): void {
  const seg = 32
  const prof: [number, number][] = [[radius * 1.25, -0.4], [radius * 1.12, top * 0.35], [radius * 1.02, top * 0.8], [radius, top], [radius * 0.92, top + 0.06], [radius * 0.7, top - dish * 0.6], [radius * 0.3, top - dish], [0.001, top - dish]]
  g.grid(prof.length, seg, true, (i, j) => {
    const a = (j / seg) * Math.PI * 2
    const k = 1 + 0.08 * ringNoise(seed ^ 0x3a, a, 5) + 0.03 * ringNoise(seed ^ (i * 977), a * 2, 4)
    const [r, y] = prof[i]
    const band = 0.85 + 0.15 * Math.sin(y * 9 + ringNoise(seed ^ 0x77, a, 3) * 2)
    return { p: at(Math.cos(a) * r * k, y, Math.sin(a) * r * k), c: scaleC(ROCK, band * (i >= 5 ? 0.75 : 1)), g: [0, 0, 0, STONE], gc: [0, 0, 0] }
  })
}

/** A smooth tube along a path (points in the sanctum frame), radius per point. */
function tube(g: Geo, at: (x: number, y: number, z: number) => V3, path: V3[], radius: (t: number) => number, sides: number, colour: V3, glow: (t: number) => [number, number, number, number], light: V3): void {
  const n = path.length
  g.grid(n, sides, true, (i, j) => {
    const t = i / (n - 1)
    const p = path[i], q = path[Math.min(n - 1, i + 1)], o = path[Math.max(0, i - 1)]
    const d = new THREE.Vector3(q[0] - o[0], q[1] - o[1], q[2] - o[2]).normalize()
    const u = new THREE.Vector3().crossVectors(d, Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize()
    const w = new THREE.Vector3().crossVectors(d, u)
    const a = (j / sides) * Math.PI * 2, r = radius(t)
    return { p: at(p[0] + (u.x * Math.cos(a) + w.x * Math.sin(a)) * r, p[1] + (u.y * Math.cos(a) + w.y * Math.sin(a)) * r, p[2] + (u.z * Math.cos(a) + w.z * Math.sin(a)) * r), c: colour, g: glow(t), gc: light }
  })
}

/** A smooth closed lathe about a vertical axis at (cx, cy, cz) in the sanctum frame. */
function lathe(g: Geo, at: (x: number, y: number, z: number) => V3, cx: number, cy: number, cz: number, prof: [number, number][], seg: number, rib: (a: number) => number, colour: (k: number) => V3, glow: (k: number) => [number, number, number, number], light: V3): void {
  g.grid(prof.length, seg, true, (i, j) => {
    const a = (j / seg) * Math.PI * 2, [r, y] = prof[i], k = r * rib(a)
    return { p: at(cx + Math.cos(a) * k, cy + y, cz + Math.sin(a) * k), c: colour(i / (prof.length - 1)), g: glow(i / (prof.length - 1)), gc: light }
  })
}

function lanternColony(g: Geo, egg: GrottoEasterEggPlacement, light: V3): void {
  const at = framer(egg), rand = rng(egg.seed ^ 0x1a17)
  const top = egg.plinthHeight
  pedestal(g, at, egg.seed, top, 2.0, 0.22)
  const tissue = mixC([0.75, 0.72, 0.66], light, 0.25)
  const count = 7 + Math.floor(rand() * 4)
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2 + rand() * 0.5
    const rr = i === 0 ? 0 : 0.55 + rand() * 0.95
    const bx = Math.cos(ang) * rr, bz = Math.sin(ang) * rr, by = top - 0.18
    const h = Math.min(egg.maxHeight - top - 0.7, (i === 0 ? 2.3 : 1.0 + rand() * 1.2))
    const lean = 0.12 + rand() * 0.22
    const tx = bx + Math.cos(ang) * lean * h, tz = bz + Math.sin(ang) * lean * h, ty = by + h
    const mx = lerp(bx, tx, 0.35), mz = lerp(bz, tz, 0.35), my = by + h * 0.55
    const path: V3[] = []
    for (let k = 0; k <= 7; k++) {
      const t = k / 7, u = 1 - t
      path.push([u * u * bx + 2 * u * t * mx + t * t * tx, u * u * by + 2 * u * t * my + t * t * ty, u * u * bz + 2 * u * t * mz + t * t * tz])
    }
    const phase = rand()
    tube(g, at, path, t => lerp(0.06, 0.03, t), 8, tissue, t => [0.22, t * 0.6, phase, LIVING], light)
    // The bell: a ribbed paper-lantern of living tissue on the stalk's tip. Close by it folds shut:
    // the near state bakes the folded bell (narrower, shorter, dimmer), later bells less folded.
    const s = 0.8 + rand() * 0.5
    const fold = NEAR_STATE ? 0.45 + 0.35 * (i / count) : 1
    const prof: [number, number][] = [[0.04, 0], [0.15, 0.05], [0.23, 0.15], [0.25, 0.28], [0.21, 0.4], [0.11, 0.47], [0.001, 0.49]]
      .map(([r, y]) => [r * s * fold, y * s * (0.75 + 0.25 * fold)] as [number, number])
    const ribs = 6 + Math.floor(rand() * 4)
    lathe(g, at, tx, ty - 0.02, tz, prof, 24, a => 1 + 0.07 * Math.cos(a * ribs),
      k => mixC(scaleC(light, 0.45), tissue, 0.4 + 0.3 * k), k => [fold, 0.6 + 0.4 * k, phase, LIVING], light)
  }
  // Young buds round the foot of the colony.
  for (let i = 0; i < 5; i++) {
    const ang = rand() * Math.PI * 2, rr = 1.2 + rand() * 0.5, s = 0.25 + rand() * 0.15
    lathe(g, at, Math.cos(ang) * rr, top - 0.12, Math.sin(ang) * rr, [[0.001, 0], [0.12 * s, 0.05], [0.2 * s, 0.18], [0.14 * s, 0.32], [0.001, 0.36]].map(([r, y]) => [r, y * s * 2] as [number, number]),
      12, () => 1, k => mixC(scaleC(light, 0.45), tissue, 0.5 * k), () => [0.6, 0.8, rand(), LIVING], light)
  }
}

/** A made ring of rectangular section (crisp edges: four separate strips), tilted, in the sanctum frame. */
function bronzeRing(g: Geo, at: (x: number, y: number, z: number) => V3, cy: number, R: number, w: number, d: number, tiltX: number, tiltZ: number, spin: number): (a: number) => V3 {
  const seg = 48
  const place = (a: number, rr: number, yy: number): V3 => {
    let x = Math.cos(a + spin) * rr, y = yy, z = Math.sin(a + spin) * rr
    const y1 = y * Math.cos(tiltX) - z * Math.sin(tiltX), z1 = y * Math.sin(tiltX) + z * Math.cos(tiltX)
    y = y1; z = z1
    const x2 = x * Math.cos(tiltZ) - y * Math.sin(tiltZ), y2 = x * Math.sin(tiltZ) + y * Math.cos(tiltZ)
    return at(x2, cy + y2, z)
  }
  const strip = (r0: number, y0: number, r1: number, y1: number) => g.grid(2, seg, true, (i, j) => {
    const a = (j / seg) * Math.PI * 2
    return { p: i === 0 ? place(a, r0, y0) : place(a, r1, y1), c: BRONZE, g: [0, 0, 0, METAL], gc: [0, 0, 0] }
  })
  strip(R - w / 2, d / 2, R + w / 2, d / 2)
  strip(R + w / 2, -d / 2, R - w / 2, -d / 2)
  strip(R + w / 2, d / 2, R + w / 2, -d / 2)
  strip(R - w / 2, -d / 2, R - w / 2, d / 2)
  return a => place(a, R + w / 2 + 0.012, 0)
}

function bead(g: Geo, at: (x: number, y: number, z: number) => V3, p: V3, r: number, light: V3, amount: number, phase: number): void {
  const prof: [number, number][] = []
  for (let k = 0; k <= 6; k++) { const t = (k / 6) * Math.PI; prof.push([Math.max(0.0005, Math.sin(t) * r), -Math.cos(t) * r]) }
  lathe(g, at, p[0], p[1], p[2], prof, 8, () => 1, () => mixC(light, [1, 1, 1], 0.4), () => [amount, 1, phase, LIGHT], light)
}

function tideOrrery(g: Geo, egg: GrottoEasterEggPlacement, light: V3, rock: CavernVolume['rock'] | null): void {
  const at = framer(egg), rand = rng(egg.seed ^ 0x0e1e)
  const top = egg.plinthHeight
  pedestal(g, at, egg.seed, top, 1.9, 0.05)
  // A carved basin: crisp lip, made by someone.
  const stoneCut: V3 = [0.42, 0.4, 0.37]
  lathe(g, at, 0, top, 0, [[1.35, 0], [1.4, 0.32]], 40, () => 1, () => stoneCut, () => [0, 0, 0, STONE], [0, 0, 0])
  lathe(g, at, 0, top, 0, [[1.4, 0.32], [1.22, 0.32]], 40, () => 1, () => scaleC(stoneCut, 1.1), () => [0, 0, 0, STONE], [0, 0, 0])
  lathe(g, at, 0, top, 0, [[1.22, 0.32], [1.1, 0.12], [0.6, 0.06], [0.001, 0.05]], 40, () => 1, () => scaleC(stoneCut, 0.7), () => [0, 0, 0, STONE], [0, 0, 0])
  // The spindle and its finial.
  const cy = top + 1.35
  tube(g, at, [[0, top + 0.05, 0], [0, top + 0.6, 0], [0, cy + 0.5, 0]], t => lerp(0.07, 0.035, t), 10, BRONZE, () => [0, 0, 0, METAL], [0, 0, 0])
  bead(g, at, [0, cy + 0.56, 0], 0.08, light, 0.9, rand())
  // Three rings: at odd tilts and phases far off; level and in line close by.
  const rings = [{ R: 1.15, tx: 0.55, tz: -0.25, n: 12 }, { R: 0.88, tx: -0.35, tz: 0.7, n: 9 }, { R: 0.6, tx: 0.95, tz: 0.4, n: 6 }]
  for (const [k, r] of rings.entries()) {
    const spin = NEAR_STATE ? 0 : rand() * Math.PI * 2
    const edge = bronzeRing(g, at, cy, r.R, 0.06, 0.1, NEAR_STATE ? 0 : r.tx, NEAR_STATE ? 0 : r.tz, spin)
    for (let i = 0; i < r.n; i++) bead(g, at, edge((i / r.n) * Math.PI * 2), 0.025, light, 1, (k * 13 + i) / 40)
  }
  if (!NEAR_STATE || !rock) return
  // Close by: the world's stars as points of light across the roof above.
  const sky = rng(egg.seed ^ 0x57a5)
  for (let i = 0; i < 90; i++) {
    const a = sky() * Math.PI * 2, rr = Math.sqrt(sky()) * 6.5
    const [x, y, z] = at(Math.cos(a) * rr, cy, Math.sin(a) * rr)
    const roof = roofAbove(rock, x, y, z)
    if (roof === null || roof - y > 14) continue
    const local = framerInverse(egg, x, roof - 0.02, z)
    bead(g, at, local, 0.02 + sky() * 0.035, light, 0.5 + sky() * 0.5, sky())
  }
}

function framerInverse(egg: GrottoEasterEggPlacement, x: number, y: number, z: number): V3 {
  const c = Math.cos(egg.yaw), s = Math.sin(egg.yaw), dx = x - egg.localX, dz = z - egg.localZ
  return [c * dx - s * dz, y - egg.localY, s * dx + c * dz]
}

function glowWormSky(g: Geo, egg: GrottoEasterEggPlacement, light: V3, rock: CavernVolume['rock'] | null): void {
  if (!rock) return
  const at = framer(egg), rand = rng(egg.seed ^ 0x9105)
  const silk: V3 = [0.6, 0.62, 0.6]
  const hang = (sx: number, sz: number, bright: number) => {
    const [x, y, z] = at(sx, 0.5, sz)
    const roof = roofAbove(rock, x, y, z)
    if (roof === null) return
    const drop = 0.25 + rand() * 1.1
    // Never down into the drive space or the water (sea level is y = 0 in a grotto).
    const bottom = Math.max(roof - drop, egg.localY + 3.6, 1.2)
    if (bottom >= roof - 0.1) return
    const top = framerInverse(egg, x, roof + 0.05, z), end = framerInverse(egg, x, bottom, z)
    const phase = rand()
    // Two crossed ribbons of silk; a bead of light on the end.
    for (const [ox, oz] of [[0.004, 0], [0, 0.004]]) {
      g.grid(2, 2, false, (i, j) => {
        const p = i === 0 ? top : end, sgn = j === 0 ? -1 : 1
        return { p: at(p[0] + ox * sgn, p[1], p[2] + oz * sgn), c: silk, g: [0.08, i, phase, LIVING], gc: light }
      })
    }
    bead(g, at, end, 0.03 + rand() * 0.025, light, bright, phase)
  }
  // A few constellations: short chains of bright beads; a scatter of faint ones between.
  for (let k = 0; k < 6; k++) {
    let x = (rand() - 0.5) * 9, z = (rand() - 0.5) * 9
    const n = 4 + Math.floor(rand() * 4)
    let dir = rand() * Math.PI * 2
    for (let i = 0; i < n; i++) {
      hang(x, z, 1)
      dir += (rand() - 0.5) * 1.6
      const step = 0.45 + rand() * 0.5
      x += Math.cos(dir) * step; z += Math.sin(dir) * step
    }
  }
  for (let i = 0; i < 45; i++) hang((rand() - 0.5) * 11, (rand() - 0.5) * 11, 0.35 + rand() * 0.3)
}

/** Geometry of a concept at a sanctum's placement, cavern-local. */
export function buildSanctumConcept(concept: SanctumConcept, egg: GrottoEasterEggPlacement, rock: CavernVolume['rock'] | null): THREE.BufferGeometry {
  const g = new Geo()
  const light = LIGHTS[(egg.seed >>> 7) % LIGHTS.length]
  if (concept === 1) lanternColony(g, egg, light)
  else if (concept === 2) tideOrrery(g, egg, light, rock)
  else glowWormSky(g, egg, light, rock)
  return g.geometry(`sanctum-concept-${concept}`)
}

/** Lamps off, eased: 0 with the lamps on, 1 a few seconds after they go off. */
let lampsOffEased = 0
const lampsOff = uniform(0).setGroup(renderGroup).onRenderUpdate((): number => {
  const target = headlightsEnabled.value || headlightCones.value > 0 ? 0 : 1
  lampsOffEased += (target - lampsOffEased) * 0.03
  return lampsOffEased
})

/** The concepts' one material: lit stone and bronze, living light that breathes, travels and answers. */
export function createSanctumConceptMaterial(concept: SanctumConcept): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0 })
  mat.name = `sanctum-concept-${concept}`
  const a = attribute('sanctumGlow', 'vec4'), lightCol = attribute('sanctumLight', 'vec3')
  const amount = a.x, along = a.y, phase = a.z, part = a.w
  const isMetal = float(1).sub(abs(part.sub(2)).min(1))
  mat.colorNode = attribute('color', 'vec3')
  mat.roughnessNode = mix(mix(float(0.88), float(0.4), part.min(1)), float(0.32), isMetal)
  mat.metalnessNode = isMetal.mul(0.85)
  mat.emissiveNode = Fn(() => {
    // Faint by day, alive from dusk; each organism on its own swell.
    const night = mix(float(0.3), float(1), nightVisNode)
    const swell = bioSwell(phase).mul(0.7).add(0.3)
    // Light running up a stalk into its bell, a slow beat per organism.
    const travel = pow(sin(time.mul(0.7).sub(along.mul(7)).add(phase.mul(6.2832))).mul(0.5).add(0.5), float(4))
    const stir = wakeStir(positionWorld).clamp(0, 1)
    const d = positionWorld.sub(cameraPosition)
    const fade = float(1).sub(smoothstep(40 * 40, 90 * 90, d.dot(d)))
    let level
    if (concept === 1) level = amount.mul(float(0.3).add(travel.mul(0.7))).mul(swell).add(amount.mul(stir).mul(0.5))
    else if (concept === 2) level = amount.mul(swell.mul(0.6).add(0.4))
    else level = amount.mul(swell).mul(mix(float(0.15), float(1), lampsOff))
    // Never fully black in the dark, like the rock round it (#715).
    return lightCol.mul(level.mul(night).mul(fade).min(1.2)).add(caveSurfaceMinimumAt(positionWorld))
  })()
  return mat
}
