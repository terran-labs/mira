import * as T from 'three/webgpu'

export type VentDetail = 0 | 1 | 2
type RGB = [number, number, number]
type Point = [x: number, y: number, z: number, pigment: RGB, glow?: number, fin?: number]
const tau = Math.PI * 2

/** Weld each ring, including the seam. Single poles close the ends without a fan of zero-area faces. */
class Surface {
  private xyz: number[] = []
  private pigment: number[] = []
  private part: number[] = []
  private triangles: number[] = []
  constructor(private kind: 'shrimp' | 'minnow' | 'worm') {}

  sweep(sides: number, steps: number, sample: (t: number, c: number, s: number, i: number) => Point,
    reverse = false, open = false): void {
    let prev = 0, width = 0
    for (let i = 0; i <= steps; i++) {
      const start = this.xyz.length / 3
      const n = !open && (i === 0 || i === steps) ? 1 : sides
      for (let k = 0; k < n; k++) {
        const a = tau * k / sides
        const [x, y, z, tint, glow = 0, fin = 0] = sample(i / steps, n === 1 ? 0 : Math.cos(a), n === 1 ? 0 : Math.sin(a), i)
        this.xyz.push(x, y, z)
        this.pigment.push(...tint)
        // Last lane is the vent slot in the field draw. Worms store height and gill phase.
        this.part.push(this.kind === 'worm' ? y : Number(this.kind === 'minnow'), glow, fin, 0)
      }
      if (i) for (let k = 0; k < sides; k++) {
        const a = prev + k % width, b = prev + (k + 1) % width
        const c = start + k % n, d = start + (k + 1) % n
        if (width > 1) this.triangles.push(a, reverse ? c : b, reverse ? b : c)
        if (n > 1) this.triangles.push(c, reverse ? d : b, reverse ? b : d)
      }
      width = n
      prev = start
    }
  }

  finish(): T.BufferGeometry {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.xyz, 3))
    g.setAttribute('color', new T.Float32BufferAttribute(this.pigment, 3))
    g.setAttribute('part', new T.Float32BufferAttribute(this.part, 4))
    g.setIndex(this.triangles)
    g.computeVertexNormals()
    return g
  }
}

const ink: RGB = [.006, .012, .022]
const pearl: RGB = [.89, .78, .51]
const shell: RGB = [.88, .49, .29]
const teal: RGB = [.048, .27, .31]

// The fragment shader uses the same centre and radius for the iris on all three skins.
export const shrimpEye = { x: .077, y: .082, z: .319, r: .036 }
export const minnowEye = { x: .078, y: .05, z: .287, r: .047 }

function eyes(m: Surface, lod: VentDetail, { x, y, z, r }: typeof shrimpEye, shallow = false): void {
  if (lod === 2) return
  for (const side of [-1, 1]) {
    m.sweep(lod ? 8 : 11, lod ? 2 : 4, (t, c, s) => {
      const radius = r * Math.sin(t * Math.PI)
      // Tuck the leading edge into the taper of the minnow's cheek so
      // the raised lens and the painted iris read as one from the front.
      const cheek = shallow ? x - (.39 * s + .23 * c) * radius : x
      const depth = shallow ? .34 : .62
      return [side * (cheek - depth * r * Math.cos(t * Math.PI)), y + c * radius, z + s * radius, ink, 0, -1]
    }, side < 0)
  }
}

