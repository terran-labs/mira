/**
 * Blended tank bodies: one continuous sculpted surface for the whole vehicle, in place of
 * separate lofts set against each other.
 *
 * The body is a plan outline with an upper and a lower skin hung from its rim:
 *   - `W(z)` is the outer half-width. It runs out to the tread pivots, so the body itself
 *     carries the running gear and no pylon is added.
 *   - `G(z)` opens a gap along the centreline where it is above zero: a forked nose, a split
 *     tail. Each side then has an inner edge as round as its outer one, and as the gap closes
 *     the two sides merge through a valley, not a join.
 *   - `T` and `B` are the thickness above and below the rim. The kit adds a swell to `T`
 *     that rises to the cockpit rim, so the skin sweeps up into the bubble.
 * Headlamps and tail lamps are patches of that same skin, cut along their outlines and given
 * a lamp surface inside a bright surround. Nothing is mounted on the body.
 */
import * as T from 'three/webgpu'
import { AXLE_SPACING, Batch, bosses, v, type ExpeditionSpec, type Surface, type TankHull } from './expeditionKit'
import { cockpit, cockpitOutline, normals, skin, type Bubble, type Outline, type Patch } from './sleekKit'

/** A lamp set into the upper skin on the right side, mirrored to the left: an ellipse in plan. */
export interface SkinLamp { kind: 'head' | 'tail'; x: number; z: number; long: number; wide: number; /** Degrees the long axis is turned from the vehicle's length, nose outward. */ turn?: number }
export interface BlendSpec {
  z0: number; z1: number
  W(z: number): number
  G?(z: number): number
  /** Height of the rim. */
  C(z: number): number
  T(x: number, z: number): number
  B(x: number, z: number): number
  /** Roundness of the edges: 2 is an ellipse, higher is fuller. */
  rim?: number
  /** `swell` is how far the skin rises to meet the cockpit rim. */
  bubble: Bubble & { swell: number }
  lamps: SkinLamp[]
  /** Accent panels cut into the upper skin, as plan outlines (anticlockwise), mirrored when `mirror`. */
  panels?: { outline: Outline; mirror?: boolean }[]
  fender: ExpeditionSpec['fender']
  trackWidth?: number
}

