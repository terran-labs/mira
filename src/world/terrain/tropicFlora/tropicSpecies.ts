import type { HardParts, HardRole } from '../hardParts'
import { closeTubes, type Grid } from '../tubeJoin'
import * as T from 'three/webgpu'
function random(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

const { sin, cos, PI } = Math,
  tau = 2 * PI
const V = T.Vector3,
  C = T.Color
const radial = (a: number, r: number, h: number) => new V(cos(a) * r, h, sin(a) * r)

type Point = (u: number, v: number) => [T.Vector3, T.Color, number?]
type Path = (t: number) => T.Vector3

// Indexed patches share one material, including stems, pollen and luminous margins.
class Surface {
  constructor(private readonly measure?: HardParts) {}
  pos: number[] = []
  rgb: number[] = []
  uv: number[] = []
  botanics: number[] = []
  faces: number[] = []
  grids: Grid[] = []
  /** Where a limb leaves its trunk: a point, the way the trunk faces there, and how much of that the limb takes. */
  joints: [number, T.Vector3, number][] = []
  /** What wood has in the leaf's place: 0, or below 0 by how many metres sooner its moss ends (tropicMaterial.ts). */
  wood = 0
  /** Tubes fit their rings to the whole radius profile instead of point-sampling it. See tube(). */
  fit = false
  private vertex(tile: number, point: Point, u: number, v: number) {
    const [p, c, l = 0] = point(u, v)
    this.pos.push(...p.toArray())
    this.rgb.push(...c.toArray())
    this.uv.push(((tile % 2) + 0.006 + 0.988 * u) / 2, ((tile >> 1) + 0.006 + 0.988 * v) / 2)
    this.botanics.push(tile === 2 ? this.wood : 1, l)
  }
  // A broad blade with a ridge at its tip needs only two corners at the base.
  ribbedTip(tile: number, point: Point) {
    const a = this.pos.length / 3
    this.vertex(tile, point, 0, 0)
    this.vertex(tile, point, 1, 0)
    this.vertex(tile, point, 0, 1)
    this.vertex(tile, point, 0.5, 1)
    this.vertex(tile, point, 1, 1)
    this.faces.push(a, a + 2, a + 3, a, a + 3, a + 1, a + 1, a + 3, a + 4)
  }
  patch(n: number, m: number, tile: number, point: Point) {
    const start = this.pos.length / 3
    this.grids.push([start, n, m])
    for (let j = 0; j <= m; j++)
      for (let i = 0; i <= n; i++) {
        this.vertex(tile, point, i / n, j / m)
        if (i < n && j < m) {
          const a = start + j * (n + 1) + i,
            b = a + n + 1
          this.faces.push(a, b, a + 1, b, b + 1, a + 1)
        }
      }
  }
  /**
   * `shade` is how much of its colour a tube has where it starts. It has all of it at its end.
   * `profile` draws one flat strip that way up in place of a tube. Returns the radius it drew at each ring.
   */
  tube(
    n: number, m: number, path: Path, radius: (t: number) => number,
    color: number, light = 0, tile = 2, shade = 0.55, profile?: T.Vector3, role?: HardRole,
  ) {
    if (role) this.measure?.record(role, path, radius)
    let axis = new V(0.77, 0.2, 0.6).normalize()
    // A level with few rings must not point-sample a curved radius: a prop root is thick at
    // both ends and thin between, and three samples drew the far root half again too thick
    // (#1013). With `fit` on, the rings are the least-squares fit of straight segments to the
    // whole radius profile: every level encloses the same girth as the full curve, and a
    // straight taper (a bough) comes out exactly as sampled.
    let ring = radius
    if (this.fit) {
      const STEPS = 8
      const load = new Array<number>(m + 1).fill(0)
      // A fit can dip under a profile with a sharp flare: never draw thinner than its thinnest.
      let least = Infinity
      for (let e = 0; e < m; e++)
        for (let k = 0; k < STEPS; k++) {
          const w = (k + 0.5) / STEPS
          const full = radius((e + w) / m)
          least = Math.min(least, full)
          const r = full / (STEPS * m)
          load[e] += r * (1 - w)
          load[e + 1] += r * w
        }
      // Tent functions one ring wide: mass h/3 at each end ring, 2h/3 between, h/6 to a neighbour.
      const h = 1 / m,
        side = h / 6
      const diag = load.map((_, i) => (i === 0 || i === m ? h / 3 : (2 * h) / 3))
      for (let i = 1; i <= m; i++) {
        const f = side / diag[i - 1]
        diag[i] -= f * side
        load[i] -= f * load[i - 1]
      }
      load[m] /= diag[m]
      for (let i = m - 1; i >= 0; i--) load[i] = (load[i] - side * load[i + 1]) / diag[i]
      ring = (t) => Math.max(least, load[Math.round(t * m)])
    }
    this.patch(n, m, tile, (u, t) => {
      const d = path(Math.min(1, t + 0.001))
        .sub(path(Math.max(0, t - 0.001)))
        .normalize()
      // A distant fig root or limb uses a single diameter through each ring.
      // Follow the plane of the bend so the strip carries its full side profile.
      if (profile) axis.copy(profile)
      axis.addScaledVector(d, -axis.dot(d)).normalize()
      // Wound against the path, so patch()'s triangles face out of the stem and the computed
      // normals point out of it. Wound the other way every stem was inside out: bark was lit from
      // its far side, and a trunk with its back to a low sun counted as facing it and took the
      // bright sun-ward haze, pale grey at a distance (#1013).
      const p = path(t).addScaledVector(axis.clone().applyAxisAngle(d, -u * (profile ? PI : tau)), ring(t))
      return [p, new C(color).multiplyScalar(shade + (1 - shade) * t), light]
    })
    return ring
  }
  geometry() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3))
    // Pack color (3), uv (2), and botanics (2) into one InterleavedBuffer (3 vertex buffers total
    // for per-vertex data) so InstancedMesh + instanceColor + lodFade (#1015) + previousInstanceMatrix
    // at Cinematic/Ultra (gfx 4/5) stays at 7 vertex buffers (<= WebGPU's 8-buffer limit).
    const count = this.pos.length / 3
    const packed = new Float32Array(count * 7)
    for (let i = 0; i < count; i++) {
      const o = i * 7, c = i * 3, u = i * 2
      packed[o] = this.rgb[c]
      packed[o + 1] = this.rgb[c + 1]
      packed[o + 2] = this.rgb[c + 2]
      packed[o + 3] = this.uv[u]
      packed[o + 4] = this.uv[u + 1]
      packed[o + 5] = this.botanics[u]
      packed[o + 6] = this.botanics[u + 1]
    }
    const interleaved = new T.InterleavedBuffer(packed, 7)
    g.setAttribute('color', new T.InterleavedBufferAttribute(interleaved, 3, 0))
    g.setAttribute('uv', new T.InterleavedBufferAttribute(interleaved, 2, 3))
    g.setAttribute('botanics', new T.InterleavedBufferAttribute(interleaved, 2, 5))
    g.setIndex(this.faces)
    g.computeVertexNormals()
    closeTubes(g, this.grids)
    const normal = g.getAttribute('normal')
    for (const [i, facing, share] of this.joints) {
      const own = new V().fromBufferAttribute(normal, i)
      const n = own.clone().lerp(facing, share)
      // Never past its own side: a point over the trunk's middle would face into its limb (#1013).
      n.addScaledVector(own, Math.max(0, 0.1 - n.dot(own))).normalize()
      normal.setXYZ(i, n.x, n.y, n.z)
    }
    return g
  }
}

