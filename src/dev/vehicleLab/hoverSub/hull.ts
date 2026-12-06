/**
 * The organic hull of the hover to submarine study (issue #373), and the panels cut from it.
 * Vehicle lab only.
 *
 * The owner, 6 December 2026: go with Nautilus-style organics, and change the shape of the
 * primary hull instead of dropping new geometry through what looks like a solid surface. So the
 * hull here is the study's own: one lofted shell of smooth sections with growth ribs raised in
 * its skin, and a real channel pressed into each flank for the mantle fin to live in. Everything
 * that opens (fairing petals, carapace shells) is cut from the same surface function, so a
 * closed panel is flush with the skin round it and an open one leaves a real recess behind.
 *
 * Angles are the section's own parameter: 0 is the right flank, 90 degrees the crown, 180 the
 * left flank, 270 the keel.
 */
import * as THREE from 'three/webgpu'
import { loft } from '../../../vehicles/jetgen/shapes'

const V = THREE.Vector3
const TAU = Math.PI * 2
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t) }

export type RibStyle = 'chambers' | 'spiral' | 'pleats' | 'smooth'

export interface HullSpec {
  /** Sections from nose to tail: [z, halfWidth, top, bottom, centreY, exponent]. */
  rows: number[][]
  ribs: RibStyle
  /** How proud the ribs stand, metres. */
  ribHeight: number
  /** The fin channel in each flank: its ends, depth, and the half angles of its floor and of its mouth. */
  groove: { z0: number; z1: number; depth: number; inner: number; outer: number }
}

/** Angle from the nearer flank, 0 to 90 degrees. */
/** The centre of the Ammonite's whorl on its back, and how far it reaches, metres. */
const WHORL = { z: .25, reach: .9 }
const flank = (a: number) => { const w = ((a % TAU) + TAU) % TAU; return Math.min(w, Math.abs(w - Math.PI), TAU - w) }

export class Hull {
  readonly z0: number
  readonly z1: number
  private readonly rows: number[][]

  constructor(readonly spec: HullSpec) {
    this.rows = spec.rows
    this.z0 = this.rows[0][0]
    this.z1 = this.rows[this.rows.length - 1][0]
  }

