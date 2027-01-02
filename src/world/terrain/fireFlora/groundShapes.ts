/** Small relatives of Fire's trees, for soil in the ground cover grid (#1992).
 * Dimensions are metres at unit scale. Even the tallest fiddlehead fits the
 * cover's 60 cm ceiling after the planter's 1.06 maximum scale. */
import { Color, Float32BufferAttribute, InstancedBufferGeometry, Vector3 as V } from 'three/webgpu'
import { rng } from '../noise'

const { sin, cos, PI } = Math
const golden = 2.399963
const heart = new Color(0x112e27), bronze = new Color(0x60462e)
const jade = new Color(0x345843), teal = new Color(0x2c504a), spring = new Color(0x8ebc64)
// Parent colours from CRETACEOUS_FIRE_INK in surface.ts. Keep its texture
// and shader dependencies out of the ground cover generator.
const bark = new Color(0x25231e), sage = new Color(0x3b5733), young = new Color(0x687b46)
const fernHeart = new Color(0x1d3226), fern = new Color(0x384f2f), fernRim = new Color(0x526232)
const rush = new Color(0x404e3e), moss = new Color(0x2d4325), mossLight = new Color(0x394e29)
const mix = (a: Color, b: Color, t: number) => a.clone().lerp(b, t)
const tone = (c: Color, amount: number) => c.clone().multiplyScalar(amount)
const polar = (a: number, r: number, y: number, across = 0) =>
  new V(r * cos(a) - across * sin(a), y, r * sin(a) + across * cos(a))

type Vertex = [V, Color, number?]
type Level = 'near' | 'middle' | 'far'

// Ground cover lights with the local soil normal. Roll the colour gently
// across each leaf or stem, without baking in a direction for the sun.
class Cover {
  pos: number[] = []
  col: number[] = []
  shape: number[] = []

  private readonly height: number
  private readonly tint: number

  constructor(height: number, tint: number) {
    this.height = height
    this.tint = tint
  }

  tri(...vertices: [Vertex, Vertex, Vertex]) {
    for (const [p, c, share = 1] of vertices) {
      this.pos.push(p.x, p.y, p.z)
      this.col.push(c.r, c.g, c.b)
      const h = Math.min(1, Math.max(0, p.y / this.height))
      const root = Math.min(1, h * 5)
      this.shape.push(h * h, this.tint, 0, share * root * root * (3 - 2 * root))
    }
  }

  build() {
    const g = new InstancedBufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3))
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3))
    g.setAttribute('aShape', new Float32BufferAttribute(this.shape, 4))
    return g
  }
}

// The same skeleton and random sequence at every resolution. Only the
// divisions between joints and the smaller leaves change.
function forms(seed: number, height: number, draw: (b: Cover, level: Level, rand: () => number) => void, tint = 0.55) {
  function make(level: Level) {
    const b = new Cover(height, tint)
    draw(b, level, rng(seed))
    return b.build()
  }
  return { geometry: make('near'), middle: make('middle'), far: make('far') }
}

// A taper swept between pairs of margins, ending in a single point.
function blade(b: Cover, steps: number, point: (t: number, side: number) => Vertex) {
  let l = point(0, -1), r = point(0, 1)
  for (let j = 1; j < steps; j++) {
    const nextL = point(j / steps, -1), nextR = point(j / steps, 1)
    b.tri(l, r, nextL)
    b.tri(r, nextR, nextL)
    l = nextL
    r = nextR
  }
  b.tri(l, r, point(1, 0))
}

/** Pinnate leaves. Each pinna grows forward along the arch before rolling
 * down at its lip. The young palm has shorter, stiffer pairs than the fern. */