const PIVOT_X = 1.26
export const sm = (x: number, a: number, b: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
export const bell = (u: number) => Math.exp(-u * u)
/** 1 between a and b, easing to 0 over `soft` outside them. */
export const span = (z: number, a: number, b: number, soft: number) => sm(z, a - soft, a) * (1 - sm(z, b, b + soft))

const ellipse = (x: number, z: number, long: number, wide: number, turn: number, grow: number, count = 16): Outline => {
  const c = Math.cos(turn * Math.PI / 180), s = Math.sin(turn * Math.PI / 180)
  // Long axis along Z, turned so its forward end swings outward.
  return Array.from({ length: count }, (_, k) => { const a = k / count * Math.PI * 2, px = Math.cos(a) * (wide + grow), pz = Math.sin(a) * (long + grow); return [x + px * c - pz * s, z + px * s + pz * c] })
}
const mirrored = (o: Outline): Outline => o.map(([x, z]) => [-x, z] as [number, number]).reverse()

const _rimNormal = new T.Vector3()

export function blendHull(spec: BlendSpec): TankHull {
  const p = spec.rim ?? 2.6, invP = 1 / p, length = spec.z1 - spec.z0, bubble = spec.bubble
  const invBubbleA = 1 / bubble.a, invBubbleB = 1 / bubble.b
  // Both skins close at the nose and tail whatever the thickness fields say.
  const ends = (z: number) => Math.max(0, 1 - Math.abs(2 * (z - spec.z0) / length - 1) ** 6) ** (1 / 6)
  const gap = (z: number) => Math.max(0, Math.min(spec.G?.(z) ?? 0, spec.W(z) - .02))
  // A slender prow or tail is shallower than the full body, so it ends in a point and not a blade.
  const slim = (w: number, g: number) => Math.min(1, (w - g) / .5) ** .6
  // The skin rises toward the cockpit rim and levels off under the bubble.
  const swell = (x: number, z: number) => bubble.swell * (1 - sm(Math.hypot(x * invBubbleA, (z - bubble.z) * invBubbleB), .95, 2.3))
  const round = (s: number, g: number) => {
    const outer = Math.max(0, 1 - s ** p) ** invP, inner = Math.max(0, 1 - (1 - s) ** p) ** invP
    return outer * (1 + (inner - 1) * sm(g, 0, .14))
  }
  /** Height of the upper skin over a point in plan. */
  const top = (x: number, z: number) => {
    const w = Math.max(.01, spec.W(z)), g = gap(z), s = Math.min(1, Math.max(0, (Math.abs(x) - g) / Math.max(.01, w - g)))
    return spec.C(z) + (spec.T(x, z) + swell(x, z)) * round(s, g) * ends(z) * slim(w, g)
  }
  const patches = (level: 0 | 1): Patch[] => {
    const out: Patch[] = level ? [] : [{ outline: cockpitOutline(bubble), surface: null }]
    for (const l of spec.lamps) for (const mirror of [false, true]) {
      const shape = (grow: number) => { const o = ellipse(l.x, l.z, l.long, l.wide, l.turn ?? 0, grow, level ? 8 : 16); return mirror ? mirrored(o) : o }
      out.push({ outline: shape(0), surface: l.kind })
      if (!level) out.push({ outline: shape(.035), surface: 'chrome' })
    }
    for (const panel of spec.panels ?? []) { out.push({ outline: panel.outline, surface: 'accent' }); if (panel.mirror) out.push({ outline: mirrored(panel.outline), surface: 'accent' }) }
    return out
  }
  const build = (batch: Batch, level: 0 | 1 | 2): [number, number, number] => {
    const rows = level === 0 ? 30 : level === 1 ? 18 : 9, cols = level === 0 ? 9 : level === 1 ? 5 : 3
    const cut = level === 2 ? [] : patches(level)
    // Precompute column cosines and power-law rim curves once across all rows and both sides.
    const sArr = new Float64Array(cols + 1)
    const outerArr = new Float64Array(cols + 1)
    const innerMinusOneArr = new Float64Array(cols + 1)
    for (let j = 0; j <= cols; j++) {
      const s = .5 - .5 * Math.cos(Math.PI * j / cols)
      sArr[j] = s
      outerArr[j] = Math.max(0, 1 - s ** p) ** invP
      innerMinusOneArr[j] = Math.max(0, 1 - (1 - s) ** p) ** invP - 1
    }
    // Precompute row station values once and reuse across right (sx=1) and left (sx=-1) halves.
    const zArr = new Float64Array(rows + 1)
    const wgArr = new Float64Array(rows + 1)
    const gArr = new Float64Array(rows + 1)
    const cArr = new Float64Array(rows + 1)
    const eSlimArr = new Float64Array(rows + 1)
    const gapBlendArr = new Float64Array(rows + 1)
    const dzB2Arr = new Float64Array(rows + 1)
    const open = new Uint8Array(rows + 1)
    for (let i = 0; i <= rows; i++) {
      // Closer rings where the nose and tail turn in.
      const z = spec.z0 + length * (.5 - .5 * Math.cos(Math.PI * i / rows))
      const w = Math.max(.012, spec.W(z)), g = gap(z)
      const dzB = (z - bubble.z) * invBubbleB
      zArr[i] = z; gArr[i] = g; wgArr[i] = w - g; cArr[i] = spec.C(z)
      eSlimArr[i] = ends(z) * slim(w, g)
      gapBlendArr[i] = sm(g, 0, .14)
      dzB2Arr[i] = dzB * dzB
      open[i] = g > 1e-4 ? 1 : 0
    }
    const paintRole = (): Surface => 'paint'
    const underSurface: Surface = level === 2 ? 'paint' : 'frame'
    const underRole = (): Surface => underSurface
    for (const sx of [1, -1]) {
      const up: T.Vector3[][] = new Array(rows + 1)
      const under: T.Vector3[][] = new Array(rows + 1)
      for (let i = 0; i <= rows; i++) {
        const z = zArr[i], g = gArr[i], wg = wgArr[i], c = cArr[i]
        const eSlim = eSlimArr[i], gapBlend = gapBlendArr[i], dzB2 = dzB2Arr[i]
        const a: T.Vector3[] = new Array(cols + 1), b: T.Vector3[] = new Array(cols + 1)
        for (let j = 0; j <= cols; j++) {
          // Closer columns toward both edges, where the skin turns under.
          const x = sx * (g + sArr[j] * wg)
          const r = outerArr[j] * (1 + innerMinusOneArr[j] * gapBlend) * eSlim
          const dxA = x * invBubbleA
          const sw = bubble.swell * (1 - sm(Math.sqrt(dxA * dxA + dzB2), .95, 2.3))
          a[j] = v(x, c + (spec.T(x, z) + sw) * r, z)
          b[j] = v(x, c - spec.B(x, z) * r, z)
        }
        up[i] = a; under[i] = b
      }
      const nUp = normals(up, false, sx > 0), nUnder = normals(under, false, sx < 0)
      for (let i = 0; i <= rows; i++) {
        // The two skins meet in one rounded edge, and the two sides in one smooth crown.
        const uRow = nUp[i], dRow = nUnder[i]
        if (open[i]) {
          _rimNormal.copy(uRow[0]).add(dRow[0])
          if (_rimNormal.lengthSq() > 1e-8) { _rimNormal.normalize(); uRow[0].copy(_rimNormal); dRow[0].copy(_rimNormal) }
        } else {
          uRow[0].setX(0).normalize(); dRow[0].setX(0).normalize()
        }
        _rimNormal.copy(uRow[cols]).add(dRow[cols])
        if (_rimNormal.lengthSq() > 1e-8) { _rimNormal.normalize(); uRow[cols].copy(_rimNormal); dRow[cols].copy(_rimNormal) }
      }
      skin(batch, up, false, sx > 0, paintRole, cut, nUp)
      skin(batch, under, false, sx < 0, underRole, [], nUnder)
    }
    const eye = cockpit(batch, bubble, top, level)
    // Each pivot boss starts inside the body's edge.
    if (level === 0) bosses(batch, PIVOT_X, Math.min(PIVOT_X - .1, ...[0, 1, 2].map(axle => spec.W((axle - 1) * AXLE_SPACING - .55) - .12)))
    return eye
  }
  return {
    trackWidth: spec.trackWidth ?? .93, fender: spec.fender, smoothFenders: true, powerFenders: true, pivotX: PIVOT_X,
    halfLength: Math.max(-spec.z0, spec.z1),
    headlamps: [-1, 1].flatMap(sx => spec.lamps.filter(l => l.kind === 'head').map(l => v(sx * l.x, top(l.x, l.z), l.z - l.long))),
    near: (batch, level) => build(batch, level),
    far: batch => { build(batch, 2) },
  }
}