  /** The section at station z: [halfWidth, top, bottom, centreY, exponent]. Catmull-Rom through the rows. */
  at(z: number): [number, number, number, number, number] {
    const r = this.rows, K = r.length - 1
    let i = 0
    while (i < K - 1 && z > r[i + 1][0]) i++
    const f = clamp01((z - r[i][0]) / (r[i + 1][0] - r[i][0]))
    const a = r[Math.max(i - 1, 0)], b = r[i], c = r[i + 1], d = r[Math.min(i + 2, K)]
    const out = [0, 0, 0, 0, 0] as [number, number, number, number, number]
    for (let k = 1; k <= 5; k++) {
      const v = .5 * (2 * b[k] + (-a[k] + c[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (-a[k] + 3 * b[k] - 3 * c[k] + d[k]) * f * f * f)
      // A curve through the rows may dip under a small row; a section never has negative size.
      out[k - 1] = k <= 3 ? Math.max(v, .004) : v
    }
    return out
  }

  /** How deep the fin channel is at a point of the skin, metres. */
  grooveDepth(z: number, a: number): number {
    const g = this.spec.groove
    if (z <= g.z0 || z >= g.z1) return 0
    const ends = smooth(g.z0, g.z0 + .22, z) * (1 - smooth(g.z1 - .22, g.z1, z))
    return g.depth * ends * (1 - smooth(g.inner, g.outer, flank(a)))
  }

  /** How far the growth ribs raise the skin there, metres. */
  private rib(z: number, a: number, px: number): number {
    const s = this.spec, style = s.ribs
    if (style === 'smooth') return 0
    const g = s.groove, sin = Math.sin(a)
    // Ribs fade out toward both ends, on the belly, and before the fin channel, whose lips stay clean.
    const fade = smooth(this.z0 + .12, this.z0 + .6, z) * (1 - smooth(this.z1 - .5, this.z1 - .1, z)) * smooth(-.45, -.05, sin)
      * (z > g.z0 - .1 && z < g.z1 + .1 ? smooth(g.outer * 1.1, g.outer * 2, flank(a)) : 1)
    if (fade <= 0) return 0
    const ridge = (phase: number, sharp: number) => (.5 + .5 * Math.cos(TAU * phase)) ** sharp
    // Chambers: growth lines that crowd toward the tail and lean forward over the crown, as a nautilus shell's do.
    const chambers = ridge(6.5 * Math.log(1 + (this.z1 - z) * 1.4) + .3 * Math.abs(sin), 4)
    if (style === 'chambers') return s.ribHeight * fade * chambers
    if (style === 'pleats') return s.ribHeight * fade * smooth(0, .35, sin) * ridge((9 * a + .5 * Math.sin(z * 1.8)) / TAU, 5)
    // Spiral: one whorl coiled over the dome as seen from above, the chambers taking over away from it.
    const whorl = this.whorl(z, a, px)
    const coil = ridge(whorl.phase, 3)
    return s.ribHeight * fade * (whorl.weight * coil * 1.15 + (1 - whorl.weight) * chambers)
  }

  /** Where a point of the back lies on the dome's coil: how much of it is whorl, and the coil's phase there. */
  private whorl(z: number, a: number, px: number): { weight: number; phase: number } {
    const u = z - WHORL.z, v = px * 1.25, rho = Math.hypot(u, v) + .08
    return { weight: (1 - smooth(WHORL.reach * .6, WHORL.reach, rho)) * smooth(.15, .5, Math.sin(a)), phase: (Math.atan2(v, u) - Math.log(rho) / .22) / TAU }
  }

  /**
   * The shell's marking at a point of the skin, 0 (ground colour) to 1 (full stripe): a nautilus's
   * bands between its growth lines, a cuttlefish's zebra over its pleats, a whorl's coil, or the
   * plain darker back of a smooth body. Faded out on the belly and toward the nose.
   */
  tone(z: number, a: number): number {
    const style = this.spec.ribs, sin = Math.sin(a), back = smooth(-.05, .4, sin), aft = smooth(this.z0 + .25, this.z0 + 1.1, z)
    const band = (phase: number, sharp: number) => (.5 + .5 * Math.cos(TAU * phase)) ** sharp
    if (style === 'smooth') return .75 * smooth(.15, .95, sin)
    if (style === 'pleats') return back * aft * smooth(.25, .6, band(z * 2.4 + .22 * Math.sin(a * 5) + .1 * Math.sin(z * 6 + a * 3), 1.4))
    const chambers = smooth(.3, .62, band(6.5 * Math.log(1 + (this.z1 - z) * 1.4) + .3 * Math.abs(sin) + .5 + .06 * Math.sin(a * 7 + z * 3), 1.2))
    if (style === 'chambers') return back * aft * chambers
    const whorl = this.whorl(z, a, this.point(z, a, 0, true, this.scratch).x)
    return whorl.weight * smooth(.3, .6, band(whorl.phase + .5, 1.2)) + (1 - whorl.weight) * back * aft * chambers
  }

  /** Lofts rings whose points came from (z, angle) pairs, and paints the marking on as the `tone` attribute. */
  private skin(rings: THREE.Vector3[][], at: [number, number][][], open = false): THREE.BufferGeometry {
    const geometry = open ? loft(rings, false, false, false, { open: true }) : loft(rings)
    const n = rings[0].length, w = open ? n : n + 1, count = geometry.getAttribute('position').count, tone = new Float32Array(count)
    for (let j = 0; j < rings.length; j++) for (let i = 0; i < w; i++) { const [z, a] = at[j][i % n]; tone[j * w + i] = this.tone(z, a) }
    // The end caps take the marking of the ring they close.
    for (let k = rings.length * w; k < count; k++) { const j = k < rings.length * w + n + 1 ? 0 : rings.length - 1; const [z, a] = at[j][0]; tone[k] = this.tone(z, a) }
    geometry.setAttribute('tone', new THREE.BufferAttribute(tone, 1))
    return geometry
  }

  /**
   * A point of the skin, `off` metres out from it. `raw` leaves the fin channel out: the surface
   * a closed fairing panel lies on.
   */
  point(z: number, a: number, off = 0, raw = false, out = new V()): THREE.Vector3 {
    const [w, t, b, y, e] = this.at(z), p = 2 / Math.max(e, 1.2), c = Math.cos(a), s = Math.sin(a)
    const px = w * Math.sign(c) * Math.abs(c) ** p, py = (s >= 0 ? t : b) * Math.sign(s) * Math.abs(s) ** p
    const l = Math.hypot(px, py) || 1, d = this.rib(z, a, px) - (raw ? 0 : this.grooveDepth(z, a)) + off
    return out.set(px + px / l * d, y + py + py / l * d, z)
  }

  /** The skin's outward direction, in the plane of the section. */
  normal(z: number, a: number, out = new V()): THREE.Vector3 {
    const p = this.point(z, a + .02, 0, true), q = this.point(z, a - .02, 0, true)
    out.set(p.y - q.y, -(p.x - q.x), 0).normalize()
    const at = this.point(z, a, 0, true)
    if (out.x * at.x + out.y * (at.y - this.at(z)[3]) < 0) out.negate()
    return out
  }

  /**
   * How far inside the skin a point is, metres (negative outside). Measured along the line from
   * the section's centre, which is what a panel swinging clear of the hull needs.
   */
  depth(p: THREE.Vector3): number {
    if (p.z < this.z0 || p.z > this.z1) return -1
    const [w, t, b, y, e] = this.at(p.z), dx = Math.abs(p.x), dy = p.y - y, h = dy >= 0 ? t : b
    const a = Math.atan2(Math.sign(dy) * (Math.abs(dy) / h) ** (e / 2), (dx / w) ** (e / 2))
    const skin = this.point(p.z, a, 0, false, this.scratch)
    return Math.hypot(skin.x, skin.y - y) - Math.hypot(dx, dy)
  }
  private readonly scratch = new V()

  /** Height of the upper skin over a point of the plan (x, z); the keel side with `under`. */
  heightAt(x: number, z: number, under = false): number {
    let lo = 0, hi = Math.PI / 2
    for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (this.point(z, under ? -mid : mid, 0, true, this.scratch).x > Math.abs(x)) lo = mid; else hi = mid }
    return this.point(z, under ? -lo : lo, 0, true, this.scratch).y
  }

  /** The shell: one welded surface, finely divided round each flank so the channel's lips are clean. */
  geometry(stations = 168): THREE.BufferGeometry {
    const g = this.spec.groove, k = g.outer / .2
    const angles: number[] = []
    for (let i = 0; i < 96; i++) angles.push(i / 96 * TAU)
    for (const centre of [0, Math.PI]) for (const o of [0, .03, .06, .09, .11, .13, .15, .17, .19, .21, .24, .28]) { angles.push(centre + o * k); if (o) angles.push((centre - o * k + TAU) % TAU) }
    angles.sort((p, q) => p - q)
    const list = angles.filter((a, i) => i === 0 || a - angles[i - 1] > .012)
    const rings: THREE.Vector3[][] = [], at: [number, number][][] = []
    for (let j = 0; j <= stations; j++) {
      // Stations crowd toward the nose and tail, where the sections change fastest.
      const t = j / stations, z = this.z0 + (this.z1 - this.z0) * (t - .3 * Math.sin(TAU * t) / TAU)
      rings.push(list.map(a => this.point(z, a))); at.push(list.map(a => [z, a]))
    }
    return this.skin(rings, at)
  }

  /** The floor of the fin channel as an open strip, a few millimetres proud of it, for its dark lining. */
  liner(): THREE.BufferGeometry {
    const g = this.spec.groove, rings: THREE.Vector3[][] = []
    for (let j = 0; j <= 64; j++) {
      const z = g.z0 + .1 + (g.z1 - g.z0 - .2) * j / 64
      rings.push(Array.from({ length: 7 }, (_, i) => this.point(z, (i / 6 * 2 - 1) * g.inner * 1.02, .003)))
    }
    return loft(rings, false, false, false, { open: true })
  }

  /**
   * A panel of the skin as a thin closed shell: between stations zA and zB and angles a0 and
   * a1 (which may vary along it), its outer face `lift + thick` off the raw skin and its inner
   * face `lift` off it, or down in the fin channel when `lift` is negative. Returned in the
   * frame of a hinge along its top or bottom edge: the frame's z axis is the hinge line.
   */
  panel(zA: number, zB: number, edges: (s: number) => [number, number], o: { lift?: number; thick?: number; hinge: 'top' | 'bottom' | 'corner'; round?: number }): { geometry: THREE.BufferGeometry; frame: THREE.Matrix4; sign: number } {
    const along = 12, across = 10, lift = o.lift ?? 0, thick = o.thick ?? .012, round = o.round ?? 0
    const outer: THREE.Vector3[][] = [], inner: THREE.Vector3[][] = [], at: [number, number][][] = []
    for (let j = 0; j <= along; j++) {
      const s = j / along, z = zA + (zB - zA) * s, [a0, a1] = edges(s)
      const rowOut: THREE.Vector3[] = [], rowIn: THREE.Vector3[] = [], rowAt: [number, number][] = []
      for (let i = 0; i <= across; i++) {
        const u = i / across, a = a0 + (a1 - a0) * u
        rowAt.push([z, a])
        // A proud panel thins to a soft edge all round; a flush one fills the channel's mouth.
        const edge = round ? Math.min(1, (Math.sin(Math.PI * u) * Math.sin(Math.PI * s)) ** round * 1.6 + .12) : 1
        if (lift >= 0) { rowOut.push(this.point(z, a, lift + thick * edge, true)); rowIn.push(this.point(z, a, lift, true)) }
        else { rowOut.push(this.point(z, a, 0, true)); rowIn.push(this.point(z, a, -Math.min(thick, this.grooveDepth(z, a) * .9 + .0005), true)) }
      }
      outer.push(rowOut); inner.push(rowIn); at.push([...rowAt, ...rowAt.slice().reverse()])
    }
    // The hinge line, and a frame with it as z.
    // A 'corner' panel is not hinged: its frame is the craft's own, moved to its fore corner nearest the crown.
    if (o.hinge === 'corner') {
      const corner = inner[0][across], rings = outer.map((row, j) => [...row, ...inner[j].slice().reverse()].map(p => p.clone().sub(corner)))
      return { geometry: this.skin(rings, at), frame: new THREE.Matrix4().setPosition(corner), sign: 1 }
    }
    const [h0, h1] = o.hinge === 'top' ? [outer[0][across], outer[along][across]] : [outer[0][0], outer[along][0]]
    const zAxis = h1.clone().sub(h0).normalize(), xAxis = new V().crossVectors(new V(0, 1, 0), zAxis).normalize()
    const yAxis = new V().crossVectors(zAxis, xAxis)
    const frame = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(h0), inverse = frame.clone().invert()
    const rings = outer.map((row, j) => [...row, ...inner[j].slice().reverse()].map(p => p.clone().applyMatrix4(inverse)))
    // Which way round the hinge swings the panel's middle outward, away from the hull.
    const mid = outer[along >> 1][o.hinge === 'top' ? 0 : across]
    const swing = new V().crossVectors(zAxis, mid.clone().sub(h0)), away = this.normal((zA + zB) / 2, (edges(.5)[0] + edges(.5)[1]) / 2)
    return { geometry: this.skin(rings, at), frame, sign: swing.dot(away) >= 0 ? 1 : -1 }
  }
}
