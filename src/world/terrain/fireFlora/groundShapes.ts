/** Small relatives of Fire's trees, for soil in the ground cover grid (#1992).
 * Dimensions are metres at unit scale. Even the tallest fiddlehead fits the
 * cover's 60 cm ceiling after the planter's 1.06 maximum scale. */
import { Color, Float32BufferAttribute, InstancedBufferGeometry, Vector3 as V } from 'three/webgpu'
import { rng } from '../noise'

const { sin, cos, PI } = Math
const golden = 2.399963
const heart = new Color(0x112e27), bronze = new Color(0x865333)
const jade = new Color(0x237052), teal = new Color(0x16615a), spring = new Color(0x8ebc64)
const mix = (a: Color, b: Color, t: number) => a.clone().lerp(b, t)
const tone = (c: Color, amount: number) => c.clone().multiplyScalar(amount)
const polar = (a: number, r: number, y: number, across = 0) =>
  new V(r * cos(a) - across * sin(a), y, r * sin(a) + across * cos(a))

type Vertex = [V, Color]
type Level = 'near' | 'middle' | 'far'

// Ground cover lights with the local soil normal. Roll the colour gently
// across each leaf or stem, without baking in a direction for the sun.
class Cover {
  pos: number[] = []
  col: number[] = []
  shape: number[] = []

  tri(...vertices: [Vertex, Vertex, Vertex]) {
    for (const [p, c] of vertices) {
      this.pos.push(p.x, p.y, p.z)
      this.col.push(c.r, c.g, c.b)
    }
  }

  build(height: number) {
    const g = new InstancedBufferGeometry()
    for (let i = 1; i < this.pos.length; i += 3) {
      const h = Math.min(1, Math.max(0, this.pos[i] / height))
      const root = Math.min(1, h * 5)
      this.shape.push(h * h, 0.55, 0, root * root * (3 - 2 * root))
    }
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3))
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3))
    g.setAttribute('aShape', new Float32BufferAttribute(this.shape, 4))
    return g
  }
}