function feather(b: Cover, level: Level, a: number, spine: (t: number) => V, width: number, ink: Color, palm: boolean, old: boolean, extra = false) {
  const far = level === 'far', near = level === 'near'
  const pairs = (near ? (palm ? 3 : 5) : (palm ? 2 : 3)) + (extra ? 1 : 0)
  const steps = far ? (extra && old ? 3 : 2) : near ? 5 : palm ? 2 : 3
  const span = (t: number) => width * (palm ? sin(PI * t) ** 0.68 : Math.min(1, 0.51 + 2 * t) * (1 - t ** 1.6))
  const hue = (t: number) => {
    const base = mix(palm ? new Color(0x142218) : fernHeart, ink, Math.min(1, t * 3))
    if (old && t > 0.5) return mix(base, bronze, Math.min(1, 2.7 * (t - 0.5)))
    return tone(mix(base, palm ? young : fernRim, 0.26 * t ** 3), 0.53 + 0.47 * Math.min(1, t * 2.55))
  }
  blade(b, steps, (t, s) => {
    const half = width * 0.065 * (1 - t) + span(t) * (far ? 0.72 : near ? 0.066 : 0.105)
    return [spine(t).add(polar(a, 0, 0, s * half)), tone(hue(t), far ? (palm ? 1.02 : 1) : 1.12)]
  })
  if (far) return
  for (let j = 0; j < pairs; j++) {
    for (const s of [-1, 1]) {
      const t = 0.18 + 0.76 * (j + (s > 0 ? 0.14 : 0)) / pairs
      const w = span(t), pitch = 0.76 / pairs
      const pin = (u: number, v: number): Vertex => {
        // Interpolate on the actual rib so the leaf stays attached even
        // when the middle mesh has fewer bends than the growing curve.
        const along = Math.min(1, t + pitch * v), n = Math.min(steps - 1, Math.floor(along * steps))
        const p = spine(n / steps).lerp(spine((n + 1) / steps), along * steps - n)
        p.add(polar(a, 0, w * u * (0.46 - 0.64 * u), w * s * u))
        // Ease the last few millimetres into the local soil colour using
        // the cover shader's cubic blend. Keep the centre of each pinna opaque.
        const edge = u === 1 ? 0.12 : u > 0 ? 0.46 : 1
        return [p, tone(hue(along), 0.78 + 0.26 * u), edge]
      }
      const root = pin(0, 0), heel = pin(0, near ? 0.62 : 0.74), end = pin(1, near ? 1.32 : 1.08)
      const lip = near ? pin(0.71, 0.60) : pin(0.80, 0.51)
      b.tri(root, lip, heel)
      if (near) {
        const ridge = pin(0.76, 1.24)
        b.tri(heel, lip, ridge)
        b.tri(lip, end, ridge)
      } else b.tri(heel, lip, end)
    }
  }
}

export function groundFern(seed = 1, small = false) {
  const height = small ? 0.36 : 0.55, radius = small ? 0.47 : 0.64
  return forms(seed, height, (b, level, rand) => {
    for (let i = 0; i < 5; i++) {
      const a = i * 2 * PI / 5 + 0.32 * rand()
      const f = (i * 3 % 5) / 4, reach = radius * (1 - 0.23 * f - 0.07 * rand())
      const spine = (t: number) => polar(a + 0.17 * t, reach * t ** 1.37,
        -0.024 * (1 - t) + height * t * (1.98 + (small ? 0.655 : 0.39) * f - 1.69 * t))
      feather(b, level, a, spine, radius * 0.26, tone(fern, 0.84 + 0.24 * rand()), false, i === 0, small && i < 4)
    }
    if (small) return
    // A tight inward spiral in the plane of the new shoot.
    const a = 0.27 + rand() * 0.5
    const steps = level === 'near' ? 12 : level === 'middle' ? 9 : 2
    blade(b, steps, (t, s) => {
      if (level === 'far' && t === 1) return [polar(a, height * 0.12, height), fern]
      const u = (t * steps - 1) / (steps - 1)
      const angle = u * 2.34 * PI, r = 0.084 - 0.06 * u + s * 0.014
      const p = t === 0 ? polar(a, s * 0.016, -0.025) :
        polar(a, height * (0.12 - r * cos(angle)), height * (0.914 + r * sin(angle)), s * 0.008)
      return [p, mix(fern, bronze, t * t)]
    })
  }, 1 / 3) // A seeded fifth of the ferns take a cool hint of the planter tint.
}

// Three-sided internodes share the same shading at their edges. Each
// joint starts with a dark sheath and ends with a lighter stalk.
function tube(b: Cover, start: V, end: V, a: number, r: number, top: number, low: Color, high: Color) {
  const ring = (p: V, radius: number, ink: Color, i: number): Vertex =>
    [p.clone().add(polar(a + i * 2 * PI / 3, radius, 0)), tone(ink, i % 3 === 1 ? 1.21 : 0.85)]
  for (let i = 0; i < 3; i++) {
    const x = ring(start, r, low, i), y = ring(start, r, low, i + 1)
    const z = ring(end, top, high, i)
    b.tri(x, y, z)
    if (top) b.tri(y, ring(end, top, high, i + 1), z)
  }
}

