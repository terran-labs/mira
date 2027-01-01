import { HardParts } from '../hardParts'
import * as T from 'three/webgpu'
import { rng } from '../noise'
import { closeTubes, type Grid } from '../tubeJoin'

const { sin, cos, PI, pow, abs } = Math
const tau = PI * 2
const C = (hex: number) => new T.Color(hex)
const radial = (a: number, r: number, y: number, across = 0) =>
  new T.Vector3(r * cos(a) - across * sin(a), y, r * sin(a) + across * cos(a))

interface Point {
  bud: T.Vector3
  flower?: T.Vector3
  pigment: T.Color
  uv?: number[]
  light?: T.Color
  // Delay, bow at half-open, flexibility and oscillation phase.
  motion?: number[]
  // How strongly it shows its vessels. The neck and the roots are bark: -1.
  vein?: number
  /** At night: above 0 what it keeps of its own light, below 0 how brightly its veins are lit. */
  night?: number
  /** How much of the flower's heart shines on it at night. */
  spill?: number
}


const neck = (v: number) => .225 + .49 * pow(1 - v, 5) + .38 * pow(v, 6)
const stemY = (v: number) => 1.99 * v - .06

/** Only the fluted neck resists a car. The flower above it can open freely. */
export function bloomStem() {
  const parts = new HardParts()
  parts.record('trunk', v => ({ x: 0, y: stemY(v), z: 0 }), neck, .21, 12)
  return parts.shape()
}

