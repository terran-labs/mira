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
  pos: number[] = []
  rgb: number[] = []
  uv: number[] = []
  botanics: number[] = []
  faces: number[] = []
  /** Where a limb leaves its trunk: a point, the way the trunk faces there, and how much of that the limb takes. */
  joints: [number, T.Vector3, number][] = []
  /** What wood has in the leaf's place: 0, or below 0 by how many metres sooner its moss ends (tropicMaterial.ts). */
  wood = 0
  /** Tubes fit their rings to the whole radius profile instead of point-sampling it. See tube(). */
  fit = false
  patch(n: number, m: number, tile: number, point: Point) {
    const start = this.pos.length / 3
    for (let j = 0; j <= m; j++)
      for (let i = 0; i <= n; i++) {
        const u = i / n,
          v = j / m
        const [p, c, l = 0] = point(u, v)
        this.pos.push(...p.toArray())
        this.rgb.push(...c.toArray())
        this.uv.push(((tile % 2) + 0.006 + 0.988 * u) / 2, ((tile >> 1) + 0.006 + 0.988 * v) / 2)
        this.botanics.push(tile === 2 ? this.wood : 1, l)
        if (i < n && j < m) {
          const a = start + j * (n + 1) + i,
            b = a + n + 1
          this.faces.push(a, b, a + 1, b, b + 1, a + 1)
        }
      }
  }
  /** `shade` is how much of its colour a tube has where it starts. It has all of it at its end. Returns the radius it drew at each ring. */
  tube(n: number, m: number, path: Path, radius: (t: number) => number, color: number, light = 0, tile = 2, shade = 0.55) {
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
      axis.addScaledVector(d, -axis.dot(d)).normalize()
      // Wound against the path, so patch()'s triangles face out of the stem and the computed
      // normals point out of it. Wound the other way every stem was inside out: bark was lit from
      // its far side, and a trunk with its back to a low sun counted as facing it and took the
      // bright sun-ward haze, pale grey at a distance (#1013).
      const p = path(t).addScaledVector(axis.clone().applyAxisAngle(d, -u * tau), ring(t))
      return [p, new C(color).multiplyScalar(shade + (1 - shade) * t), light]
    })
    return ring
  }
  geometry() {
    const g = new T.BufferGeometry()
    for (const [key, array, size] of [
      ['position', this.pos, 3],
      ['color', this.rgb, 3],
      ['uv', this.uv, 2],
      ['botanics', this.botanics, 2],
    ] as const)
      g.setAttribute(key, new T.Float32BufferAttribute(array, size))
    g.setIndex(this.faces)
    g.computeVertexNormals()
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

export const species = ['Sunscroll Tree Fern', 'Cathedral Fig', 'Tidewheel Lily Pad', 'Moonfire Lotus', 'Spring Roots', 'Spring Vine', 'Brow Fern'] as const
export function grow(kind: number, lod: number, seed = 802 + kind) {
  const s = new Surface(),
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
    across = q(6, 4, 2),
    along = tile ? q(4, 2, 1) : q(13, 7, 4),
  ) {
    s.patch(across, along, tile, (u, t) => {
      const x = u * 2 - 1
      const p = o
        .clone()
        .add(radial(a, t * len, t * rise - t * t * fall - width * x * x * (0.15 + 0.25 * t)))
        .add(radial(a + PI / 2, x * width, 0.14 * x * sin(t * 5)))
      return [p, new C(color).multiplyScalar(0.38 + t * 0.85)]
    })
  }
  if (kind === 0) {
    s.fit = true
    const stem = (t: number) => new V(1.8 * t * t, 10 * t - 0.3, sin(t * 4) * 0.56)
    s.tube(q(16, 9, 5), q(24, 12, 5), stem, (t) => 0.33 + 0.43 * (1 - t) ** 6 + 0.19 * t ** 9, 0xc58852)
    // The bark bands and croziers below are sculpted ring by ring: leave them as sampled.
    s.fit = false
    if (lod < 2)
      for (let j = 0; j < q(38, 14, 0); j++) {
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
    for (let i = 0; i < q(24, 19, 12); i++) {
      const t = i / q(24, 19, 12),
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
      )
    }
    // A young frond starts as a tightly wound crozier.
    for (let j = 0; j < q(3, 3, 1); j++) {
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
      s.tube(q(8, 5, 3), q(46, 21, 11), path, (t) => 0.115 - 0.07 * t, 0xffb228, 0.22, 3)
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
      q(15, 8, 5),
      q(12, 6, 3),
      core,
      // And its top comes to a point under the crown.
      (t) => 0.64 + 1.2 * (1 - t) ** 4 - 0.6 * t ** 5,
      bark,
    )
    for (let i = 0; i < q(10, 8, 5); i++) {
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
        around = q(8, 5, 3),
        along = q(7, 4, 2)
      const drawn = s.tube(around, along, branch, girth, bark, 0, 2, 0.55 + 0.45 * joint)
      // The middle of the limb as its few rings draw it, and how thick a thing can be there and stay inside it.
      const inside = (t: number): [T.Vector3, number] => {
        const k = Math.min(along - 1, Math.floor(t * along)), f = t * along - k
        const [low, high] = [k / along, (k + 1) / along]
        return [branch(low).lerp(branch(high), f), 0.85 * cos(PI / around) * (drawn(low) * (1 - f) + drawn(high) * f)]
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
        if (j >= q(3, 2, 1)) continue
        s.tube(
          q(6, 4, 3),
          // Four rings is the fewest that hold a root's two flares and its thin shaft (#1013).
          q(9, 5, 3),
          (t) =>
            o
              .clone()
              .multiplyScalar(1 - 0.56 * sin(t * PI))
              // Bend inward only in plan so the root never resurfaces through the sand.
              .setY(o.y)
              .add(radial(a + 0.5 * sin(t * 6 + j), reach * t, -(o.y + 0.6) * t)),
          (t) => 0.1 + 0.21 * t ** 6 + (neck - 0.1) * (1 - t) ** 7,
          bark,
        )
      }
      for (let k = 0; k < 4; k++) {
        const [p] = inside(0.66 + rng() * 0.32),
          l = 1.3 + rng() * 3
        if (k >= q(4, 2, 0)) continue
        s.tube(
          3,
          4,
          (t) => p.clone().add(radial(a + 0.8, 0.26 * sin(5 * t), -l * t)),
          (t) => 0.04 - 0.036 * t,
          0x91804b,
        )
      }
      for (let k = 0; k < 16; k++) {
        const reach = 2.6 + rng() * 1.55
        if (k >= q(16, 12, 7)) continue
        const p = branch(1),
          t = k / q(16, 12, 7)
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
    for (let i = 0; i < q(34, 26, 16); i++) {
      const t = i / q(34, 26, 16),
        a = i * 2.4,
        len = 1.22 - 0.79 * t + rng() * 0.12
      const h = 0.43 + 0.87 * t + rng() * 0.17
      const width = 0.36 - 0.17 * t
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
  // What hangs over a spring's mouth and crowds its ledges (#819, springGarden.ts). The origin is where it
  // holds on to the rock; roots and vines start a little way into it and hang about 4.1 m.
  const fall = (i: number, r: number, length: number, sway: number): Path => (t) =>
    radial(i * 2.4, r * (0.4 + 0.6 * Math.min(1, t * 5)), 0.5 - (length + 0.5) * t)
      .add(radial(i * 1.7 + 3.4 * t, sway * t * (1 + 0.5 * sin(5 * t + i)), 0))
  if (kind === 4) {
    const n = q(15, 9, 5)
    for (let i = 0; i < n; i++) {
      const stout = i % 4 === 0, length = stout ? 3.5 + 0.6 * rng() : 1.3 + 2.8 * rng(), girth = stout ? 0.085 : 0.035 + 0.02 * rng()
      const path = fall(i, 0.12 + 0.62 * rng(), length, 0.24)
      s.tube(q(6, 4, 3), q(13, 6, 3), path, (t) => 0.007 + girth * (1 - t) ** 0.7 * (1 + 0.16 * sin(19 * t + i)), stout ? 0xb48c60 : 0x9c7c52)
      // It splits toward the water, as roots do.
      for (let k = 0; k < q(stout ? 4 : 2, stout ? 2 : 0, 0); k++) {
        const from = 0.45 + 0.4 * rng(), o = path(from), l = (0.4 + 0.9 * rng()) * (1 - from) * 2.2, a = rng() * tau
        s.tube(3, q(6, 3, 0), (t) => o.clone().add(radial(a, 0.24 * Math.sqrt(t), -l * t)), (t) => 0.004 + 0.02 * (1 - t), 0xc2a06e)
      }
    }
  }
  if (kind === 5) {
    for (let i = 0; i < q(5, 4, 2); i++) {
      const length = 2.1 + 2 * rng(), path = fall(i, 0.1 + 0.55 * rng(), length, 0.34)
      s.tube(q(4, 3, 3), q(11, 6, 3), path, (t) => 0.02 - 0.014 * t, 0x55622e)
      const leaves = q(Math.round(length * 4.4), Math.round(length * 2.6), 4)
      for (let k = 0; k < leaves; k++) {
        const t = (k + 0.7 * rng()) / leaves
        spray(path(t), k * 2.4 + i, (0.62 + 0.36 * rng()) * q(1, 1.25, 2) * (1 - 0.35 * t), 0.12, 0.72, 0.25 * q(1, 1.25, 2),
          [0x28683a, 0x3f7f33, 0x6a9a36][k % 3], 1, 2, q(3, 2, 1))
      }
    }
  }
  if (kind === 6) {
    const n = q(21, 14, 8), root = new V(0, 0.05, 0)
    for (let i = 0; i < n; i++) {
      const t = i / n
      spray(root, i * 2.4, 2.25 - 1.15 * t + 0.4 * rng(), 0.9 + 2.3 * t, 1.75 + 0.5 * rng(), 0.42 - 0.12 * t,
        [0x1c6a3f, 0x2f8240, 0x5a9c38, 0x8fb53c][Math.floor(4 * t)], 0, q(4, 2, 2), q(8, 5, 3))
    }
    for (let j = 0; j < q(3, 1, 0); j++) {
      const path = (t: number) => {
        const b = Math.max(0, t - 0.55) * tau * 2.6, r = 0.16 * Math.exp(-b * 0.2)
        return radial(j * 2.2 + 0.6, Math.min(t, 0.55) * 0.4 + 0.16 - r * cos(b), Math.min(t, 0.55) * (1.5 - 0.3 * j) + r * sin(b))
      }
      s.tube(q(5, 4, 3), q(26, 12, 6), path, (t) => 0.026 - 0.016 * t, 0xd6b23c, 0.1, 3)
    }
  }
  return s.geometry()
}