export function horsetailStand(seed = 1) {
  return forms(seed, 0.54, (b, level, rand) => {
    const near = level === 'near'
    for (let i = 0; i < 8; i++) {
      const a = i * golden + rand() * 0.32, reach = 0.077 * Math.sqrt(i)
      const h = i === 0 ? 0.54 : 0.31 + 0.20 * rand()
      const axis = (t: number) => polar(a, reach * (0.85 + 0.36 * t), h * t - 0.035 * (1 - t))
      const cone = i === 0 || i === 3, leaf = mix(fern, rush, 0.62 + 0.38 * rand())
      const tip = mix(leaf, new Color(0x596449), near ? 0.42 : 0.29)
      if (level === 'far') {
        tube(b, axis(0), axis(1), a, 0.024, 0, tone(leaf, 0.83), tone(tip, 0.96))
        continue
      }
      const joint = 0.57 + 0.07 * sin(a)
      if (near) {
        tube(b, axis(0), axis(joint), a, 0.012, 0.009, fernHeart, leaf)
        tube(b, axis(joint), axis(joint + 0.028), a, 0.0105, 0.009, fernHeart, fernHeart)
        tube(b, axis(joint + 0.028), axis(cone ? 0.91 : 1), a, 0.009, cone ? 0.006 : 0, leaf, tip)
      } else {
        tube(b, axis(0), axis(cone ? 0.91 : 1), a, 0.015, cone ? 0.006 : 0, tone(leaf, 0.76), tone(tip, 0.90))
      }
      // Slender ascending branches, with a bend above the dark collar.
      for (let k = 0; k < 3; k++) {
        const dir = a + k * 2 * PI / 3
        const branch = (t: number, s: number): Vertex => [
          axis(joint).add(polar(dir, 0.056 * (1.5 * t - 0.5 * t * t), 0.078 * t * t, 0.006 * s)),
          mix(leaf, tip, t),
        ]
        if (near) {
          const bend = branch(0.57, -1)
          b.tri(branch(0, 0), bend, branch(0.57, 1))
          b.tri(bend, branch(0.57, 1), branch(1, 0))
          if (i % 2) continue
          const high = axis(0.78)
          b.tri([high, leaf], [high.clone().add(polar(dir, 0.025, 0.023, 0.006)), leaf],
            [high.clone().add(polar(dir, 0.037, 0.056)), tip])
        } else b.tri(branch(0, 0), branch(0.57, 1), branch(1, 0))
      }
      if (cone) {
        const tan = new Color(near ? 0x67593d : 0x615239)
        tube(b, axis(0.9), axis(0.96), a, 0.009, 0.016, new Color(0x524535), tan)
        if (near) tube(b, axis(0.96), axis(0.99), a, 0.016, 0.012, tan, tan)
        tube(b, axis(near ? 0.99 : 0.96), axis(1), a, near ? 0.012 : 0.016, 0, tan, tan)
      }
    }
  })
}

// The adult cycad's low feathered crown and a new leaf, or the rosette's
// cupped blades with hooked tips. Both grow in the parents' golden spiral.
export function seedling(seed = 1, kind: 'cycad' | 'rosette' = 'cycad') {
  const palm = kind === 'cycad'
  return forms(seed, 0.36, (b, level, rand) => {
    const near = level === 'near', far = level === 'far'
    if (palm) {
      const base = new V(0, -0.06, 0), neck = new V(0, 0.061, 0), top = new V(-0.035, 0.344, 0)
      if (near) {
        const waist = new V(0, 0.017, 0)
        tube(b, base, waist, 0, 0.056, 0.092, bark, new Color(0x52573b))
        tube(b, waist, neck, 0, 0.092, 0.036, bark, new Color(0x2c3620))
      } else if (!far) tube(b, base, neck, 0, 0.098, 0.049, bark, heart)
      tube(b, far ? base : neck, top, 0, 0.022, 0, sage, mix(young, spring, 0.58))
    }
    for (let i = 0; i < (palm ? 7 : 10); i++) {
      const a = golden * i + 0.15 * rand(), f = i / (palm ? 6 : 9)
      const reach = (0.39 - (palm ? 0.16 : 0.34) * f) * (0.9 + rand() * 0.14)
      const ink = mix(jade, teal, f)
      if (palm) {
        const spine = (t: number) => polar(a + 0.14 * t, reach * t,
          0.042 + 0.018 * f + 0.145 * sin(PI * t) + (0.207 * f + 0.015) * t)
        feather(b, level, a, spine, 0.092, mix(new Color(0x243b25), sage, 0.46 + 0.54 * f), true, i === 0)
      } else {
        // Roll both margins towards the centre, then turn the point back out.
        const point = (t: number, s: number): Vertex => {
          const w = (0.105 - 0.051 * f) * sin(PI * t) ** 0.83 * (1.28 - 0.66 * t)
          const keel = w * s * s * 0.49
          const r = reach * (1 - (1 - t) ** 1.43) + 0.05 * t ** 3 - keel * f
          const y = -0.002 * (1 - t) + (0.132 + 0.226 * sin(PI * f * 0.76)) * t ** 1.22 +
            0.047 * sin(PI * t) + keel * (1 - 0.5 * f)
          const c = i < 2 && t >= 0.5 ? mix(ink, bronze, (t - 0.5) * 2) :
            mix(mix(tone(heart, 0.58), ink, Math.min(1, t * 2)), young, t ** 4 * 0.16)
          return [polar(a + 0.29 * t, r, y, w * s), tone(c, near ? (s ? 1.16 : 0.85) : (s ? 1.03 : 0.75))]
        }
        const steps = far ? 2 : near && i >= 5 ? 3 : 4
        for (let j = 1; j < steps; j++) {
          const t = j / steps
          for (const s of [-1, 1]) {
            const l = point(t, s), r = point(t, near ? 0 : -s)
            if (j === 1) b.tri(point(0, 0), l, r)
            else {
              const prev = point((j - 1) / steps, s)
              b.tri(prev, l, r)
              b.tri(prev, r, point((j - 1) / steps, near ? 0 : -s))
            }
            if (j === steps - 1) b.tri(l, r, point(1, 0))
            if (!near) break
          }
        }
      }
    }
  })
}