// The same skeleton and random sequence at every resolution. Only the
// divisions between joints and the smaller leaves change.
function forms(seed: number, height: number, draw: (b: Cover, level: Level, rand: () => number) => void) {
  function make(level: Level) {
    const b = new Cover()
    draw(b, level, rng(seed))
    return b.build(height)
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
function feather(b: Cover, level: Level, a: number, spine: (t: number) => V, width: number, ink: Color, palm: boolean) {
  const far = level === 'far', near = level === 'near'
  const pairs = near ? (palm ? 3 : 5) : (palm ? 2 : 3)
  const steps = far ? 2 : near ? 5 : palm ? 2 : 3
  const span = (t: number) => width * sin(PI * t) ** 0.68
  const hue = (t: number) => mix(mix(heart, ink, Math.min(1, t * 3)), spring, 0.32 * t ** 3)
  blade(b, steps, (t, s) => {
    const half = width * 0.065 * (1 - t) + span(t) * (far ? 0.72 : near ? 0.066 : 0.105)
    return [spine(t).add(polar(a, 0, 0, s * half)), tone(hue(t), far ? 1 : 1.12)]
  })
  if (far) return
  for (let j = 0; j < pairs; j++) {
    for (const s of [-1, 1]) {
      const t = 0.16 + 0.69 * (j + (s > 0 ? 0.14 : 0)) / pairs
      const w = span(t), pitch = 0.69 / pairs
      const pin = (u: number, v: number): Vertex => {
        // Interpolate on the actual rib so the leaf stays attached even
        // when the middle mesh has fewer bends than the growing curve.
        const along = Math.min(1, t + pitch * v), n = Math.min(steps - 1, Math.floor(along * steps))
        const p = spine(n / steps).lerp(spine((n + 1) / steps), along * steps - n)
        p.add(polar(a, 0, w * u * (0.46 - 0.64 * u), w * s * u))
        return [p, tone(hue(t + pitch * v), 0.75 + 0.41 * u)]
      }
      const root = pin(0, 0), heel = pin(0, near ? 0.62 : 0.74), end = pin(1, near ? 1.32 : 1.08)
      const lip = near ? pin(0.71, 0.60) : pin(0.92, 0.55)
      b.tri(root, lip, heel)
      if (near) {
        const ridge = pin(0.85, 1.33)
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
        -0.024 * (1 - t) + height * t * (1.98 + 0.39 * f - 1.69 * t))
      feather(b, level, a, spine, radius * 0.24, i === 0 ? mix(jade, bronze, 0.43) : mix(teal, jade, rand()), false)
    }
    // A tight inward spiral in the plane of the new shoot.
    const a = 0.27 + rand() * 0.5
    const steps = level === 'near' ? 12 : level === 'middle' ? 9 : 2
    blade(b, steps, (t, s) => {
      if (level === 'far' && t === 1) return [polar(a, height * 0.18, height), spring]
      const u = (t * steps - 1) / (steps - 1)
      const angle = u * 2.34 * PI, r = 0.127 - 0.09 * u + s * 0.021
      const p = t === 0 ? polar(a, s * 0.024, -0.025) :
        polar(a, height * (0.18 - r * cos(angle)), height * (0.870 + r * sin(angle)), s * 0.008)
      return [p, mix(heart, new Color(0xb89d53), t === 0 ? 0 : 0.34 + 0.66 * t)]
    })
  })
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
    for (let i = 0; i < 6; i++) {
      const a = i * golden + rand() * 0.32, reach = 0.078 * Math.sqrt(i)
      const h = i === 0 ? 0.54 : 0.32 + 0.19 * rand()
      const axis = (t: number) => polar(a, reach * (0.83 + 0.42 * t * t), h * t - 0.035 * (1 - t))
      const cone = i === 0 || i === 3, leaf = mix(jade, teal, rand())
      const tip = cone ? new Color(0xe3ad5e) : mix(leaf, spring, 0.47)
      if (level === 'far') {
        tube(b, axis(0), axis(1), a, 0.032, 0, leaf, tip)
        continue
      }
      const near = level === 'near', joints = near ? 3 : 1
      for (let j = 0; j < joints; j++) {
        const t = 0.86 * (j + 1) / joints
        const p = axis(t)
        const start = 0.86 * j / joints, r = 0.014 - 0.006 * start
        if (j > 0) tube(b, axis(start), axis(start + 0.032), a, r * 1.19, r, heart, heart)
        if (near && j === 2 && !cone) {
          tube(b, axis(start + 0.032), axis(1), a, r, 0, leaf, tip)
          continue
        }
        tube(b, axis(j ? start + 0.032 : start), p, a, r, r - 0.002,
          j === 0 ? mix(leaf, bronze, 0.22) : leaf, mix(leaf, spring, 0.19 * t))
        if (near && j === 2) continue
        for (let k = 0; k < 3; k++) {
          const dir = a + j + k * 2 * PI / 3
          const at = near ? p : axis(0).lerp(p, 0.65)
          const len = 0.11 - 0.066 * t
          b.tri([at.clone().add(polar(dir, 0, 0, -0.012)), heart],
            [at.clone().add(polar(dir, 0, 0, 0.012)), leaf],
            [at.clone().add(polar(dir, len, len * 0.72)), mix(leaf, spring, 0.4)])
        }
      }
      if (cone || !near) tube(b, axis(0.86), axis(1), a, cone ? 0.019 : 0.009, 0, cone ? bronze : leaf, tip)
    }
  })
}

