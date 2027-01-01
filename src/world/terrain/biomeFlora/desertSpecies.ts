import type { HardParts } from '../hardParts'
import * as T from 'three/webgpu'
import { rng } from '../noise'
import { closeTubes, type Grid } from '../tubeJoin'
import { tile } from './biomeFloraAtlas'
import { sunvaultFan, sunvaultWood } from './sunvaultShapes'
import { dawnBlade, dawnStamen } from './dawnwheelShapes'
import { harpPetal, harpPollen } from './emberHarpShapes'

export const species = ['Sunvault', 'Ember Harp', 'Dawnwheel', 'Windbells'] as const
export type Species = typeof species[number]
export type Tier = 0 | 1 | 2
const { sin, cos, PI } = Math
const tau = PI * 2, golden = 2.399963
const V = T.Vector3
const C = (c: T.ColorRepresentation) => new T.Color(c)
const radial = (o: T.Vector3, a: number, r: number, y: number, side = 0) =>
  new V(o.x + r * cos(a) - side * sin(a), o.y + y, o.z + r * sin(a) + side * cos(a))
type Sample = (u: number, t: number) => [T.Vector3, T.Color, T.Color, number?]
/**
 * The fourth number of a point: what it is made of, or how much of its light it keeps at night (#1117).
 * Bark takes its ground's colour; a cactus's body keeps its own above its foot. Everything else is 0, dark but for
 * the sky's light on it, up to 1 in a fruit or the heart of a flower. From 2 up it is a leaf whose veins are lit
 * by what is above 2, and which is dark between them.
 */
const BARK = -1, BODY = -.5

/** Light in a leaf's veins that comes and goes along them, so no vein is lit from end to end. */
const broken = (s: number, t: number, seed: number) =>
  Math.max(0, Math.sin(t * 8 + seed * 2.4 + 2 * Math.abs(s)) * Math.cos(s * 2.2 + seed * 1.7)) ** .7 * Math.sin(Math.PI * Math.min(1, t * 1.1)) ** .5

