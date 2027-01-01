/**
 * The five native plants of the Badlands, grown from seeded curves (#864). Each species is built at
 * three levels from one skeleton, so the outline holds as the level changes: fewer and larger
 * leaves, fewer sides to a stem, the same limbs in the same places.
 *
 * Taken from the living plants: a plains cottonwood forks low into a few heavy limbs and carries its
 * leaves in separate masses with sky between them; an old Utah juniper keeps a ribbon of live bark
 * beside bleached dead wood; big sagebrush is many upright plumes on a short, splayed, shreddy
 * stem; soapweed is a ball of narrow leaves under a spire of hanging bells; prickly pear creeps
 * outward pad by pad.
 *
 * Normals on foliage face out of the mass a leaf belongs to, so a crown shades as one soft volume.
 */
import * as THREE from 'three/webgpu'
import { groundTones } from '../barkGround'
import { rng } from '../noise'
import { LOOK_BADLANDS } from '../regionalGeology'
import { CELL, type Cell } from './atlas'
import { SHAPE, type Kind } from './sites'

export type Tier = 0 | 1 | 2
type V = THREE.Vector3
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z)
const hex = (h: number) => new THREE.Color(h)
const TAU = Math.PI * 2, GOLDEN = 2.399963229728653
const mixHex = (a: number, b: number, t: number) => hex(a).lerp(hex(b), Math.max(0, Math.min(1, t)))
const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/** Metres each species' top sways in a wind of strength 1. */
const GIVE: Readonly<Record<Kind, number>> = { cottonwood: .17, juniper: .02, sage: .045, soapweed: .06, pear: .018 }

/** The Badlands' clay, from the ground's own palette. Every foot takes it, so nothing looks set down on the ground. */
const CLAY = groundTones(LOOK_BADLANDS).soil.getHex()

/**
 * One plant's mesh as it grows. `flora` carries, per vertex: how much light comes through it (0
 * wood, 1 leaf), how many metres it sways in a stiff wind (none at the root), how far it trembles in
 * metres, and where in the tremble it starts.
 */
class Mesh {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []
  readonly flora: number[] = []
  readonly uv: number[] = []
  readonly index: number[] = []
  readonly height: number
  constructor(private readonly kind: Kind) { this.height = SHAPE[kind].height }

  point(p: V, n: V, c: THREE.Color, leaf = 0, tremble = 0, phase = 0, cell: Cell = 'plain', u = .5, v = .5): number {
    const [cx, cy, cw, ch] = CELL[cell]
    this.uv.push(cx + cw * (.02 + .96 * u), cy + ch * (.02 + .96 * v))
    const l = Math.hypot(n.x, n.y, n.z) || 1, up = Math.max(0, Math.min(1.2, p.y / this.height))
    this.pos.push(p.x, p.y, p.z); this.nor.push(n.x / l, n.y / l, n.z / l)
    this.col.push(c.r, c.g, c.b)
    this.flora.push(leaf, up * up * GIVE[this.kind], tremble, phase)
    return this.pos.length / 3 - 1
  }
  tri(a: number, b: number, c: number) { this.index.push(a, b, c) }