// The adult cycad's low feathered crown and cone, or the rosette's
// cupped blades with hooked tips. Both grow in the parents' golden spiral.
export function seedling(seed = 1, kind: 'cycad' | 'rosette' = 'cycad') {
  const palm = kind === 'cycad'
  return forms(seed, 0.36, (b, level, rand) => {
    const near = level === 'near', far = level === 'far'
    if (palm) {
      const base = new V(0, -0.03, 0), neck = new V(0, 0.16, 0), top = new V(0.02, 0.345, 0)
      if (!far) tube(b, base, neck, 0, 0.073, 0.047, heart, bronze)
      tube(b, far ? base : neck, top, 0, 0.055, 0, bronze, new Color(0xe7a458))
    }
    for (let i = 0; i < (palm ? 7 : 10); i++) {
      const a = golden * i + 0.15 * rand(), f = i / (palm ? 6 : 9)
      const reach = (0.39 - (palm ? 0.16 : 0.34) * f) * (0.9 + rand() * 0.14)
      const ink = i < 2 ? mix(jade, bronze, 0.59) : mix(jade, teal, f)
      if (palm) {
        const spine = (t: number) => polar(a + 0.14 * t, reach * t,
          0.13 + 0.035 * f + 0.126 * sin(PI * t) + (0.22 * f - 0.086) * t)
        feather(b, level, a, spine, 0.084, ink, true)
      } else {
        // Roll both margins towards the centre, then turn the point back out.
        const point = (t: number, s: number): Vertex => {
          const w = (0.13 - 0.075 * f) * sin(PI * t) ** 0.72
          const keel = w * s * s * 0.49
          const r = reach * (1 - (1 - t) ** 1.43) + 0.05 * t ** 3 - keel * f
          const y = -0.018 * (1 - t) + (0.086 + 0.27 * sin(PI * f * 0.76)) * t ** 1.4 +
            0.033 * sin(2 * PI * t) + keel * (1 - 0.5 * f)
          const c = mix(mix(heart, ink, t), spring, t ** 4 * 0.29)
          return [polar(a + 0.29 * t, r, y, w * s), tone(c, s ? 1.16 : 0.85)]
        }
        const steps = near ? 6 : far ? 2 : 4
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

/** A spreading mat of forked runners. Each lifts at several growing
 * tips, leaving small notches and bare soil between neighbouring lobes. */
export function clubMoss(seed = 1) {
  return forms(seed, 0.14, (b, level, rand) => {
    const near = level === 'near', far = level === 'far'
    for (let i = 0; i < 8; i++) {
      const a = i * PI / 4 + 0.36 * rand(), reach = 0.29 + 0.14 * rand()
      const h = i === 0 ? 0.14 : 0.09 + 0.05 * rand()
      const ink = mix(teal, jade, rand()), end = mix(ink, spring, 0.21 + rand() * 0.32)
      const on = (t: number, s: number, y: number) => polar(a + 0.2 * t, t * reach, y, s * reach * 0.31)
      if (far) {
        const left: Vertex = [on(0.65, -1, h * 0.45), ink], right: Vertex = [on(0.65, 1, h * 0.64), ink]
        b.tri([on(0, 0, -0.02), heart], left, right)
        b.tri(left, right, [on(1, 0, h), end])
        continue
      }
      blade(b, near ? 4 : 3, (t, s) => [on(t * 0.93, s * (0.12 + sin(PI * t) * 0.88),
        t === 0 ? -0.018 : h * (0.09 + 0.35 * sin(PI * t) + s * 0.08)), mix(heart, ink, 0.78 * t)])
      const tips = near ? 6 : 3
      for (let j = 0; j < tips; j++) {
        const t = 1 - j * 0.7 / tips, s = j === 0 ? 0 : (j % 2 ? 1 : -1) * 0.71
        const high = j === 0 ? h : h * (0.83 + 0.16 * cos(j * golden + a))
        blade(b, near ? 2 : 1, (u, side) => [
          on(t - 0.22 * (1 - u), s * (0.77 + 0.67 * u) + side * (0.39 - 0.14 * u),
            u === 0 ? 0.026 : high * (0.29 + 0.71 * u)),
          u === 0 ? heart : mix(ink, end, u * u),
        ])
      }
    }
  })
}