export function ventShrimp(lod: VentDetail): T.BufferGeometry {
  const m = new Surface('shrimp')
  // The abdomen curves down under the arch. Paired rings pick out the leading lip of each plate.
  const rings: [number, number, number, number][] = []
  for (let i = 0; i <= 6; i++) {
    if (lod === 2 && i % 2) continue
    const t = i / 6, z = -.415 + t * .49, r = .024 + t * .062
    const h = .082 - .242 * (1 - t) ** 2
    // A coarse ring represents both the darker joint and the pearl lip.
    rings.push([z, h, r, lod ? .98 : .73])
    if (!lod && i > 0) rings.push([z + .014, h + .012 * (1 - t), r * 1.09, 1.14])
  }
  if (!lod) rings.push([.132, .081, .107, 1])
  rings.push([.204, .062, .116, 1], [.3, .034, .101, 1])
  if (lod !== 2) rings.push([.355, .029, .068, .88], [.38, .04, .027, 1.2])
  rings.push([.49, .058, 0, 1])
  m.sweep([12, 8, 6][lod], rings.length - 1, (_, c, s, i) => {
    const [z, y, r, light] = rings[i]
    const core = Math.max(0, 1 - Math.abs(z - .204) * 10) * Math.max(0, 1 - Math.abs(s) * 1.8)
    const rim = light * (.81 + .19 * s)
    const pearlGreen = lod === 2 ? .69 : .66
    return [c * r * .89, y + s * r, z, [rim, rim * (pearlGreen - core * .42), rim * (.46 - core * .39)], core]
  })
  eyes(m, lod, shrimpEye)
  for (const side of [-1, 1]) {
    // Long freely trailing antennae. Negative values below -1 mark flex along a feeler.
    if (lod !== 2) m.sweep(lod ? 3 : 5, lod ? 4 : 8, (t, c, s) => {
      const r = (lod ? .013 : .009) * (1 - .69 * t)
      // Both turn out along the face of the smoker after touching the rock.
      return [side * (.043 + .083 * t) + .443 * t * t + c * r,
        .049 + .123 * Math.sin(t * 3.5) + side * .113 * t + s * r,
        .326 + t * (.64 - .24 * t), pearl, 0, -2 - t]
    })
    const legs = [8, 2, 0][lod]
    for (let i = 0; i < legs; i++) {
      const z = -.26 + .55 * i / Math.max(1, legs - 1)
      const y = .045 - .19 * Math.max(0, (.075 - z) / .49) ** 2
      const feeding = z > .08
      m.sweep(3, lod ? 3 : 4, (t, c, s) => {
        const w = Math.sin(t * Math.PI)
        return [side * (.027 + .075 * w + .028 * t) + c * .012 * w,
          y - t * (feeding ? .205 : .148), z + s * w * (feeding ? .013 : .029) + t * (feeding ? .10 : -.108),
          t > .65 ? pearl : shell, 0, t]
      })
    }
  }
  // Paired uropods open on either side of the central telson.
  const fan = lod === 2 ? [0] : [-1, 0, 1]
  for (const side of fan) m.sweep(lod ? 3 : 6, lod ? 3 : 4, (t, c, s) => {
    const w = Math.sin(Math.PI * t)
    return [side * .118 * t + c * w * (lod === 2 ? .115 : .052),
      -.133 - .09 * t + s * .015 * w, -.386 - t * (.188 - Math.abs(side) * .019), t > .7 ? pearl : shell]
  }, true)
  return m.finish()
}

export function lanternMinnow(lod: VentDetail): T.BufferGeometry {
  const m = new Surface('minnow')
  // Rounded snout, full keel, narrow caudal peduncle. Lights sit on the lower flank.
  const body = [
    [-.398, .015, .024], [-.34, .03, .037], [-.295, .036, .048], [-.24, .046, .071],
    [-.185, .059, .092], [-.13, .074, .116], [-.075, .086, .136], [-.02, .098, .155],
    [.035, .108, .167], [.09, .116, .17], [.145, .117, .168], [.2, .11, .157],
    [.255, .098, .14], [.31, .079, .114], [.365, .055, .078], [.405, .035, .045], [.43, 0, 0],
  ]
  const rings = !lod ? body : (lod === 1 ? [0, 2, 4, 6, 8, 10, 12, 14, 15, 16] : [0, 3, 7, 10, 13, 16]).map(i => body[i])
  // At eight or six samples the silver stripe spans most of the visible
  // back from above. Give those broad facets the mean of each latitude.
  const dorsal: RGB = lod === 1 ? [.017, .116, .183] : [.008, .069, .134]
  const lateral: RGB = lod === 1 ? [.325, .556, .584] : [.213, .483, .508]
  const belly: RGB = [lod === 1 ? .82 : .96, 1, .98]
  m.sweep([16, 8, 6][lod], rings.length - 1, (_, c, s, i) => {
    const [z, w, h] = rings[i]
    const back = Math.max(0, Math.min(1, .38 + s * 1.05))
    const stripe = Math.max(0, 1 - Math.abs(s) * 3)
    // Signed distance down the flank. Sampling a row of lights here at the vertices
    // turned the lights into diamonds and lost alternate lights on the middle skin.
    const tint: RGB = !lod ? [.68 - .661 * back, .85 - .72 * back + .14 * stripe, .83 - .63 * back + .17 * stripe]
      : Math.abs(s) < .01 ? lateral : s > 0 ? dorsal : belly
    return [w * c, .016 + h * s - .034 * Math.max(0, (z - .25) / .18), z, tint, -s]
  })
  eyes(m, lod, minnowEye, true)
  for (const side of [-1, 1]) {
    m.sweep([7, 4, 4][lod], [5, 3, 3][lod], (t, c, s) => {
      const w = Math.sin(Math.PI * t)
      return [c * w * .013, .016 + side * t * t * .16 + s * w * .052,
        -.336 - t * .265, t > .8 ? pearl : teal]
    }, true)
    if (lod !== 2) {
      m.sweep(lod ? 3 : 6, lod ? 3 : 5, (t, c, s) => {
        const w = Math.sin(Math.PI * t)
        return [side * (.088 + .121 * t) + .022 * c * w, -.028 - .079 * t + .03 * s * w,
          .185 - .216 * t, t > .75 ? pearl : teal, 0, t]
      }, true)
    }
  }
  if (lod !== 2) m.sweep(lod ? 3 : 7, lod ? 3 : 6, (t, c, s) => {
    const sweep = Math.sin(t * Math.PI)
    return [c * .012 * sweep, .106 + t * .132, .018 - .137 * t + s * .116 * sweep, teal]
  }, true)
  return m.finish()
}