/** Six small lobes around a taller central cushion. Subdivide a hexagon
 * into triangular beds so adjacent lobes meet and the whole rim is buried. */
export function clubMoss(seed = 1) {
  return forms(seed, 0.14, (b, level, rand) => {
    const near = level === 'near', far = level === 'far'
    const lobes = Array.from({ length: 6 }, () => ({
      radius: 0.297 + 0.013 * rand(), height: 0.057 + 0.029 * rand(), ink: tone(moss, 0.86 + 0.24 * rand()),
    }))
    const rows = far ? 2 : 3
    for (let i = 0; i < 6; i++) {
      const a = i * PI / 3, l = lobes[i], r = lobes[(i + 1) % 6]
      const at = (j: number, k: number): Vertex => {
        if (!j) return [new V(0, far ? 0.14 : 0.117, 0), moss]
        const t = j / rows, u = k / j, valley = 4 * u * (1 - u)
        const h = j === rows ? -0.009 : j === 1 && !far ? 0.098 :
          l.height * (1 - u) + r.height * u - 0.024 * valley
        const cleft = 0.13 + 0.055 * cos(i * golden)
        const edge = j === rows ? 1 - cleft * valley + 0.023 * sin((i + u) * PI * 7 / 3) : 1
        const radius = (l.radius * (1 - u) + r.radius * u) * t * edge * (j === 2 && !far ? 1 - 0.11 * valley : 1)
        const p = polar(a + u * PI / 3, radius, h)
        const ink = mix(l.ink, r.ink, u)
        // Fade the outer slope as well as its buried edge. Each lobe
        // blends earlier at the hollow between it and its neighbour.
        const share = !far && j === 2 ? 0.34 - (cleft + 0.08) * valley : 1
        return [p, tone(ink, far ? 0.98 : 1 - 0.23 * valley), share]
      }
      if (far) {
        b.tri(at(0, 0), at(1, 0), at(1, 1))
        b.tri(at(1, 0), at(2, 0), at(2, 2))
        b.tri(at(1, 0), at(2, 2), at(1, 1))
        continue
      }
      for (let j = 0; j < rows; j++) {
        for (let k = 0; k <= j; k++) {
          b.tri(at(j, k), at(j + 1, k), at(j + 1, k + 1))
          if (k < j) b.tri(at(j, k), at(j + 1, k + 1), at(j, k + 1))
        }
      }
      // Wide feet overlap along each lobe. A broad top edge on the phone
      // and a shallow rounded cap up close keep the nap short and blunt.
      for (let n = 0; n < (near ? 9 : 6); n++) {
        const [p, ink] = at(n % 3 === 0 ? 1 : 2, n % 3 === 2 ? 1 : 0)
        const dir = a + n * golden
        const foot = p.add(polar(dir, n < 3 ? 0 : 0.04, -0.014))
        const h = n === 0 && !i ? 0.14 : Math.min(0.135, foot.y + 0.031 + 0.016 * (0.5 + 0.5 * cos(dir)))
        const point = (s: number, t: number): Vertex => [
          foot.clone().add(polar(dir, 0.013 * t * t, t * (h - foot.y), s * (0.032 - 0.015 * t))),
          mix(ink, mossLight, 0.66 * t), 0.28 + 0.52 * t,
        ]
        const left = point(-1, 0), right = point(1, 0)
        const l = point(-1, near ? 0.86 : 1), r = point(1, near ? 0.86 : 0.94)
        b.tri(left, right, l)
        b.tri(right, r, l)
        if (near) b.tri(l, r, point(0, 1))
      }
    }
  })
}