/** A species is a single indexed mesh. Each tier samples the same curved growth axes. */
export function grow(name: Species, lod: Tier, seed: number, measure?: HardParts) {
  const random = rng(seed)
  const detail = (hero: number, mid: number, far: number) => [hero, mid, far][lod]
  const pos: number[] = [], rgb: number[] = [], sap: number[] = [], uv: number[] = [], faces: number[] = []
  const grids: Grid[] = []
  const root = new V(0, -.17, 0)
  function vertex(region: number, u: number, t: number, [p, color, glow, part = 0]: ReturnType<Sample>) {
    const i = pos.length / 3
    pos.push(p.x, p.y, p.z)
    rgb.push(color.r, color.g, color.b)
    sap.push(glow.r, glow.g, glow.b, part)
    uv.push(((region & 1) + .012 + .976 * u) / 2, ((region >> 1) + .012 + .976 * t) / 2)
    return i
  }
  function patch(w: number, h: number, region: number, sample: Sample) {
    if (region === tile.fan && lod !== 0) return sunvaultFan(lod, sample, vertex, faces)
    grids.push([pos.length / 3, w, h])
    for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) {
      const u = x / w, t = y / h
      const i = vertex(region, u, t, sample(u, t))
      if (x && y) faces.push(i - w - 2, i - w - 1, i, i - w - 2, i, i - 1)
    }
  }
  // Parallel transport keeps rings continuous around elbows and pendant tips.
  function limb(path: (t: number) => T.Vector3, radius: (t: number) => number,
    w: number, h: number, from: T.ColorRepresentation, to: T.ColorRepresentation, ribs = 0, glow = 0, part: number | ((u: number, t: number) => number) = 0) {
    const axis = new V(1, 0, .17), side = new V(), tangent = new V()
    // Eight flutes sampled on four sides all crest at once. Soften
    // their relief in the middle and use the round envelope at range.
    const relief = name === 'Ember Harp' ? detail(1, .45, 0) : 1
    let center = root
    patch(w, h, tile.rind, (u, t) => {
      if (u === 0) {
        center = path(t)
        tangent.copy(path(Math.min(1, t + .002))).sub(path(Math.max(0, t - .002))).normalize()
        side.crossVectors(tangent, axis).normalize()
        axis.crossVectors(side, tangent).normalize()
      }
      const a = tau * u
      const flute = ribs ? relief * cos(ribs * a + t * 2.3) : 0
      const r = radius(t) * (1 + flute * .127)
      const p = center.clone().addScaledVector(axis, r * cos(a)).addScaledVector(side, r * sin(a))
      return [p, C(from).lerp(C(to), t).multiplyScalar(.82 + flute * .23),
        C(glow).multiplyScalar(.13 + .87 * Math.max(0, flute) ** 3),
        typeof part === 'number' ? part : part(u, t)]
    })
  }
  /** A point of a limb, the way the limb it grows from faces there, and how much of that it takes. */
  const joints: [number, T.Vector3, number][] = []
  /** Ease the limb just drawn out of its parent over its first half, so that one shade runs through the joint. */
  function ease(parent: (t: number) => T.Vector3, w: number, h: number) {
    const middle = Array.from({ length: 81 }, (_, i) => parent(i / 80)), first = pos.length / 3 - (w + 1) * (h + 1)
    for (let n = first; n < pos.length / 3; n++) {
      const share = 1 - 2 * Math.floor((n - first) / (w + 1)) / h
      if (share <= 0) break
      const p = new V().fromArray(pos, 3 * n)
      const near = middle.reduce((a, b) => p.distanceToSquared(b) < p.distanceToSquared(a) ? b : a)
      joints.push([n, p.sub(near).normalize(), share])
    }
  }
  function blade(w: number, h: number, region: number, sample: Sample, inner: boolean) {
    if (name === 'Dawnwheel' && lod !== 0) return dawnBlade(lod, region, sample, vertex, faces)
    if (name === 'Ember Harp' && lod !== 0) return harpPetal(lod, inner, sample, vertex, faces)
    patch(w, h, region, sample)
  }
  function drop(p: T.Vector3, r: number, h: number, color: number, glow: number) {
    const sample: Sample = (u, t) => [
      radial(p, tau * u, r * sin(PI * t) ** .72, h * (t - .5)),
      C(0x872337).lerp(C(color), t), C(glow).multiplyScalar(.67 + .75 * t), 1,
    ]
    if (name === 'Ember Harp' && lod !== 0) return harpPollen(lod, sample, vertex, faces)
    patch(detail(7, 4, 3), detail(5, 3, 2), tile.silk, sample)
  }
  function leaf(p: T.Vector3, a: number, reach: number, width: number, lift: number,
    arch: number, twist: number, from: number, to: number, glow: number, region: number, w: number, h: number, heart = 0, veins = 0, inner = false) {
    blade(w, h, region, (u, t) => {
      const s = 2 * u - 1, fan = region === tile.fan
      const bell = sin(PI * t)
      const spread = width * (fan ? 1 : .022 + bell ** .7 * (.69 + .58 * t))
      const fold = (.26 * s * s + .13 * Math.exp(-45 * s * s) + .027 * cos(4 * PI * s)) * spread
      const curl = .06 * spread * s ** 3 * sin(t * 22 + a)
      const v = radial(p, a + twist * t, reach * t, lift * t + arch * bell + fold + curl, spread * s)
      const edge = Math.abs(s) ** 9
      const color = C(from).lerp(C(to), t ** 1.35).multiplyScalar(.41 + .59 * Math.min(1, t * 2.6))
      if (!fan) color.lerp(C(region === tile.silk ? 0xffcb5c : 0xff9850), edge * .89)
      return [v, color, C(glow).multiplyScalar(.25 + .47 * t + .36 * edge), veins ? 2 + (fan ? 2.2 : 1) * broken(s, t, veins) : heart * (1 - t) ** 2]
    }, inner)
  }
  function flower(center: T.Vector3, scale: number, big: boolean) {
    const layers = big ? 3 : 2
    for (let j = 0; j < layers; j++) {
      const count = big ? 13 : 8
      for (let i = 0; i < count; i++) {
        const a = tau * i / count + j * golden
        const r = scale * (1 - .25 * j)
        leaf(center, a, r, r * (big ? .31 : .49), scale * (.29 + .29 * j + .074 * sin(a * 3)),
          scale * (.092 - .068 * j), .23 + .096 * j, 0x830843, [0xff2451, 0xff5828, 0xffc53e][j],
          [0xff1a20, 0xff5009, 0xff9921][j], tile.silk,
          big ? 6 : 4, big ? 9 : 5, .5, 0, j > 0)
      }
    }
    drop(center.clone().add(new V(0, .47 * scale, 0)), scale * .27, scale * 1.14, 0xffe873, 0xff970e)
    if (big) for (let i = 0; i < 16; i++) {
      const a = i * golden
      const style = (t: number) => radial(center, a, .29 * scale * t ** 2, scale * (1.09 + .15 * sin(a * 4)) * t)
      if (lod !== 0) dawnStamen(lod, a, style, vertex, faces)
      else {
        limb(style, () => .012, 3, 5, 0xff9c18, 0xffec94, 0, 0xff8604)
        drop(style(1), .033, .105, 0xffda42, 0xffce56)
      }
    }
  }

  if (name === 'Sunvault') {
    const wood = sunvaultWood(lod, limb, ease, vertex, faces, BARK)
    // The foot dives, and the roots with it: on a slope their ends stay under the sand downhill.
    const trunk = (t: number) => radial(root, .2, .76 * sin(t * 4), 6.55 * t - 1.3 * (1 - t) ** 14, .57 * t)
    const girth = (t: number) => .97 - .59 * t + .51 * (1 - t) ** 6
    // What grows out of a limb starts inside it, in its colour there. As thick as the limb and darker, the
    // open end of a bough showed round the trunk as a sawtooth line.
    const bark = (t: number) => C(0x552637).lerp(C(0xffb766), t)
    measure?.record('trunk', trunk, girth, .127)
    limb(trunk, t => girth(t) * detail(1, 1, 1.12), detail(24, 12, 6), detail(14, 9, 3),
      bark(0), bark(1), 8, 0x582006, BARK)
    for (let i = 0; i < 7; i++) {
      const a = i * golden
      const prop = (t: number) => radial(trunk(.47 * (1 - t)), a + .41 * t, .16 + 2.16 * t ** 2, -.11 * t)
      const width = (t: number) => .32 + .15 * sin(t * PI)
      measure?.record('root', prop, width, .127)
      wood.branch(trunk, prop, width, bark(.47), bark(0), 'root')
    }
    for (let i = 0; i < 6; i++) {
      const a = i * golden, length = 3.6 + random() * 1.6, joint = .54 + .077 * i, branch = trunk(joint)
      const bough = (t: number) => radial(branch, a + .27 * t, length * t ** 1.36,
        (7.1 - branch.y + .32 * i) * t + .42 * sin(t * tau), .47 * sin(t * PI))
      wood.branch(trunk, bough, t => Math.min(.61 - .44 * t, .7 * girth(joint) + .8 * t), bark(joint), 0xffc984, 'bough')
      for (let j = 0; j < 3; j++) {
        const b = a + .3 + (j - 1) * 1.45
        const fork = (t: number) => radial(bough(.78), b, 1.42 * t, (1.04 + .34 * cos(b)) * t ** 1.6)
        wood.branch(bough, fork, t => Math.min(.24 - .15 * t, .17 + .3 * t), bark(joint).lerp(C(0xffc984), .78), 0xf0a149, 'fork')
        const head = fork(1)
        for (let k = 0; k < 11; k++) {
          const angle = k * golden + b
          leaf(head, angle, (1.65 + .53 * cos(k * 4)) * detail(1, 1, 1.06), detail(.75, .75, .975),
            .48 * sin(3 * angle) - .32, detail(.68, .68, .54), .18,
            0x073f47, k % 3 ? 0x48c8ac : 0xcede64, 0x1eac8c, tile.fan, 4, 5, 0, k % 5 < 2 ? 1 + k + 7 * j + i : 0)
        }
        if (j !== 1) {
          const cord = (t: number) => radial(head, b, .35 * sin(2 * t), -t * (2.17 + .86 * cos(b * 2)))
          if (lod !== 2) {
            limb(cord, () => .028, 3, detail(6, 2, 0), 0x993222, 0xe78229)
            drop(cord(1), .19, .74, 0xffae20, 0xff8514)
          } else wood.pendant(cord, b)
        }
      }
    }
  }
  if (name === 'Ember Harp') {
    // The lowest half metre over the sand, which lies .35 up the mesh, is as sandy as bark is. It is all body above.
    const foot = (y: number) => Math.min(1, Math.max(0, 1.2 - y) / .6)
    for (let i = 0; i < 6; i++) {
      const a = i * golden, height = i ? 3 + random() * 2.4 : 6.7
      const spine = (t: number) => radial(root, a + .35 * t, i ? (.19 + .23 * i) * (1 - cos(PI * t)) : .13 * t,
        height * t, .21 * sin(t * tau))
      const r = (t: number) => (i ? .31 : .57) * (.66 + .53 * sin(PI * t) ** .65 + .27 * cos(3 * PI * t))
      measure?.record(i ? 'stem' : 'trunk', spine, r, .127)
      // Keep the fluted silhouette when straight chords span several ribs.
      const envelope = detail(1, 1.055, 1.18)
      // Put the last wide ring of the far central stem at its bulge.
      const row = (t: number) => !i && lod === 2 && t > .5 ? t - .04 * sin(tau * (t - .5)) : t
      limb(t => spine(row(t)), t => r(row(t)) * envelope, detail(24, 10, 4), detail(16, 8, 4),
        0x123348, 0x56cfa0, 8, 0x26846a, (_, t) => BODY - .5 * foot(height * t))
      if (lod !== 2) for (let k = 1; k <= 9; k++) for (let j = 0; j < 5; j++) {
        const t = k / 11, b = tau * j / 5 + t * 1.72
        const base = radial(spine(t), b, .86 * r(t), 0)
        const thorn: Sample = (u, v) => [radial(base, b, .18 * v, .265 * v,
          (u - .5) * .105 * (1 - v)), C(0xffc361), C(0xb44309)]
        if (lod === 0) patch(2, 1, tile.sword, thorn)
        else faces.push(vertex(tile.sword, 0, 0, thorn(0, 0)), vertex(tile.sword, 1, 0, thorn(1, 0)),
          vertex(tile.sword, .5, 1, thorn(.5, 1)))
      }
      flower(spine(1), i ? .64 : .92, false)
    }
  }
  if (name === 'Dawnwheel') {
    limb(t => new V(0, 1.39 * t - .14, 0), t => .13 + .12 * (1 - t),
      detail(14, 8, 4), detail(6, 3, 2), 0x0a3336, 0x30877c, 5, 0, BODY)
    for (let j = 0; j < 3; j++) {
      const count = 14
      for (let i = 0; i < count; i++) {
        const a = i * tau / count + golden * j
        leaf(radial(root, a, .02, .18 + .11 * j), a, 2.04 - j * .42, .42 - .054 * j,
          .27 + .58 * j + .115 * sin(a * 5), .32 - .085 * j, .16,
          0x06264c, [0x1586aa, 0x27c3b3, 0x84ddb4][j], 0x19b8a0,
          tile.sword, detail(8, 4, 2), detail(11, 7, 4), 0, (i + j) % 2 ? 0 : 1 + i + 5 * j)
      }
    }
    flower(new V(0, 1.19, 0), 1.03, true)
  }
  if (name === 'Windbells') {
    for (let i = 0; i < detail(27, 18, 10); i++) {
      const a = i * golden
      leaf(root, a, .82 + .37 * sin(a * 4), .13, .72 + .44 * sin(3 * a), .27, .43,
        0x56293b, 0xe8ab48, 0x984014, tile.sword, detail(3, 2, 1), detail(7, 4, 2))
    }
    for (let i = 0; i < 7; i++) {
      const a = golden * i, h = 1.24 + .73 * random()
      const reed = (t: number) => radial(root, a, .89 * t ** 1.7, h * sin(t * 1.98))
      limb(reed, t => .04 - .021 * t, detail(5, 3, 3), detail(11, 7, 4), 0x663131, 0xff9452)
      const tip = reed(1)
      patch(detail(16, 8, 4), detail(8, 5, 3), tile.silk, (u, t) => {
        const ripple = cos(6 * tau * u)
        return [radial(tip, tau * u, (.02 + .15 * t + .04 * sin(t * tau)) * (1 + .14 * ripple),
          -.33 * t + .04 * ripple * t), C(0x9e1741).lerp(C(0xffbc32), t), C(0xff4404).multiplyScalar(t), .3 * t ** 6]
      })
      drop(radial(tip, 0, 0, -.34), .068, .19, 0xffdb6a, 0xffb516)
    }
  }
  const geo = new T.BufferGeometry()
  geo.setIndex(faces)
  for (const [key, values] of Object.entries({ position: pos, color: rgb, sap, uv })) {
    geo.setAttribute(key, new T.Float32BufferAttribute(values, key === 'uv' ? 2 : key === 'sap' ? 4 : 3))
  }
  geo.computeVertexNormals()
  closeTubes(geo, grids)
  const normal = geo.getAttribute('normal')
  for (const [i, facing, share] of joints) {
    const n = new V().fromBufferAttribute(normal, i).lerp(facing, share).normalize()
    normal.setXYZ(i, n.x, n.y, n.z)
  }
  geo.computeBoundingSphere()
  return geo
}