  /** A round stem along `path`, its rings turned smoothly, closed to a soft point at the tip. */
  stem(path: readonly V[], radius: (t: number) => number, sides: number, paint: (t: number, turn: number) => THREE.Color, twist = 0, ribs = 0) {
    const first = this.pos.length / 3, n = path.length
    let side = v3(1, 0, 0)
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1)
      const along = path[Math.min(n - 1, i + 1)].clone().sub(path[Math.max(0, i - 1)]).normalize()
      side = side.clone().addScaledVector(along, -side.dot(along))
      if (side.lengthSq() < 1e-6) side.set(0, 0, 1).addScaledVector(along, -along.z)
      side.normalize()
      const across = along.clone().cross(side)
      for (let j = 0; j <= sides; j++) {
        const a = j / sides * TAU, w = a + twist * t
        const out = side.clone().multiplyScalar(Math.cos(w)).addScaledVector(across, Math.sin(w))
        const r = radius(t) * (1 + (ribs ? .16 * Math.cos(ribs * a) + .07 * Math.sin(2 * a + 1) : 0))
        this.point(path[i].clone().addScaledVector(out, r), out, paint(t, j / sides), 0, 0, 0, 'bark', j / sides, t)
      }
    }
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < sides; j++) {
      const k = first + i * (sides + 1) + j
      this.tri(k, k + 1, k + sides + 2); this.tri(k, k + sides + 2, k + sides + 1)
    }
  }

  /** A soft closed mass: an ellipsoid with rolling lumps. `bell` narrows its top and widens its mouth. */
  mass(centre: V, size: V, across: number, down: number, paint: (up: number, lump: number) => THREE.Color, leaf: number, seed: number, lumps = .16, axis?: V, o: { bell?: number; cell?: Cell } = {}) {
    const first = this.pos.length / 3
    const turn = new THREE.Quaternion()
    if (axis) turn.setFromUnitVectors(v3(0, 1, 0), axis.clone().normalize())
    for (let j = 0; j <= down; j++) for (let i = 0; i <= across; i++) {
      const th = j / down * Math.PI, a = i / across * TAU
      const d = v3(Math.sin(th) * Math.cos(a), Math.cos(th), Math.sin(th) * Math.sin(a))
      const lump = Math.sin(3 * a + seed) * Math.sin(2.3 * th + seed * 1.7) + .6 * Math.sin(5 * a - seed * 2.1) * Math.sin(th) ** 2
      const p = d.clone().multiply(size).multiplyScalar(1 + lumps * lump)
      const open = 1 - (o.bell ?? 0) * d.y
      p.x *= open; p.z *= open
      p.applyQuaternion(turn)
      const n = d.clone().divide(size).normalize().applyQuaternion(turn)
      this.point(p.add(centre), n, paint(d.y * .5 + .5, lump), leaf, 0, 0, o.cell, o.cell ? i / across : .5, o.cell ? 1 - j / down : .5)
    }
    for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) {
      const k = first + j * (across + 1) + i
      if (j > 0) this.tri(k, k + 1, k + across + 1)
      if (j < down - 1) this.tri(k + 1, k + across + 2, k + across + 1)
    }
  }

  /**
   * A spray of many leaves on one cupped sheet, `high` by `wide`, growing from `base` along `up` and
   * showing its face towards `face`. It is shaded by `out`, the way the whole mass bulges there.
   */
  spray(cell: Cell, base: V, up: V, face: V, out: V, high: number, wide: number, root: THREE.Color, tip: THREE.Color, o: { fold?: boolean; leaf?: number; tremble?: number; phase?: number; cup?: number } = {}) {
    const { fold = false, leaf = 1, tremble = 0, phase = 0, cup = .22 } = o
    const along = up.clone().normalize(), side = along.clone().cross(face)
    if (side.lengthSq() < 1e-4) side.set(along.y, -along.x, along.z * .3 + .1)
    side.normalize()
    const front = side.clone().cross(along).normalize()
    const cols = fold ? [0, .5, 1] : [0, 1], rows = fold ? [0, .55, 1] : [0, 1]
    const first = this.pos.length / 3
    for (const t of rows) for (const s of cols) {
      const x = s * 2 - 1
      const p = base.clone().addScaledVector(along, t * high).addScaledVector(side, x * wide * .5).addScaledVector(front, -cup * wide * (x * x * .5 + (t - .3) ** 2 * .7))
      this.point(p, out.clone().addScaledVector(side, x * .3).addScaledVector(along, (t - .5) * .4), root.clone().lerp(tip, t), leaf, tremble * (.3 + .7 * t), phase + s * 2, cell, s, t)
    }
    const c = cols.length
    for (let j = 0; j < rows.length - 1; j++) for (let i = 0; i < c - 1; i++) {
      const k = first + j * c + i
      this.tri(k, k + 1, k + c + 1); this.tri(k, k + c + 1, k + c)
    }
  }

  /**
   * One leaf from `base` along `dir`, widest `belly` of the way up, cupped along its midrib. `round`
   * gives it a blunt end of its own; without it the leaf is a kite of two triangles.
   */
  leaf(base: V, dir: V, out: V, length: number, width: number, root: THREE.Color, tip: THREE.Color, o: { belly?: number; round?: boolean; tremble?: number; phase?: number; leaf?: number; curl?: number } = {}) {
    const { belly = .42, round = false, tremble = 0, phase = 0, leaf = 1, curl = 0 } = o
    const along = dir.clone().normalize()
    const side = along.clone().cross(out)
    if (side.lengthSq() < 1e-6) side.set(along.z, 0, -along.x)
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0)
    side.normalize()
    const lift = side.clone().cross(along).normalize()
    const mid = root.clone().lerp(tip, .6)
    const at = (u: number, s: number) => base.clone().addScaledVector(along, u * length).addScaledVector(side, s * width).addScaledVector(lift, curl * u * u * length + Math.abs(s) * width * .3)
    const n = (s: number) => out.clone().addScaledVector(side, s * .35)
    const a = this.point(at(0, 0), out, root, leaf, 0, phase)
    const b = this.point(at(belly, .5), n(1), mid, leaf, tremble * .7, phase)
    const c = this.point(at(belly, -.5), n(-1), mid, leaf, tremble * .7, phase + .5)
    if (!round) {
      const d = this.point(at(1, 0), out, tip, leaf, tremble, phase)
      this.tri(a, b, c); this.tri(b, d, c)
      return
    }
    const d = this.point(at(.9, .24), n(.6), tip, leaf, tremble, phase), e = this.point(at(.9, -.24), n(-.6), tip, leaf, tremble, phase + .3)
    this.tri(a, b, c); this.tri(b, d, c); this.tri(d, e, c)
  }

  build(): THREE.BufferGeometry {
    // Placement keeps plants apart by SHAPE's radius, so no leaf may reach past it.
    const reach = SHAPE[this.kind].radius
    for (let i = 0; i < this.pos.length; i += 3) {
      const r = Math.hypot(this.pos[i], this.pos[i + 2])
      if (r > reach) { this.pos[i] *= reach / r; this.pos[i + 2] *= reach / r }
    }
    // Every plant darkens into its own shade at the foot, so none looks set down on the ground.
    const soil = SHAPE[this.kind].sink
    for (let i = 0; i < this.pos.length; i += 3) {
      const shade = .38 + .62 * smooth(soil * .6, soil + Math.min(.5, this.height * .3), this.pos[i + 1])
      for (let k = 0; k < 3; k++) this.col[i + k] *= shade
    }
    const geo = new THREE.BufferGeometry()
    geo.setIndex(this.index)
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    geo.setAttribute('pigment', new THREE.Float32BufferAttribute(this.col, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    geo.setAttribute('flora', new THREE.Float32BufferAttribute(this.flora, 4))
    geo.computeBoundingBox()
    geo.computeBoundingSphere()
    return geo
  }
}

/** Points along a bowed line from `a` to `b`, pushed by `bow` at its middle and given a slow wriggle. */
function limb(a: V, b: V, bow: V, steps: number, wriggle = 0, seed = 0): V[] {
  const path: V[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, arch = 4 * t * (1 - t)
    path.push(a.clone().lerp(b, t).addScaledVector(bow, arch)
      .add(v3(Math.sin(t * 7 + seed), 0, Math.cos(t * 6.1 + seed * 1.7)).multiplyScalar(wriggle * arch)))
  }
  return path
}
/** A bough that leaves `from` the way its limb was going and curves round to `to`. */
function bough(from: V, lead: V, to: V, steps: number): V[] {
  const knee = from.clone().addScaledVector(lead.clone().normalize(), from.distanceTo(to) * .5), path: V[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    path.push(from.clone().multiplyScalar((1 - t) ** 2).addScaledVector(knee, 2 * t * (1 - t)).addScaledVector(to, t * t))
  }
  return path
}
/** A direction on a ball by the golden angle: `i` of `n`, from `top` (1) down to `low` (-1). */
function onBall(i: number, n: number, top: number, low: number, turn = 0): V {
  const y = top + (low - top) * ((i + .5) / n), r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * GOLDEN + turn
  return v3(r * Math.cos(a), y, r * Math.sin(a))
}

// ---------------------------------------------------------------------------------------
// Cottonwood: 9 m, forking low, gold leaves in separate masses with sky between them
// ---------------------------------------------------------------------------------------

function cottonwood(tier: Tier): THREE.BufferGeometry {
  const m = new Mesh('cottonwood'), random = rng(8641)
  const bark = (t: number, a: number) => mixHex(CLAY, mixHex(0x8f8272, 0xd2c6b0, .5 + .5 * Math.cos(a * TAU * 5)).getHex(), smooth(.0, .12, t))
  const pale = (t: number) => mixHex(0xa89a86, 0xdacfba, t)
  const sides = [11, 7, 4][tier]
  // The bole leans a little and splits at chest height above a buggy's roof.
  const fork = v3(.18, 2.35, -.1)
  m.stem(limb(v3(0, -.25, 0), fork, v3(-.13, 0, .1), [6, 4, 2][tier]), t => .4 * (1 - .3 * t) + .3 * (1 - t) ** 4 + .07 * t ** 4, sides, bark, .5, tier === 0 ? 5 : 0)
  // Four heavy limbs, each ending in its share of the crown's masses.
  const limbs = [
    { a: .3, reach: 2.95, top: 6 }, { a: 1.95, reach: 2.1, top: 7.2 },
    { a: 3.5, reach: 3.05, top: 5.7 }, { a: 5.0, reach: 2.4, top: 6.6 },
  ]
  const clumps: { at: V; size: V; seed: number }[] = []
  for (const [i, l] of limbs.entries()) {
    const tip = v3(l.reach * Math.cos(l.a), l.top, l.reach * Math.sin(l.a))
    const path = limb(fork, tip, v3(Math.cos(l.a) * .45, -.4, Math.sin(l.a) * .45), [10, 7, 4][tier], .16, i)
    m.stem(path, t => .25 * (1 - t) ** .8 + .035, [8, 5, 3][tier], t => pale(.2 + .8 * t))
    clumps.push({ at: tip.clone().add(v3(0, .55, 0)), size: v3(1.25, .92, 1.2), seed: i })
    // Boughs leave the limb and reach outward and down to the skirts of the crown.
    for (let k = 0; k < 4; k++) {
      const at = Math.min(path.length - 2, Math.max(1, Math.round((path.length - 1) * (.36 + .16 * k)))), from = path[at], lead = path[at + 1].clone().sub(path[at - 1])
      const a = l.a + (k % 2 ? 1 : -1) * (.42 + .3 * random()), r = 3.35 + .85 * random() - k * .34
      const end = v3(r * Math.cos(a), 3.75 + k * 1.12 + .5 * random(), r * Math.sin(a))
      if (tier < 2) m.stem(bough(from, lead, end, tier ? 4 : 6), t => .095 * (1 - t) + .018, tier ? 3 : 5, () => pale(.8))
      clumps.push({ at: end, size: v3(.98 + .3 * random(), .66 + .2 * random(), .98 + .3 * random()), seed: i * 5 + k + 9 })
    }
  }
  clumps.push({ at: v3(.1, 8, 0), size: v3(1.3, .8, 1.25), seed: 40 })
  const middle = v3(0, 5.2, 0)
  // Bare twigs carry on past the leaves and break the crown's edge.
  if (tier < 2) for (const [i, c] of clumps.entries()) for (let k = 0; k < (tier ? 1 : 2); k++) {
    const away = c.at.clone().sub(middle).normalize().add(v3((random() - .5) * 2.6, .1 + .2 * random(), (random() - .5) * 2.6)).normalize()
    const end = c.at.clone().add(away.clone().multiply(c.size).multiplyScalar(1.12 + .22 * random()))
    m.stem(bough(c.at, v3(away.x, away.y - .9, away.z), end, tier ? 3 : 5), t => .024 * (1 - t) + .008, 3, () => pale(.75 + .02 * (i % 5)))
  }
  const each = [22, 12, 6][tier], big = [1.12, 1.5, 2.3][tier]
  for (const [index, c] of clumps.entries()) {
    // Far off, each limb keeps its tip and two of its boughs, so the crown stays even all round.
    if (tier === 2 && index < 20 && (index % 5 === 2 || index % 5 === 4)) continue
    const crown = c.at.clone().sub(middle).normalize()
    for (let i = 0; i < each; i++) {
      // The first few sprays fill the heart of the mass, in shade; the rest make its edge.
      const inner = i < each * .25, d = onBall(i, each, .95, -.75, c.seed), shell = inner ? .3 : .62 + .22 * random()
      const at = c.at.clone().add(d.clone().multiply(c.size).multiplyScalar(shell))
      const out = d.clone().multiplyScalar(.7).addScaledVector(crown, .6).add(v3(0, .25, 0)).normalize()
      // Twigs arch outward and hang at their ends, more so low on the crown.
      const up = v3(d.x + (random() - .5) * .9, .45 - .9 * random() + .4 * crown.y, d.z + (random() - .5) * .9).normalize()
      const face = d.clone().add(v3(random() - .5, random() * .6, random() - .5).multiplyScalar(.8)).normalize()
      const size = big * (.8 + .4 * random()), lit = inner ? .06 : .42 + .3 * d.y + .22 * crown.y + .2 * random()
      const tone = mixHex(0xa87a1e, 0xffd860, lit)
      // A few sprays are still green.
      if (random() < .12) tone.lerp(hex(0xa9b04a), .6)
      m.spray('gold', at.addScaledVector(up, -size * .5), up, face, out, size, size, tone.clone().multiplyScalar(.86), tone, { fold: tier === 0, tremble: .035, phase: random() * TAU })
    }
  }
  return m.build()
}

// ---------------------------------------------------------------------------------------
// Juniper: 3 m, a twisted bole half bleached to silver, dense blue green masses
// ---------------------------------------------------------------------------------------

function juniper(tier: Tier): THREE.BufferGeometry {
  const m = new Mesh('juniper'), random = rng(8642)
  const silver = (t: number, a: number) => mixHex(CLAY, mixHex(0xa9a59d, 0xe4e0d6, .5 + .5 * Math.cos(a * TAU * 3 + 9 * t)).getHex(), smooth(0, .1, t))
  const live = (t: number, a: number) => mixHex(CLAY, mixHex(0x7d6657, 0xa8907c, .5 + .5 * Math.sin(a * TAU * 4 + 7 * t)).getHex(), smooth(0, .1, t))
  const steps = [9, 5, 2][tier], sides = [9, 5, 3][tier]
  // Two ropes of wood wound round each other: the living one and the dead one.
  const rope = (turn: number, r: number, h: number, bend: V) => {
    const path: V[] = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, a = turn + 3.4 * t
      path.push(v3(Math.cos(a) * r * (1 - .4 * t), -.42 + (h + .24) * t, Math.sin(a) * r * (1 - .4 * t)).addScaledVector(bend, t * t))
    }
    return path
  }
  const bend = v3(.52, 0, .2)
  const alive = rope(0, .12, 1.45, bend), dead = rope(Math.PI, .12, 1.62, bend)
  m.stem(alive, t => .19 * (1 - .4 * t) + .13 * (1 - t) ** 4, sides, live, 2.2, tier ? 0 : 3)
  m.stem(dead, t => .17 * (1 - .45 * t) + .12 * (1 - t) ** 4, sides, silver, 2.6, tier ? 0 : 3)
  // Roots leave the bole on three sides and dive into the ground well before their ends.
  for (const [i, a] of [.5, 2.7, 4.5].entries()) {
    const out = v3(Math.cos(a), 0, Math.sin(a)), at = (along: number, y: number) => out.clone().multiplyScalar(along).setY(y)
    const path = bough(v3(.06, .46, .02), at(1, -.55), at(.66 + .08 * i, -.4), [7, 5, 3][tier])
    m.stem(path, t => .13 + .05 * t * (1 - t) - .09 * t, [7, 5, 3][tier], (t, turn) => (i === 1 ? silver : live)(.3 + .7 * t, turn), .5)
  }
  const top = alive[alive.length - 1], bare = dead[dead.length - 1]
  // Two bleached snags stand clear of the foliage, blunt and weathered at their ends.
  for (const [i, end] of [v3(-.52, 2.5, -.42), v3(-.95, 1.72, .3)].entries())
    if (tier < 2 || i === 0) m.stem(limb(bare, end, v3(-.08, -.12, .1), [6, 3, 2][tier], .06, i * 3), t => .085 * (1 - t) + .022, [6, 4, 3][tier], (t, a) => silver(.3 + .7 * t, a), 1.5)
  const clumps = [
    { p: v3(.62, 2.45, .2), s: v3(.62, .47, .58) }, { p: v3(1.08, 1.85, .42), s: v3(.5, .38, .5) },
    { p: v3(.35, 2.05, .85), s: v3(.55, .4, .5) }, { p: v3(.72, 1.9, -.6), s: v3(.55, .4, .5) },
    { p: v3(.05, 2.62, -.12), s: v3(.46, .36, .46) }, { p: v3(-.3, 1.75, .92), s: v3(.42, .3, .38) },
    { p: v3(.1, 1.72, -1.02), s: v3(.42, .3, .38) }, { p: v3(1.05, 1.3, -.2), s: v3(.4, .28, .42) },
  ]
  const each = [66, 26, 9][tier], big = [.3, .42, .66][tier]
  for (const [i, c] of clumps.entries()) {
    if (tier < 2) m.stem(limb(top, c.p, v3(0, -.16, 0), tier ? 2 : 4, .07, i), t => .075 * (1 - t) + .025, tier ? 3 : 5, (t, a) => live(.2 + .8 * t, a))
    for (let k = 0; k < each; k++) {
      const inner = k % 3 === 0, d = onBall(k, each, .97, -.8, i)
      const at = c.p.clone().add(d.clone().multiply(c.s).multiplyScalar(inner ? .4 : .7 + .16 * random()))
      // Tufts point every way out of the mass, and only lean to the light.
      const up = d.clone().add(v3((random() - .5) * 1.5, .3 + (random() - .5) * 1.1, (random() - .5) * 1.5)).normalize()
      const face = d.clone().add(v3(random() - .5, random() * .5, random() - .5)).normalize()
      const size = big * (.8 + .35 * random()), tone = mixHex(0x35554b, 0xa6c9b0, inner ? .06 : .36 + .36 * d.y + .34 * random())
      // A few pale blue berries, each set on the middle of its own tuft.
      if (tier === 0 && k % 13 === 4) m.mass(at.clone().addScaledVector(face, .012), v3(.022, .022, .022), 5, 3, () => hex(0xa9bcd6), 0, k, 0)
      m.spray('scale', at.addScaledVector(up, -size * .48), up, face, d.clone().add(v3(0, .35, 0)).normalize(), size, size * .95, tone.clone().multiplyScalar(.6), tone, { leaf: .5, tremble: .004, phase: random() * TAU })
    }
  }
  return m.build()
}

