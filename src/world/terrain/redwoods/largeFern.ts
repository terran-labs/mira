import { BufferGeometry, Color, Float32BufferAttribute, Vector3, type Node } from 'three/webgpu'
import { float, fwidth, mix, positionView, smoothstep, uv, vec3 } from 'three/tsl'
import { rng } from '../noise'
import { DEFAULT_REDWOOD_LOOK, REDWOOD_LOOKS, type RedwoodLook } from './redwoodLook'

export type FernLevel = 'near' | 'mid' | 'far'

/**
 * Cut opposing ranks of pinnae out of a folded frond. Across each half
 * the leaflets sweep forward, then narrow and round off at the edge.
 * Take the derivative before wrapping. Foreshortening alone must never
 * fill the gaps close to the camera, even on a low resolution phone.
 *
 * Thirty one leaflets a side read well from a car length, but a frond at the lens looked cut from
 * green paper. Within three metres of the eye each one parts into three narrow leaflets with a
 * toothed edge and a fold along the middle. It costs no triangles, and beyond that nothing changes.
 */
export function fernSurface(distance: Node<'float'>) {
  const t = uv().x, side = uv().y, s = side.abs()
  const phase = t.mul(31).sub(s.mul(s.mul(0.78).add(0.4))).add(side.mul(0.16))
  const pixel = fwidth(phase), sidePixel = fwidth(side).toVar()
  const gap = phase.fract().sub(0.5).abs()
  const s2 = s.mul(s)
  const halfWidth = float(0.29).sub(s2.mul(0.055)).sub(s2.mul(s2).mul(s2).mul(0.265))
  // How far the leaflets have parted: by this pixel's own distance, and only where three fit its size.
  const parted = float(1).sub(smoothstep(1.4, 3, positionView.length())).mul(float(1).sub(smoothstep(0.06, 0.16, pixel))).mul(smoothstep(0, 0.1, t))
  const across = phase.mul(3).fract().sub(0.5)
  // Eleven teeth a side, gone before one is as small as two pixels, so they cannot crawl.
  const teeth = s.mul(11).fract().sub(0.5).abs().sub(0.25).mul(float(1).sub(smoothstep(0.15, 0.4, sidePixel.mul(11)))).add(0.25).mul(0.1)
  const narrow = halfWidth.mul(1.16).sub(across.abs()).sub(teeth).div(3)
  const leaflet = mix(halfWidth.sub(gap), narrow, parted).min(t.sub(0.1).mul(12))
  const separate = leaflet.max(float(0.045).sub(s).mul(float(3).sub(parted.mul(1.6)))).div(pixel.clamp(0.002, 0.23)).add(0.5).clamp()
  const blade = float(0.48).sub(s).div(sidePixel.clamp(0.02, 0.5)).add(0.5).clamp()
  const distant = smoothstep(5, 13, distance)
  const close = distant.mul(smoothstep(0.12, 0.45, pixel))
  // The filled blade includes the shade between leaflets. Keep its
  // base darkest and carry the same value through both mesh changes.
  const shade = mix(float(1), t.mul(0.43).add(0.43), distant)
  // One half of each narrow leaflet catches more light than the other, and its foot sits in shade.
  // The numbers keep a frond's average brightness where the broad leaflets had it.
  const fold = smoothstep(-0.1, 0.1, across.mul(side.sign())).mul(0.35).add(0.845).mul(mix(0.82, 1.07, smoothstep(0.02, 0.5, s)))
  return { coverage: mix(separate, blade, close), color: vec3(shade.mul(mix(1, fold, parted))) }
}

/** Steps along the common frond curve. */
const WALK = 40

/**
 * A sword fern: a fountain of arching fronds, one old straw-brown one lying low, and in its middle
 * a few short furled crosiers. "Large graceful ferns" were the owner's words (#1044), so the arch
 * matters as much as the size. A clump stands about 0.4 as tall as it is wide (the Alpine lead, 24
 * December 2026: a taller vase, half as tall as wide, stood to a buggy's roof and hid it beside a
 * stump). Walk the same curved rachis at every distance. A frond's pitch falls all the way along
 * it, slowly at first and faster toward the tip, so it rises, arches over and its tip hangs.
 *
 * Near and middle follow one folded ribbon at different resolutions. At
 * distance three straight sections hold the same arch and green area.
 */