/** Both poses use the same topology. Each ring starts opening after its enclosing sepals. */
export function bloomGeometry(level: 'hero' | 'mid' | 'far', seed = 802) {
  const hero = level === 'hero', far = level === 'far'
  /** Light in a petal's veins that comes and goes along them. The far petals are too coarse to hold that: theirs is even, and as much. */
  const broken = (s: number, t: number, i: number) =>
    (far ? .28 : Math.max(0, sin(t * 9 + i * 2.4 + 2 * abs(s)) * cos(s * 2.6 + i * 1.7)) ** .7) * sin(PI * Math.min(1, t * 1.15)) ** .5
  const random = rng(seed)
  const bud: number[] = [], flower: number[] = [], indices: number[] = []
  const grids: Grid[] = []
  const surface: number[] = []
  function grid(nx: number, ny: number, sample: (u: number, v: number) => Point, point?: 'tip' | 'both') {
    // A pointed row on the far mesh needs one vertex. Join it to the
    // adjacent row with a fan so there are no folded or empty triangles.
    let previous = 0
    const pointedBase = far && point === 'both'
    // A petal drawn to a single point is no tube, and its rows are not all as long.
    if (!far || !point) grids.push([bud.length / 3, nx, ny])
    for (let j = 0; j <= ny; j++) {
      const start = bud.length / 3, pole = (pointedBase && j === 0) || (far && point && j === ny)
      for (let i = 0; i <= (pole ? 0 : nx); i++) {
        const u = pole ? .5 : i / nx, v = j / ny
        const p = sample(u, v)
        bud.push(...p.bud.toArray())
        flower.push(...(p.flower ?? p.bud).toArray())
        surface.push(p.pigment.r, p.pigment.g, p.pigment.b, p.light?.r ?? 0, p.light?.g ?? 0,
          p.light?.b ?? 0, ...(p.uv ?? [u, v]), p.vein ?? 0, ...(p.motion ?? [0, 0, 0, 0]), p.spill ?? 0, p.night ?? 0)
      }
      if (j) for (let i = 0; i < nx; i++) {
        const a = previous + i, b = start + i
        if (pole) indices.push(a, a + 1, start)
        else if (pointedBase && j === 1) indices.push(previous, b + 1, b)
        else indices.push(a, a + 1, b + 1, a, b + 1, b)
      }
      previous = start
    }
  }
  function pearl(p: Point, radius: number, stretch = 1) {
    const sample = (angle: number, r: number, v: number) => {
      const offset = radial(angle, r * sin(v * PI), -radius * stretch * cos(v * PI))
      return { ...p, bud: p.bud.clone().add(offset), flower: p.flower?.clone().add(offset) }
    }
    // The two meridians keep the profile of the middle bead with four triangles.
    if (far) {
      for (const a of [0, PI / 2]) grid(1, 2, (u, v) => sample(a, (2 * u - 1) * radius, v), 'both')
    } else grid(hero ? 6 : 4, hero ? 4 : 2, (u, v) => sample(u * tau, radius, v))
  }

  // The flutes spiral into the throat. Roots spread further between the flutes.
  grid(hero ? 48 : far ? 5 : 32, hero ? 11 : far ? 2 : 6, (u, v) => {
    const a = u * tau + v * .73
    // A coarse ring cannot resolve eight flutes. Use their mean relief.
    const flute = far ? .3125 : pow(.5 + .5 * cos(8 * tau * u), 3)
    return {
      bud: radial(a, neck(v) * (.94 + .27 * flute), stemY(v)),
      pigment: C(0x102032).lerp(C(0x49aa87), flute * (.4 + .6 * v)),
      light: C(0x37efdd).multiplyScalar(flute ** 6 * v ** 4 * .7), vein: -1,
    }
  })
  for (let i = 0; i < 8; i++) {
    const a = i * PI / 4, reach = 1.12 + .42 * random()
    grid(hero ? 6 : far ? 2 : 4, hero ? 8 : far ? 3 : 4, (u, v) => {
      // Move the two interior ribs out to the bend in the root fan.
      if (far && v > 0 && v < 1) v += .055
      const s = u * 2 - 1, crest = cos(s * PI / 2) ** 2
      return {
        bud: radial(a + .53 * (1 - v), .15 + reach * v ** 1.6 + (far ? .14 : .15) * crest,
          -.12 + (1 - v) ** 2 * (1.46 + (far ? .22 : .25) * crest) + .22 * sin(v * PI) * crest,
          s * (.14 + .12 * sin(v * PI))),
        pigment: C(0x132334).lerp(C(0x48876c), crest * (1 - .5 * v)), vein: -1,
        // Nine or so fibres to a leg, no two legs alike.
        uv: [.1 * i + .28 * u, v],
      }
    })
    // Recurved, keeled sepals. The beads nest on each central ridge.
    const sepal = (s: number, t: number) => radial(a + .39 * t,
      .19 + .91 * t + (far ? .1 : .12) * sin(PI * t), 1.29 + .89 * t + .13 * sin(PI * t * 1.55)
        + (.09 * cos(s * PI) - .06 * s * s) * sin(PI * t), (far ? .37 : .32) * s * sin(PI * t) ** .66)
    grid(hero ? 6 : far ? 2 : 4, hero ? 8 : far ? 2 : 4, (u, v) => ({
      bud: sepal(2 * u - 1, v), pigment: C(0x073440).lerp(C(0x44dcb1), v ** 2),
      vein: .5, light: C(0x32fadb).multiplyScalar(v ** 5 * .4), night: -broken(2 * u - 1, v, i),
    }), 'both')
    if (hero) for (const v of [.35, .5, .64, .77]) {
      pearl({ bud: sepal(0, v), pigment: C(0x7affdc), light: C(0x26ffbc).multiplyScalar(2), night: 1 },
        .012 + .033 * sin((v - .28) * 5.6))
    }
  }

  // Broad outer petals meet along meridians. Progressively shorter inner blades
  // overlap like a scroll and retain more lift at the lip of the open cup.
  const rings = [
    { count: 8, length: 2.17, width: .72, rise: .17, from: 0x23115e, to: 0x22e3ea },
    { count: 8, length: 1.57, width: .53, rise: .61, from: 0x520d74, to: 0xd27aff },
    { count: 8, length: 1.19, width: .41, rise: .77, from: 0x9c194f, to: 0xff92b9 },
    { count: 13, length: .8, width: .24, rise: .69, from: 0xc0312d, to: 0xffca5c },
  ]
  const across = hero ? [10, 8, 8, 6] : far ? [2, 1, 1, 1] : [6, 4, 4, 4]
  const along = hero ? [14, 11, 11, 8] : far ? [4, 2, 2, 2] : [8, 6, 6, 5]
  const outerRows = [0, .29, .5, .84, 1]
  for (const [layer, ring] of rings.entries()) for (let i = 0; i < ring.count; i++) {
    const a = tau * i / ring.count + layer * .397
    const jitter = random() - .5
    const delay = .105 * layer + .06 * random()
    // Draw jitter and delay even for the hidden folds of the innermost ring.
    if (far && layer === 3 && i % 2) continue
    grid(across[layer], along[layer], (u, t) => {
      // Keep the crest and the hollow just before the upturned lip.
      if (far && layer === 0) t = outerRows[t * 4]
      if (far && layer === 1 && t === .5) t = .7
      const s = 2 * u - 1, edge = abs(s)
      const hump = sin(t * PI), keel = Math.exp(-s * s * 64)
      const folds = .041 * cos(3 * PI * s) + .018 * cos(7 * PI * s)
      const r = (far ? 1.025 : 1) * (.37 * (1 - t) + .78 * hump ** .95 * (1.14 - .52 * t) + .012) * (1 - .21 * layer)
      const closed = radial(a + s * .402 + .26 * t,
        r * (1 + .11 * keel - .14 * edge ** 4 + folds),
        1.8 + t * (2.46 - .29 * layer) + .08 * layer)
      const w = ring.width * (.14 * (1 - t) + hump ** .78 * (.76 + .48 * t))
      const height = 1.8 + .135 * layer + (ring.rise + .18 * jitter) * t
        + .38 * sin(PI * t) + .13 * sin(t * tau) + .16 * t ** 9
        + w * (.21 * s * s + .11 * keel + folds + .12 * s + .052 * s ** 4 * sin(24 * t + a))
      // Across a broad outer petal the middle sample stands for the low
      // fold beside the keel. The right rim carries the high edge.
      const fold = far && layer === 0 ? w * (s === 0 ? -.26 : s > 0 ? .02 : 0) : 0
      const open = radial(a + (.08 + .19 * layer) * t ** 2 + jitter * t * .11,
        .16 + ring.length * t * (1 + .06 * jitter), height + fold, s * w)
      const pigment = C(ring.from).lerp(C(ring.to), .04 + .93 * t ** 2.1)
        .multiplyScalar((.41 + .59 * Math.min(1, t * 2)) * (.79 + .21 * cos(PI * s * 3)))
      const light = C(layer < 1 ? 0x2bfaff : layer === 1 ? 0xb363ff : 0xff8640)
        .multiplyScalar(.38 * t ** 4 + .37 * keel * hump + .09 * (1 - edge))
      return {
        bud: closed, flower: open, pigment, light, vein: 1 - layer * .12,
        motion: [delay, (.53 - .1 * layer) * t, t * t * .027, a],
        // From below the lowest petals are all there is to see: those between the lit ones show theirs faintly.
        night: (i % 2 ? layer ? 0 : -.35 : -1) * broken(s, t, i + layer),
        spill: layer / 3 * (1 - t) ** 2,
      }
    }, 'tip')
  }

  // Each anther inherits the motion of its filament endpoint, including phase.
  for (let i = 0; i < 21; i++) {
    const a = i * 2.399963, outer = i < 13
    const height = (outer ? 1.25 : 1.95) + .42 * random()
    const reach = (outer ? .82 : .29) + .23 * random()
    const center = (t: number) => ({
      bud: radial(a, .09 + .12 * sin(PI * t), 1.95 + 1.1 * t),
      flower: radial(a + .46 * t, .11 + reach * t ** 1.55 + .14 * sin(t * tau),
        1.96 + height * (t + .13 * sin(t * PI)), .24 * sin(PI * t * 1.6)),
      motion: [.32 + .09 * sin(a), .065 * t, .105 * t ** 2, a + t],
    })
    const radius = .046 + random() * .027
    // Only the exposed portion of each filament needs a ribbon. Sample
    // the same bends as the middle flower and turn the ribbon as it rises.
    const steps = outer ? 4 : 5
    grid(hero ? 4 : far ? 1 : 3, hero ? 14 : far ? steps : 7, (u, v) => {
      if (far) v = 1 - (1 - v) * steps / 7
      const p = center(v)
      const offset = far ? radial(a + 2.25 + 7 * v, (u - .5) * .036 * (1 + 1.1 * (1 - v) ** 3 + v ** 12), 0)
        : radial(tau * u, .013 + .026 * (1 - v) ** 3 + .014 * v ** 12, 0)
      return {
        ...p, bud: p.bud.add(offset), flower: p.flower.add(offset),
        pigment: C(0xffc53c).lerp(C(0xff528c), v), light: C(0xff8d38).multiplyScalar(.44 + v ** 5), night: 1.4 * (1 - v) ** 2,
      }
    })
    pearl({ ...center(1), pigment: C(0xffe598), light: C(0xffbc43).multiplyScalar(5), night: 1 }, radius, 1.36)
  }

  const geo = new T.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new T.Float32BufferAttribute(flower, 3))
  geo.computeVertexNormals()
  closeTubes(geo, grids)
  geo.setAttribute('openNormal', geo.getAttribute('normal').clone())
  geo.setAttribute('openPosition', geo.getAttribute('position'))
  geo.setAttribute('position', new T.Float32BufferAttribute(bud, 3))
  geo.computeVertexNormals()
  closeTubes(geo, grids)
  // Leave room for the instance matrix and phase on eight-buffer WebGPU devices.
  const data = new T.InterleavedBuffer(new Float32Array(surface), 15)
  geo.setAttribute('pigment', new T.InterleavedBufferAttribute(data, 3, 0))
  geo.setAttribute('bloomLight', new T.InterleavedBufferAttribute(data, 3, 3))
  geo.setAttribute('vein', new T.InterleavedBufferAttribute(data, 3, 6))
  geo.setAttribute('motion', new T.InterleavedBufferAttribute(data, 4, 9))
  geo.setAttribute('night', new T.InterleavedBufferAttribute(data, 2, 13))
  geo.boundingSphere = new T.Sphere(new T.Vector3(0, 2.15, 0), 3)
  return geo
}