export const species = ['Sunscroll Tree Fern', 'Cathedral Fig', 'Tidewheel Lily Pad', 'Moonfire Lotus'] as const
export function grow(kind: number, lod: number, seed = 802 + kind, measure?: HardParts, shadow = false) {
  const s = new Surface(measure),
    rng = random(seed)
  const q = (hero: number, mid: number, far: number) => [hero, mid, far][lod]
  function spray(
    o: T.Vector3,
    a: number,
    len: number,
    rise: number,
    fall: number,
    width: number,
    color: number,
    tile: number,
    tier = 0,
  ) {
    // Keep the fern's midrib and the fig's full arch through the first switch.
    const across = shadow ? (tile ? 1 : 2) : tile ? q(6, 2, 1) : q(6, 4, 2)
    const along = shadow ? (tile ? 2 : 3) : tile ? q(4, 3, 1) : q(13, 7, 3)
    const farFig = !shadow && lod === 2 && tile === 1
    const ridge = farFig && (tier === 0 || tier === 3 || tier >= 12)
    const upper = farFig && tier >= 12
    const blade: Point = (u, t) => {
      const x = u * 2 - 1
      // Spread each fig spray at the base where it takes the place of its neighbours.
      // The coarser lower fern fronds fill more of their cards. Taper them to the same tips.
      let span = x * width
      if (farFig && t === 0) span *= 1.35
      if (lod === 2 && !tile && tier < 12 && t < 1) span *= 0.94
      const p = o
        .clone()
        .add(radial(a, t * len, t * rise - t * t * fall - width * x * x * (0.15 + 0.25 * t)))
        .add(radial(a + PI / 2, span, 0.14 * x * sin(t * 5)))
      // Three straight sections would drop the fern's crest between samples.
      if ((shadow || lod === 2) && !tile && t > 0 && t < 1) p.y += 0.12
      if (farFig) {
        // Keep the lowest spray anchored to the bough. The bright fans arch up
        // from a lower base than the inner sprays, leaving valleys between clumps.
        if (t === 0) p.y += tier === 0 ? width * 0.15 : tier < 4 ? 0.55 : upper ? 0.75 : 1.4
        else if (upper && x === 0) p.add(radial(a, -0.18 * len, 0.28))
        else if (!ridge && x < 0) p.y += fall / 4
      }
      // The broad upper fans include more of the sunlit part of the leaf.
      const shade = upper && t === 0 ? 0.53 : 0.38 + t * 0.85
      return [p, new C(color).multiplyScalar(shade)]
    }
    if (ridge) s.ribbedTip(tile, blade)
    else s.patch(across, along, tile, blade)
  }
  if (kind === 0) {
    s.fit = true
    const stem = (t: number) => new V(1.8 * t * t, 10 * t - 0.3, sin(t * 4) * 0.56)
    // From a distance (and in the shadow map) the rings of old leaf scars read as part of the trunk.
    const girth = shadow || lod === 2 ? 0.37 : 0.33
    s.tube(
      shadow ? 6 : q(16, 9, 6), shadow ? 8 : q(24, 12, 8), stem,
      (t) => girth + 0.43 * (1 - t) ** 6 + 0.19 * t ** 9,
      lod === 2 ? 0xc3804c : 0xc58852, 0, 2, 0.55, undefined, 'trunk',
    )
    // The bark bands and croziers below are sculpted ring by ring: leave them as sampled.
    s.fit = false
    // The whole stack of scars stays in register up to the crown (#1015). Mid uses 6-sided rings;
    // shadow casters omit sub-texel 5 cm trunk bumps and fold their radius into `girth` (#954).
    if (!shadow && lod < 2)
      for (let j = 0; j < 38; j++) {
        const t = 0.05 + j * 0.024
        s.tube(
          q(9, 6, 0),
          2,
          (u) => stem(t + u * 0.008),
          (u) => 0.35 + 0.43 * (1 - t) ** 6 + 0.19 * t ** 9 + 0.05 * sin(u * PI),
          0xa47549,
        )
      }
    const head = stem(1)
    // All 24 fronds keep their own reach and direction through both switches and in shadows.
    for (let i = 0; i < 24; i++) {
      const t = i / 24,
        a = i * 2.4,
        l = 5.4 + rng() * 1.5 - 3.4 * t ** 3
      spray(
        head,
        a,
        l,
        2.2 + 8 * t,
        5.2 + 1.8 * t,
        1.02 - 0.36 * t,
        [0x21855b, 0x41aa51, 0x8cce38, 0xc9df3a][Math.floor(4 * t)],
        0,
        i,
      )
    }
    // A young frond starts as a tightly wound crozier (omitted on shadow casters: 8 cm spirals are sub-texel, #954).
    if (!shadow)
      for (let j = 0; j < 3; j++) {
        const a = (j * tau) / 3
        const path = (t: number) => {
          const b = Math.max(0, t - 0.48) * tau * 3.2,
            r = 0.76 * Math.exp(-b * 0.19)
          return head
            .clone()
            .add(
              radial(a, Math.min(t, 0.48) * 3 + 0.76 - r * cos(b), Math.min(t, 0.48) * (10 - j * 1.6) + r * sin(b)),
            )
        }
        // The bottom 48 percent is straight. On mid and far, spend one segment on the straight stem
        // and put the remaining rings on the curl (10 curl segments on mid, 6 on far). Far uses a
        // flat profile strip perpendicular to the curl plane, matching Cathedral Fig's far limbs (#954).
        const segs = q(46, 11, 7)
        const at = (t: number) => lod > 0 ? Math.min(t * segs * 0.48, 1 - (1 - t) * segs * 0.52 / (segs - 1)) : t
        s.tube(
          q(8, 4, 1),
          segs,
          (t) => path(at(t)),
          (t) => 0.115 - 0.07 * at(t),
          0xffb228,
          0.22,
          3,
          0.55,
          lod === 2 ? radial(a + PI / 2, 1, 0) : undefined,
        )
      }
  }
  if (kind === 1) {
    s.fit = true
    // Half gone a metre up and plain bark by three. A palm's four metres is all the trunk a fig has.
    s.wood = -1.8
    const bark = 0xb58058
    // Its foot dives, so that no open end shows on the downhill side of a slope.
    const core = (t: number) => new V(0.5 * sin(4 * t), t * 7 - 1.2 * (1 - t) ** 14, 0)
    s.tube(
      shadow ? 6 : q(15, 8, 6),
      shadow ? 4 : q(12, 6, 4),
      core,
      // And its top comes to a point under the crown.
      (t) => 0.64 + 1.2 * (1 - t) ** 4 - 0.6 * t ** 5,
      bark, 0, 2, 0.55, undefined, 'trunk',
    )
    for (let i = 0; i < 10; i++) {
      const a = i * 2.4,
        r = 4 + rng() * 1.7,
        h = 5.4 + rng() * 1.6
      // A limb leaves the core from the core's middle, in its colour, facing as it does, and at a height
      // of its own. All at one height, from the plant's own axis, their undersides met it in a flat dark
      // line, with open ends showing where the core leans half a metre aside.
      const joint = 0.33 + 0.26 * ((i * 0.618) % 1)
      const lean = core(joint).sub(new V(0, 3.1, 0))
      // Its last part turns up through its leaves and comes to a point among them.
      const rise = 1.3
      const branch = (t: number) =>
        radial(a, t * r, 3.1 + (h - 3.1) * t + sin(t * PI) * 0.67 + rise * Math.max(0, (t - 0.6) / 0.4) ** 2)
          .addScaledVector(lean, Math.max(0, 1 - 2.2 * t) ** 2)
      const girth = (t: number) => 0.58 - 0.48 * t - 0.08 * t ** 8
      const first = s.pos.length / 3,
        around = shadow ? 3 : q(8, 5, 1),
        along = shadow ? 3 : q(7, 4, 2)
      const drawn = s.tube(around, along, branch, girth, bark, 0, 2, 0.55 + 0.45 * joint,
        !shadow && lod === 2 ? new V(0, 1, 0) : undefined)
      // The middle of the limb as its few rings draw it, and how thick a thing can be there and stay inside it.
      const inside = (t: number): [T.Vector3, number] => {
        const k = Math.min(along - 1, Math.floor(t * along)), f = t * along - k
        const [low, high] = [k / along, (k + 1) / along]
        return [branch(low).lerp(branch(high), f), 0.85 * cos(PI / Math.max(3, around)) * (drawn(low) * (1 - f) + drawn(high) * f)]
      }
      for (let n = first; n < s.pos.length / 3; n++) {
        // Out of the core's middle, as the core's own normals point (#1013).
        const share = 1 - Math.floor((n - first) / (around + 1)) / along / 0.45
        const [x, y, z] = s.pos.slice(3 * n, 3 * n + 3)
        if (share > 0) s.joints.push([n, new V(x, 0, z).sub(core(y / 7).setY(0)).normalize(), share])
      }
      // Every level spends the random stream exactly as the hero does and only skips the
      // parts it leaves out, so one tree's boughs and roots stand in the same place at
      // every distance (#1013). Keep each draw outside the patch callbacks.
      for (let j = 0; j < 3; j++) {
        // It starts inside its limb: thicker than the limb, its open end was a sawn-off pole over the leaves.
        const [o, neck] = inside(0.9 - 0.22 * j)
        const reach = 0.35 + rng() * 1.8
        if (j >= (shadow ? 2 : q(3, 2, 2))) continue
        s.tube(
          shadow ? 3 : q(6, 4, 1),
          // Keep both flares and the thin shaft of each of the middle tree's roots.
          shadow ? 3 : q(9, 5, 5),
          (t) =>
            o
              .clone()
              .multiplyScalar(1 - 0.56 * sin(t * PI))
              // Bend inward only in plan so the root never resurfaces through the sand.
              .setY(o.y)
              .add(radial(a + 0.5 * sin(t * 6 + j), reach * t, -(o.y + 0.6) * t)),
          (t) => 0.1 + 0.21 * t ** 6 + (neck - 0.1) * (1 - t) ** 7,
          bark,
          0,
          2,
          0.55,
          !shadow && lod === 2 ? radial(a, 1, 0) : undefined,
          'root',
        )
      }
      for (let k = 0; k < 4; k++) {
        const [p] = inside(0.66 + rng() * 0.32),
          l = 1.3 + rng() * 3
        if (shadow || k >= q(4, 2, 0)) continue
        s.tube(
          q(3, 1, 0),
          q(4, 2, 0),
          (t) => p.clone().add(radial(a + 0.8, 0.26 * sin(5 * t), -l * t)),
          (t) => 0.04 - 0.036 * t,
          0x91804b,
          0,
          2,
          0.55,
          lod === 1 ? radial(a + 0.8 + PI / 2, 1, 0) : undefined,
        )
      }
      for (let k = 0; k < 16; k++) {
        const reach = 2.6 + rng() * 1.55
        // Keep the top fan and the outward sprays below it. The ones pointing
        // back into the crown are covered by the neighbouring boughs.
        // Shadow casters keep all 16 sprays per limb so overhead canopy shade stays full (#954).
        if (!shadow && lod === 2 && k < 12 && cos(k * 2.4) < (k < 4 ? 0 : 0.4)) continue
        const p = branch(1),
          t = k / 16
        p.y += t * 1.6 - rise
        spray(
          p,
          k * 2.4 + a,
          reach,
          1 + t * 3,
          2.6,
          1.24,
          [0x157554, 0x30954e, 0x6eb637, 0xaecb36][Math.floor(t * 4)],
          1,
          k,
        )
      }
    }
  }
  if (kind === 2) {
    const disk = (u: number, t: number) => {
      const a = u * (tau - 0.28),
        r = t * (1.64 + 0.026 * sin(13 * a) + 0.02 * cos(23 * a))
      return radial(a, r, 0.061 + 0.027 * t * sin(a * 3) + 0.024 * t * Math.cos(a * 20) + 0.21 * t ** 24)
    }
    s.patch(q(160, 80, 36), q(24, 13, 5), 3, (u, t) => {
      const c = new C(0x075d58).lerp(new C(0x7cba36), t ** 2)
      if (t > 0.95) c.lerp(new C(0xe84921), 0.83)
      return [disk(u, t), c, t > 0.99 ? 0.23 : 0]
    })
    for (let i = 0; i < q(20, 16, 0); i++) {
      const u = (i * tau) / 20 / (tau - 0.28)
      s.tube(
        q(5, 3, 0),
        q(16, 8, 0),
        (t) => disk(u, t),
        (t) => 0.021 - 0.016 * t,
        0xcdda55,
        0.14,
        3,
      )
    }
    s.tube(
      q(6, 4, 3),
      q(160, 60, 24),
      (u) => disk(u, 1),
      () => 0.021,
      0xff9c38,
      0.36,
      3,
    )
  }
  if (kind === 3) {
    // Nested like the tree fern's fronds (#1015): every level spends the random stream as the
    // hero does, mid keeps 26 of the 34 petals and far 16, and far's are among mid's. The
    // stamens below are a leading share of the hero's, which is nested already.
    for (let i = 0; i < 34; i++) {
      const t = i / 34,
        a = i * 2.4,
        len = 1.22 - 0.79 * t + rng() * 0.12
      const h = 0.43 + 0.87 * t + rng() * 0.17
      const width = 0.36 - 0.17 * t
      if (lod === 1 ? i % 4 === 3 : lod === 2 && (i % 2 === 1 || i >= 32)) continue
      s.patch(q(10, 6, 3), q(13, 8, 5), 3, (u, v) => {
        const x = u * 2 - 1,
          b = Math.sin(v * PI) ** 0.74
        const p = radial(a, 0.07 + len * (v + 0.16 * b), 0.026 + h * v ** 1.65 + 0.14 * x * x * b + 0.15 * t).add(
          radial(a + PI / 2, x * width * b, 0),
        )
        const c = new C(0xff8920)
          .lerp(new C(0xffc9ec), Math.min(1, v * 3))
          .lerp(new C(0xac055b), Math.min(1, v ** 2 + 0.25 * x * x))
        if (v > 0.91) c.lerp(new C(0xffeeae), 0.64)
        return [p, c, (0.105 + 0.63 * (1 - v) ** 2 + 0.22 * t) * (1 - 0.6 * x * x)]
      })
    }
    for (let i = 0; i < q(40, 22, 5); i++) {
      const a = i * 2.4,
        r = 0.065 + rng() * 0.32,
        h = 1.13 + rng() * 0.32 - r * 0.75
      s.tube(
        q(5, 3, 3),
        q(8, 5, 2),
        (t) => radial(a, r * t, 0.2 + h * t),
        (t) => (t > 0.99 ? 0.006 : t > 0.84 ? 0.037 : 0.012),
        0xff941d,
        0.62,
        3,
      )
    }
  }
  return s.geometry()
}

/**
 * Silhouette-matched shadow caster for Tropic canopy species (Sunscroll and Cathedral Fig).
 * Keeps every frond, limb, prop root, and canopy leaf spray in exact rng lockstep with the
 * rendered tiers while dropping sub-texel trunk bark scars, croziers, and hanging vine threads (#954).
 */
export function growShadow(kind: 0 | 1, seed = 802 + kind): T.BufferGeometry {
  return grow(kind, 1, seed, undefined, true)
}