// ---------------------------------------------------------------------------------------
// Sagebrush: a soft silver dome of upright plumes on a short splayed stem
// ---------------------------------------------------------------------------------------

function sage(tier: Tier): THREE.BufferGeometry {
  const m = new Mesh('sage'), random = rng(8643)
  const wood = (t: number) => mixHex(CLAY, 0xb5a898, smooth(.05, .45, t))
  const plumes = [38, 17, 8][tier], high = [.5, .57, .74][tier], wide = [.36, .5, .84][tier]
  for (let i = 0; i < plumes; i++) {
    // Plumes splay from a short stem: upright in the middle, leaning out and lower at the skirt.
    const f = (i + .5) / plumes, a = i * GOLDEN, r = .4 * Math.sqrt(f)
    const out = v3(Math.cos(a), 0, Math.sin(a)), foot = v3(r * .62 * out.x, .2 - .17 * f + .06 * Math.sin(i * 5.3) - (tier === 2 ? .15 : 0), r * .62 * out.z)
    const up = v3(out.x * f * .95, 1 - .42 * f, out.z * f * .95).add(v3((random() - .5) * .3, 0, (random() - .5) * .3)).normalize()
    if (tier === 0 && i % 5 === 3 || tier === 1 && i % 5 === 3)
      m.stem(limb(v3(foot.x * .15, -.08, foot.z * .15), foot.clone().addScaledVector(up, .12), v3(foot.x * .3, -.03, foot.z * .3), tier ? 2 : 4, .03, i), t => .034 * (1 - t) + .012, tier ? 3 : 5, wood, 1)
    const size = high * (.82 + .36 * random()) * (1 - .22 * f), lit = .45 + .4 * (1 - f) + .3 * random()
    const tone = mixHex(0x8fa38c, 0xe2ead6, lit)
    // The dome leads the shading, so a shrub is one round thing at a glance.
    m.spray('silver', foot, up, out.clone().multiplyScalar(f + .1).add(v3(random() - .5, .1, random() - .5)), v3(out.x * f, .85 - .45 * f, out.z * f).normalize(), size, wide * (.85 + .3 * random()), mixHex(0x5d5546, 0x7a8672, .2 + .4 * (1 - f)), tone, { fold: tier === 0, leaf: .7, tremble: .006, phase: random() * TAU, cup: .3 })
  }
  // Last year's flower wands: a straw haze over the dome that gives a drift its feathered top.
  const shade = (up: number) => mixHex(0x5f6f5c, 0xa9b9a0, up)
  const wands = [9, 5, 0][tier]
  for (let i = 0; i < wands; i++) {
    const a = i * GOLDEN + 1, r = .34 * Math.sqrt((i + .5) / wands)
    const base = v3(r * Math.cos(a), .5, r * Math.sin(a)), dir = v3(base.x * .9, 1, base.z * .9).normalize()
    const n = v3(base.x, .8, base.z).normalize(), straw = mixHex(0xb7ab7c, 0xe2d7a6, random())
    if (tier) m.leaf(base, dir, n, .33, .035, shade(.6), straw, { belly: .7, leaf: .7, tremble: .012, phase: i })
    else m.leaf(base, dir, n, .4, .009, shade(.5), straw, { belly: .3, leaf: .4, tremble: .011, phase: i })
    if (!tier) for (let k = 0; k < 11; k++) {
      const q = base.clone().addScaledVector(dir, .06 + k * .032)
      m.leaf(q, dir.clone().add(v3(Math.cos(k * 2.4), 0, Math.sin(k * 2.4)).multiplyScalar(.45)), n, .055, .02, shade(.7), straw, { leaf: .7, tremble: .01 + k * .001, phase: i })
    }
  }
  return m.build()
}