export function largeFern(seed: number, level: FernLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const { fern, foliage } = REDWOOD_LOOKS[look]
  const random = rng(seed)
  const positions: number[] = [], colors: number[] = [], coords: number[] = [], normals: number[] = []
  const vertex = (p: number[], c: Color, t = 0, side = 0, n?: Vector3) => {
    positions.push(...p)
    colors.push(c.r, c.g, c.b)
    coords.push(t, side)
    if (n) normals.push(n.x, n.y, n.z)
  }
  const phase = random() * 2 * Math.PI
  const segments = level === 'near' ? 16 : 8
  const out = new Float32Array(WALK + 1), up = new Float32Array(WALK + 1)
  for (let i = 0; i < 22; i++) {
    // One frond a plant at most is last year's: straw brown and lying low.
    const old = i === 0
    const heading = phase + i * 2.4 + random() * 0.25
    const dx = Math.cos(heading), dz = Math.sin(heading)
    const length = (1.6 * fern + 0.34 * random()) * (old ? 0.85 : 1)
    // The outer fronds leave at about 56 degrees and hang past 50 at the tip; the inner ones stand
    // nearly upright and only nod, which is what gives the clump its height.
    const pitch = old ? 0.5 : 0.95 + i * 0.027
    const bend = old ? 0.95 : pitch + 0.9 - i * 0.028 + random() * 0.13
    const twist = random() * 1.6 - 0.8
    // The rachis, walked once: how far out and how far up it is at each step along it.
    for (let k = 0; k < WALK; k++) {
      const m = (k + 0.5) / WALK, a = pitch - bend * (0.3 * m + 0.7 * m * m)
      out[k + 1] = out[k] + Math.cos(a) * length / WALK
      up[k + 1] = up[k] + Math.sin(a) * length / WALK
    }
    const point = (t: number, side = 0, droop = 0) => {
      const f = Math.min(1, Math.max(0, t)) * WALK, k = Math.min(WALK - 1, Math.floor(f)), m = f - k
      const r = out[k] + (out[k + 1] - out[k]) * m
      const y = up[k] + (up[k + 1] - up[k]) * m
      const cross = side + twist * 0.28 * t * t
      return [dx * r - dz * cross, y + side * twist * t - droop, dz * r + dx * cross]
    }
    const span = (t: number) => 0.18 * fern * Math.sin(Math.PI * t ** 0.74) ** 0.8
    const dark = new Color(old ? 0x43361f : 0x14381e)
    const light = new Color(old ? 0x7d6f4a : 0x528b3e).multiplyScalar(old ? 1 : foliage)
    // Keep normals continuous through the arch. The outer edges curl
    // down slightly on both sides of the central rib.
    const station = (t: number, side: number) => {
      const far = level === 'far'
      const width = 0.009 * (1 - t) + (far ? 0.72 : 0.91) * span(t)
      const p = point(t, side * width, Math.abs(side) * width * 0.23)
      const tangent = new Vector3().fromArray(point(t + 0.01)).sub(new Vector3().fromArray(point(t - 0.01)))
      const n = new Vector3(-dz, twist * t - side * 0.34, dx).cross(tangent).normalize()
      const color = dark.clone().lerp(light, 0.14 + t * 0.55 + (far ? 0.13 : side ? 0.23 : 0.03))
      return () => vertex(p, color, t, far ? side * 0.86 : side, n)
    }
    if (level === 'far') {
      // Three triangles follow the rise, crest and droop. Stagger the
      // two edges along the arch to keep the area of a filled frond.
      const a = station(0, 0), b = station(0.34, -1), c = station(0.52, 1)
      const d = station(0.75, -1), e = station(1, 0)
      a(); c(); b()
      b(); c(); d()
      d(); c(); e()
      continue
    }
    const sides = [-1, 0, 1]
    let from = sides.map(s => station(0, s))
    for (let k = 1; k <= segments; k++) {
      const to = sides.map(s => station(k / segments, s))
      for (let j = 1; j < sides.length; j++) {
        from[j - 1](); from[j]()
        if (k === segments) {
          to[1]() // The two halves end at one point.
        } else {
          to[j - 1]()
          from[j](); to[j](); to[j - 1]()
        }
      }
      from = to
    }
  }
  // New fronds in the middle of the crown: a few short furled crosiers, green-brown, well below the
  // arch of the open fronds. (One tall pale frond stood here and read as a flower stalk: the Alpine
  // lead, 24 December 2026.) Too small to show far off, so the far form has none.
  if (level !== 'far') {
    const steps = level === 'near' ? 12 : 5
    const dark = new Color(0x3b3217), light = new Color(0x6c6a30).multiplyScalar(foliage)
    for (let i = 0; i < 3; i++) {
      const heading = phase + 1.1 + i * 2.2 + random() * 0.5
      const dx = Math.cos(heading), dz = Math.sin(heading)
      const stride = (0.26 + 0.16 * random()) * fern * 1.35 / steps
      // The stalk leans a little out of the crown, then its top half winds inward on itself.
      let r = 0.02 + 0.02 * i, y = 0, a = Math.PI / 2 - (0.2 + 0.2 * random())
      let winding = 0
      for (let k = 0; k < steps; k++) winding += Math.max(0, (k + 0.5) / steps - 0.5)
      // Each station: the middle of the stalk, then its half width across and within its own plane.
      const station = (wind: number) => {
        const w = (0.016 + 0.012 * wind) * fern
        return { at: [dx * r, y, dz * r], across: [-dz * w, 0, dx * w], within: [-dx * Math.sin(a) * w, Math.cos(a) * w, -dz * Math.sin(a) * w] }
      }
      const offset = (p: number[], d: number[], sign: number) => [p[0] + d[0] * sign, p[1] + d[1] * sign, p[2] + d[2] * sign]
      let from = station(0)
      for (let k = 0; k < steps; k++) {
        const wind = Math.max(0, (k + 0.5) / steps - 0.5)
        a += 4.6 * wind / winding
        const ds = stride * (1 - 1.24 * wind)
        r += Math.cos(a) * ds
        y += Math.sin(a) * ds
        const to = station(2 * wind)
        const t = k / steps, u = (k + 1) / steps
        const c0 = dark.clone().lerp(light, t), c1 = dark.clone().lerp(light, u)
        // Two ribbons crossed, so the coil shows from the side and the stalk from the front.
        for (const way of ['across', 'within'] as const) {
          const a = offset(from.at, from[way], -1), b = offset(from.at, from[way], 1)
          const c = offset(to.at, to[way], -1), d = offset(to.at, to[way], 1)
          vertex(a, c0); vertex(b, c0); vertex(c, c1)
          vertex(b, c0); vertex(d, c1); vertex(c, c1)
        }
        from = to
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.name = `grove-fern-${level}`
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new Float32BufferAttribute(coords, 2))
  // The crossed stalks keep their geometric normals.
  geometry.computeVertexNormals()
  geometry.getAttribute('normal').array.set(normals)
  return geometry
}