/** The living tube drives the spring. The broken stubs and mineral apron are
 * part of the bed, so they never stiffen the narrow foot or move with the plume. */
export function ventWorm(lod: VentDetail, bed = true): T.BufferGeometry {
  const m = new Surface('worm')
  const stalk = [[0,.081], [.07,.068], [.2,.057], [.41,.052], [.55,.054],
    [.677,.061], [.724,.068], [.751,.075], [.733,.05]]
  const rings = !lod ? stalk : (lod === 1 ? [0, 1, 3, 5, 7, 8] : [0, 1, 3, 7]).map(i => stalk[i])
  // The last tube includes the shadow of the broken tubes and the red
  // reflected under the brush. The broad mineral foot is seen from above.
  const wall: RGB = !lod ? [1, .81, .57] : lod === 1 ? [1.03, .78, .55] : [1.04, .73, .50]
  const mineral: RGB = [.114, .082, .055]
  m.sweep([9, 7, 5][lod], rings.length - 1, (_, c, s, i) => {
    // Fold the apron into the first ring at distance. Removing its mineral
    // footprint left only a patch of scarlet when looking down on the colony.
    if (bed && lod === 2 && i === 0) return [.17 * c, -.045, .17 * s, mineral, 0, -1]
    const [y, radius] = rings[i]
    const r = radius * (1 + .054 * Math.sin(c * 5 + y * 7))
    const tint = (.125 + .16 * y + .036 * c) * (y === .733 ? .28 : 1)
    const tube: RGB = [wall[0] * tint, wall[1] * tint, wall[2] * tint]
    return [.038 * Math.sin(y * 3.65) + r * c, y, r * s, tube]
  }, true, true)

  if (bed && lod < 2) {
    // Broken sulphide crusts overlap at the foot of neighbouring tubes. Their skirt
    // runs below the sand. A negative part marks a fixed, mineralised surface.
    m.sweep(lod ? 4 : 8, 2, (t, c, s) => {
      const r = (.22 - .165 * t) * (1 + .16 * Math.sin(7 * s + c))
      const h = -.045 + .143 * t + .016 * Math.cos(c * 9 + s)
      return [r * c, h, r * s, mineral, 0, -1]
    }, true, true)
    if (!lod) for (const side of [-1,1]) {
      m.sweep(5, 2, (t, c, s) => {
        const r = t === 1 ? .026 : .043
        const y = t === 0 ? 0 : .118 + .023 * side + .019 * c - .026 * (t - .5)
        const a = t === 1 ? .036 : .19
        return [side * (.088 + .21 * y) + r * c, y, .054 + r * s, [a, a * .77, a * .56], 0, -1]
      }, true, true)
    }
  }

  // Two narrow folds share the throat. At distance keep the split ends
  // of the brush, spending fewer rings on the foot and central fold.
  for (const side of lod === 0 ? [-1, 1] : [0]) {
    const phase = 1.8 + side * .6
    // Water between the near filaments gives way to a single folded brush.
    const coral = lod === 1 ? 1.34 : lod === 2 ? 1.22 : 1
    m.sweep(lod ? 4 : 6, 3, (t, c, s) => {
      const spread = Math.sin(t * Math.PI * .77)
      const x = .015 + .034 * t * t + [.043, .071, .078][lod] * spread * c
      const y = .703 + .282 * t + .009 * c
      const z = spread * (side * .024 + [.023, .051, .064][lod] * s)
      return [x, y, z, [coral * (.33 + .38 * t), .018 + .033 * t, .026 + .026 * t],
        0, phase]
    }, true)

    // The thin ends turn outwards at different heights. Their roots start
    // inside the fold and the phase follows the comb from the throat up.
    const barbs = [9, 6, 2][lod]
    for (const edge of [-1, 1]) for (let i = 0; i < barbs; i++) {
      const a = (i + .5 + .13 * edge + .09 * side) / barbs
      const wave = phase + a * 4 + edge * .37
      const variation = Math.sin(i * 4.1 + edge + phase)
      const width = .101 + .049 * Math.sin(a * 4.28) + .008 * variation
      const radius = [.016, .018, .023][lod]
      m.sweep(3, 2, (t, c, s) => {
        const u = t === .5 ? .62 : t
        const x = .015 + .035 * a * a + edge * width * u + c * radius
        const y = .735 + .19 * a + (.087 + .008 * variation) * u * (1.55 - .55 * u)
        const fold = side || (i % 2 ? 1 : -1)
        const z = fold * (.009 + u * u * (.061 + .015 * variation)) + s * radius
        return [x, y, z, [coral * (.45 + .44 * u) * (1 + .1 * variation), .034 + .081 * u, .041 + .034 * u],
          t, phase + t * (wave - phase)]
      }, true)
    }
  }
  return m.finish()
}