// ---------------------------------------------------------------------------------------
// Soapweed: a ball of narrow leaves under a spire of cream bells
// ---------------------------------------------------------------------------------------

function soapweed(tier: Tier): THREE.BufferGeometry {
  const m = new Mesh('soapweed'), random = rng(8644)
  const blades = [84, 34, 13][tier], cuts = [3, 2, 1][tier]
  for (let i = 0; i < blades; i++) {
    const d = onBall(i, blades, .93, .02), long = .5 + .1 * random(), wide = [.015, .026, .07][tier]
    const flat = v3(d.x, 0, d.z).normalize(), side = v3(-flat.z, 0, flat.x)
    const tone = mixHex(0x5f7f68, 0xa9c3a2, .25 + .5 * d.y + .25 * random())
    let left = -1, right = -1
    for (let k = 0; k <= cuts; k++) {
      const t = k / cuts, droop = .16 * t * t * (1 - d.y)
      const p = d.clone().multiplyScalar(.03 + long * t).add(v3(0, .07 - droop, 0))
      // Blunt at the end: a leaf, never a point.
      const w = wide * (k === cuts ? .42 : .75 + .5 * Math.sin(Math.PI * Math.min(1, t * 1.2)))
      const n = v3(0, 1, 0).addScaledVector(d, .55), c = mixHex(CLAY, tone.getHex(), smooth(0, .3, t + .06)).lerp(hex(0xd9e0bd), t * t * .4)
      const a = m.point(p.clone().addScaledVector(side, w), n.clone().addScaledVector(side, .5), c, .45, .006 * t, i)
      const b = m.point(p.clone().addScaledVector(side, -w), n.clone().addScaledVector(side, -.5), c, .45, .006 * t, i)
      if (left >= 0) { m.tri(left, right, a); m.tri(right, b, a) }
      left = a; right = b
    }
  }
  const stalk = limb(v3(0, -.1, 0), v3(.06, 1.42, .03), v3(-.03, 0, .02), [7, 4, 2][tier])
  m.stem(stalk, t => .021 * (1 - .7 * t), [6, 4, 3][tier], t => mixHex(0x7f9169, 0xb9b487, t))
  const bells = [32, 15, 0][tier]
  if (tier === 2) m.mass(v3(.03, .98, .015), v3(.095, .47, .095), 5, 4, up => mixHex(0xf6eed3, 0xcfd3a0, smooth(.55, 1, up)), .45, 1, 0)
  for (let i = 0; i < bells; i++) {
    const t = i / (bells - 1), a = i * GOLDEN, bud = t > .74, size = (bud ? .03 - .03 * (t - .74) : .056 - .02 * t) * [1, 1.3][tier === 0 ? 0 : 1]
    const off = size * (bud ? .7 : 1.25), at = v3(.06 * t + Math.cos(a) * off, .62 + .79 * t, .03 * t + Math.sin(a) * off)
    const cream = (up: number) => bud ? mixHex(0xe9e3bd, 0xb4bd86, up * .7) : mixHex(0xfaf3dc, 0xcfd3a0, smooth(.62, 1, up))
    // Buds at the tip are closed and look up; below them the bells hang, mouth down.
    m.mass(at, v3(size * .7, size * 1.1, size * .7), [7, 5, 4][tier], [5, 3, 2][tier], cream, .45, i, tier || bud ? 0 : .08, v3(Math.cos(a) * (bud ? .5 : -.4), 1, Math.sin(a) * (bud ? .5 : -.4)), { bell: bud ? .15 : .34 })
  }
  return m.build()
}

// ---------------------------------------------------------------------------------------
// Prickly pear: a low mat of round pads, half its flowers yellow and half magenta
// ---------------------------------------------------------------------------------------

function pear(tier: Tier): THREE.BufferGeometry {
  const m = new Mesh('pear'), random = rng(8645)
  // Pads in the ground: x, z, the way they face, how far they lean, size. A third of each is buried.
  const ground = [
    [-.33, .02, .4, .18, .19], [-.5, -.2, 1.7, .42, .165], [-.4, .3, 2.8, .36, .17], [-.12, -.27, -.5, .34, .16],
    [.27, .1, 2.1, .2, .19], [.48, -.14, .9, .42, .165], [.4, .36, -.7, .38, .165], [.06, .05, 1.2, .3, .155],
  ]
  // Pads on pads: the parent, how far round its rim they sit (0 is the top), their turn from it, size, flower.
  const upper = [
    [0, -.45, .5, .14, 1], [0, .6, -.6, .125, 1], [4, .4, .6, .14, 1], [4, -.62, -.5, .12, 1],
    [2, .25, .7, .125, 1], [5, -.2, .8, .12, 1], [8, .3, .7, .1, 1], [10, -.3, -.7, .1, 1],
  ]
  const pads: { at: V; axis: V; face: V; size: number; flower: boolean; buried: boolean }[] = []
  for (const [x, z, turn, lean, size] of ground) {
    const face = v3(Math.cos(turn), 0, Math.sin(turn)), axis = v3(0, 1, 0).addScaledVector(face, lean).normalize()
    face.addScaledVector(axis, -face.dot(axis)).normalize()
    pads.push({ at: v3(x, 0, z).addScaledVector(axis, size * .36), axis, face, size, flower: false, buried: true })
  }
  for (const [from, round, turn, size, flower] of upper) {
    const p = pads[from], side = p.axis.clone().cross(p.face)
    const out = p.axis.clone().multiplyScalar(Math.cos(round)).addScaledVector(side, Math.sin(round) * .82)
    // The joint is inside the parent's rim, and the new pad reaches a fifth of its length below it.
    const axis = out.clone().normalize().add(v3(0, .5, 0)).normalize(), face = p.face.clone().applyAxisAngle(axis, turn)
    face.addScaledVector(axis, -face.dot(axis)).normalize()
    pads.push({ at: p.at.clone().addScaledVector(out, p.size * .86).addScaledVector(axis, size * .7), axis, face, size, flower: !!flower, buried: false })
  }
  const kept = tier === 2 ? [0, 1, 2, 4, 5, 6, 8, 10] : tier === 1 ? [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12] : pads.map((_, i) => i)
  for (const i of kept) {
    const { at: foot, axis, face, size: s, flower, buried } = pads[i], x = foot.x, first = m.pos.length / 3, tone = random()
    m.mass(v3(0, 0, 0), v3(s * .82, s, s * .23), [11, 7, 5][tier], [7, 4, 3][tier],
      up => mixHex(CLAY, mixHex(0x6b8f74, 0xa6bf94, .25 + .5 * up + .25 * tone).getHex(), buried ? smooth(.28, .5, up) : 1), .12, i, .03, undefined, { cell: 'pad' })
    const basis = new THREE.Matrix4().makeBasis(axis.clone().cross(face), axis, face), p = v3(), n = v3()
    for (let k = first; k < m.pos.length / 3; k++) {
      p.fromArray(m.pos, k * 3).applyMatrix4(basis).add(foot).toArray(m.pos, k * 3)
      n.fromArray(m.nor, k * 3).applyMatrix4(basis).toArray(m.nor, k * 3)
      m.flora[k * 4 + 1] = 0
    }
    if (!flower) continue
    const gold = x < 0, rim = foot.clone().addScaledVector(axis, s * .94)
    const petals = [10, 6, 4][tier], wide = [.062, .075, .1][tier]
    for (let k = 0; k < petals; k++) {
      const a = k * GOLDEN, out = v3(Math.cos(a), .75 + .5 * (k / petals), Math.sin(a))
      const root = hex(gold ? 0xd98a1c : 0xb01d62), tip = hex(gold ? 0xffdf57 : 0xf364a8)
      m.leaf(rim, out, v3(-out.x * .4, 1, -out.z * .4).normalize(), wide, wide * .8, root, tip, { belly: .6, round: tier === 0, leaf: .45, tremble: .002, phase: k })
    }
    if (tier === 0) m.mass(rim.clone().add(v3(0, .022, 0)), v3(.013, .016, .013), 5, 3, () => hex(0xf7e08a), .3, k0(i), 0)
  }
  return m.build()
}
const k0 = (i: number) => i * 1.3

const GROW: Readonly<Record<Kind, (tier: Tier) => THREE.BufferGeometry>> = { cottonwood, juniper, sage, soapweed, pear }
/** One species at one level: 0 beside the camera, 1 across a clearing, 2 far off. */
export function growPlant(kind: Kind, tier: Tier): THREE.BufferGeometry { return GROW[kind](tier) }
