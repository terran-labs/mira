import * as T from 'three/webgpu'
import { drain } from '../../../core/sliced'
import { thinRed } from '../thinParts'
import type { Study } from './walk'

type V = T.Vector3
const { sin, cos, PI } = Math
const smooth = T.MathUtils.smoothstep
const colour = (hex: number) => new T.Color(hex)

export type Detail = 0 | 1 | 2

/** Positions in the body's bind frame. One material for the saddle, face,
 * eight legs and twenty five bones. The geometry never changes during a step. */
class Skin {
  constructor(readonly mobile:boolean, readonly full:boolean) {}
  private positions: number[] = []
  private colours: number[] = []
  private light: number[] = []
  private normals = new Map<number, V>()
  private indices: number[] = []
  private bones: number[] = []
  private weights: number[] = []

  point(p: V, c: T.Color, bone = 0, other = bone, weight = 0, radius = 0, dayMark = 0, grain = 1) {
    const id = this.positions.length / 3
    this.positions.push(p.x, p.y, p.z)
    this.colours.push(this.mobile && radius ? thinRed(c.r,radius) : c.r, c.g, c.b)
    // U is positive on the shell, negative down the legs. V carries
    // the grain and fold depth. The small saddle markings use V < 0.
    this.light.push(dayMark, grain)
    this.bones.push(bone, other, 0, 0)
    this.weights.push(1 - weight, weight, 0, 0)
    return id
  }

  smoothAt(id: number, normal: V) {
    this.normals.set(id, normal)
  }

  stem(foot: number[], tip: number[]) {
    this.indices.push(foot[0], tip[0], foot[1], foot[1], tip[0], tip[1])
  }

  /** Share the seam and poles so each has a single normal. */
  join(first: number[], next: number[]) {
    // Spend more sides at sockets and the widest part of the body. Advance
    // around unequal rings by angle so every vertex shares its neighbours.
    if(first.length!==next.length && first.length>1 && next.length>1) {
      let i=0,j=0
      while(i<first.length || j<next.length) {
        const a=first[i%first.length], b=next[j%next.length]
        const advance=(i+1)*next.length <= (j+1)*first.length
        this.indices.push(a,b,advance ? first[++i%first.length] : next[++j%next.length])
      }
      return
    }
    const n = Math.max(first.length, next.length)
    for (let j = 0; j < n; j++) {
      const a = first[j % first.length], b = first[(j + 1) % first.length]
      const c = next[j % next.length], d = next[(j + 1) % next.length]
      if (a !== b) this.indices.push(a, c, b)
      if (c !== d) this.indices.push(b, c, d)
    }
  }

  oval(sides: number, count: number, place: (angle: number, latitude: number) => number) {
    let last = [place(0, -PI / 2)]
    for (let i = 1; i <= count; i++) {
      const n = i === count ? 1 : sides >= 64 && Math.min(i, count - i) <= 2 ? sides / 2 : sides
      const ring = Array.from({ length:n }, (_, j) => place(j * 2 * PI / n, PI * (i / count - .5)))
      this.join(last, ring)
      last = ring
    }
  }

  geometry() {
    const g = new T.BufferGeometry()
    g.setIndex(this.indices)
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.computeVertexNormals()
    for (const [id, n] of this.normals) g.attributes.normal.setXYZ(id, n.x, n.y, n.z)
    g.setAttribute('color', new T.Float32BufferAttribute(this.colours, 3))
    g.setAttribute('uv', new T.Float32BufferAttribute(this.light, 2))
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(this.bones, 4))
    g.setAttribute('skinWeight', new T.Float32BufferAttribute(this.weights, 4))
    return g
  }
}

// Sixteen curved meridians meet the cream underside. Keep a smooth patch
// just around the eyes, then continue the creases below the chin.
const sweep = (y: number) => .28 * y + .07 * y * y
function pleat(a: number, b: number, underside = false) {
  const y = sin(b), x = cos(a) * cos(b)
  const face = smooth(x, .81, .954) * smooth(y, underside ? -.12 : -.23, .054)
  const lower = underside ? smooth(y, -1, -.916) : smooth(y, -.963, -.54)
  const depth = (1 - face) * lower * (1 - smooth(y, .22, .57))
  return depth * (.5 - .5 * cos(16 * (a - sweep(y))))
}

function shellPoint(a: number, b: number, extra = 0, relief = 1) {
  const y = sin(b), side = cos(b)
  const r = side * (1 - .021 * relief * pleat(a, b) ** 6 + extra)
  // Broad hindquarters, a shallow chin and a gently flattened underside.
  return new T.Vector3(.339 * r * cos(a), .203 * y * (1 + .12 * Math.min(0, y) + extra),
    .265 * r * sin(a) * (1 - .125 * side * cos(a)))
}

function amber(a: number, b: number) {
  const y = sin(b), x = cos(a) * cos(b)
  const edge = y - .076 * x + (.044 * cos(5 * a) + .024 * sin(9 * a)) * cos(b)
  const c = colour(0xffebc9).lerp(colour(0xefa243), smooth(y, -.84, -.16))
    .lerp(colour(0xe99a36), smooth(y, -.12, .35))
    .multiplyScalar(1.04 + .27 * smooth(-y, .25, .87))
  c.lerp(colour(0xaea033), smooth(edge, .32, .53))
    .lerp(colour(0x536232), smooth(edge, .46, .64))
    .lerp(colour(0x81883b), smooth(edge, .73, 1))
  return { c, shellMask: 1 - smooth(edge, .18, .49) }
}

function shell(skin: Skin, detail: Detail) {
  const relief = detail === 0 ? 1 : 0
  skin.oval(skin.full ? 128 : [64,32,16][detail], skin.full ? 30 : [19,11,8][detail], (angle, b) => {
    // Put a vertex on each crease and close neighbours on each shoulder.
    const a = angle + PI / 16 + sweep(sin(b)) - relief * .018 * sin(16 * angle)
    const crease = relief * pleat(a, b)
    const { c, shellMask } = amber(a, b)
    // Continue the same painted meridians under the belly without moving a vertex.
    const light = shellMask * (1 + relief * pleat(a, b, true))
    return skin.point(shellPoint(a, b, 0, relief), c, 0, 0, 0, 0, light, 1 + crease)
  })
  sprigs(skin, detail)
}

function sprigs(skin: Skin, detail: Detail) {
  const ink = colour(0xefd198)
  const lift = skin.full ? .006 : [.012, .023, .055][detail]
  const rays = skin.full ? 8 : [6,4,4][detail]
  // The same quads and fans bound the ink. Within each quad U runs
  // along the shoot, V across it. A fan has its own radial coordinates.
  const mark = (p: V, u: number, v: number) => skin.point(p, ink, 0, 0, 0, 0, u, v - 3)
  function bead(a: number, b: number, size: number) {
    const centre = mark(shellPoint(a, b, lift + .004), 8, 0)
    skin.join([centre], Array.from({length:rays}, (_,j) => {
      const t = 2 * PI * j / rays
      return mark(shellPoint(a + .021 * sin(t) / cos(b), b + .029 * cos(t), lift),
        8 + sin(t) / size, cos(t) / size)
    }))
  }
  function stem(a: number, b: number, da: number, db: number, bend: number, size: number) {
    const w = .012 / Math.hypot(da * cos(b), db)
    const cross = (u:number,v:number,t:number) => [-1,1].map(d =>
      mark(shellPoint(u + d * w * db / cos(b), v - d * w * da * cos(b), lift),
        4 + t, d / bend))
    skin.stem(cross(a,b,0), cross(a+da,b+db,1))
    bead(a + da, b + db, size)
  }
  // Alternate the slant and stagger the two rows so they read as separate
  // shoots. Angular widths increase towards the crown to keep the beads round.
  for (const n of [12,8]) for (let j = 0; j < n; j++) {
    const a = (j + (n === 12 ? .18 : .45)) * 2 * PI / n
    const b = (n === 12 ? .45 : .86) + .09 * cos(a) + .034 * sin(2.7 * j)
    const turn = (j % 2 ? 1 : -1) * (.93 + .09 * sin(1.7 * j + n))
    const size = .85 + .12 * cos(2.4 * j + n)
    if (detail === 2) {
      bead(a, b + .17, size)
      continue
    }
    const slant = (j % 2 ? .065 : -.065) / cos(b)
    stem(a, b, slant, .218, turn, size)
    stem(a + slant * .35, b + .076, -.081 / cos(b), .061, -turn, .68 + .12 * sin(j + n))
    if (!detail) stem(a + slant * .55, b + .12, .074 / cos(b), .054, turn, 1.48 - size)
  }
}

// A shallow cornea sits in a turned lip of the shell. A little disk catches
// the sky. Neither the rim nor the iris needs the hidden half of a sphere.
function eyes(skin: Skin, detail: Detail) {
  const sides = skin.full ? 24 : [14, 9, 6][detail]
  for (const side of [-1, 1]) {
    const a = side * .16, b = .113
    const at = shellPoint(a, b)
    const normal = new T.Vector3(1, .19, side * .229).normalize()
    const right = new T.Vector3().crossVectors(normal, new T.Vector3(0, 1, 0)).normalize()
    const up = new T.Vector3().crossVectors(right, normal)
    const point = (x: number, y: number, depth: number, c: T.Color, warm = 0) =>
      skin.point(at.clone().addScaledVector(normal, depth).addScaledVector(right, x)
        .addScaledVector(up, y), c, 0, 0, 0, 0, warm, 0)
    let last = [point(0, 0, .0108, colour(0x1c110d))]
    const cheek = amber(a,b).c
    function ring(r: number, depth: number, ink: number, iris = false) {
      const row = Array.from({length:sides}, (_,j) => {
        const t = 2 * PI * j / sides, c = colour(ink)
        if (iris) c.lerp(colour(0x75451a), smooth(-cos(t), .16, 1))
          .lerp(colour(0x456276), smooth(cos(t), .27, 1))
        // Finish the visible rim halfway across the lip. The outer
        // rings take the cheek colour, leaving the iris and glint alone.
        const warm = smooth(r, .0164, .0195)
        c.lerp(cheek, warm)
        return point(r * sin(t), r * cos(t), depth, c, warm)
      })
      skin.join(last, row)
      last = row
    }
    if (detail === 0) ring(.0105, .009, 0x1c110d, true)
    ring(.0156, .0052, 0x301a0b, true)
    if (detail < 2) ring(.0164, .002, 0x592304)
    ring(.0183, .0039, 0xc37021)
    if (detail === 0) ring(.021, .004, 0xffbe5c)
    ring(.032, -.006, 0xefa243)
    const n = skin.full ? 16 : [12, 6, 4][detail]
    const gleam = colour(0xfffee5).multiplyScalar(1.65)
    const dot = (x:number, y:number) => point(.004 + x, .006 + y, .0108 - .15 * x - .22 * y, gleam)
    skin.join([dot(0,0)], Array.from({length:n}, (_,j) => {
      const t = 2 * PI * j / n
      return dot(.0027 * sin(t), .0027 * cos(t))
    }))
  }
}

interface Station {
  at: V
  radius: number
  ink: number
  bone: number
  other: number
  mix: number
  sides: number
}

/** Bow in the leg's own plane. The end of the reed still lands exactly on
 * the solved foot, even when that foot feels its way down the far slope. */
function bow(start: V, end: V, height: number) {
  const axis = end.clone().sub(start).normalize()
  const bend = new T.Vector3(0, 1, 0).addScaledVector(axis, -axis.y).normalize()
  return (u: number) => start.clone().lerp(end, u).addScaledVector(bend, height * 4 * u * (1 - u))
}

function leg(skin: Skin, study: Study, i: number, frame: T.Matrix4, detail: Detail) {
  const bones = study.limbs[i], base = 1 + 3 * i
  const local = (bone: T.Bone) => new T.Vector3().setFromMatrixPosition(bone.matrixWorld).applyMatrix4(frame)
  const hip = local(bones.upper), knee = local(bones.lower), toe = local(bones.foot)
  const stations: Station[] = []
  const cane = 0xd56916, sun = 0xee902b, milk = 0xffdf94, green = 0x46552b
  const size = study.probes.includes(i) ? .90 : 1
  const socket = skin.full ? 18 : [12,7,4][detail]
  const shaft = skin.full ? 10 : [6,5,4][detail]
  const joint = skin.full ? 12 : [8,6,4][detail]
  function add(at: V, r: number, ink: number, bone: number, other = bone, mix = 0, sides = shaft) {
    stations.push({ at, radius:r * size, ink, bone, other, mix, sides })
  }

  // Follow the surface below the socket. Turn onto the axis of the leg
  // within the flare so the first exposed span leaves along the same arc.
  const a = Math.atan2(hip.z / .265, hip.x / .339), b = -.048
  const flank = (u:number, v:number) => shellPoint(u, v, 0, detail ? 0 : 1)
  const root = flank(a,b)
  const tangent = flank(a+.08,b).sub(flank(a-.08,b)).normalize()
  const outward = new T.Vector3(tangent.z, 0, -tangent.x)
  const thigh = bow(root, knee, .034), shin = bow(knee, toe, .044)
  add(root.clone().addScaledVector(outward,-.008), .061, 0xf8ab51, 0, 0, 0, socket)
  if (detail < 2) add(root.clone().addScaledVector(outward,.005), .047, 0xffbb64, 0, 0, 0, socket)
  if (!detail) add(thigh(.033), .032, 0xf7ac55, 0, base, .16, socket)
  add(thigh(.064), .024, 0xe88b30, 0, base, .51, socket)
  const cuffEnd = stations.length
  if (!detail) add(thigh(.16), .021, cane, base)
  add(thigh(.38), .019, sun, base)
  if (detail < 2) add(thigh(.69), .017, cane, base)
  add(thigh(.816), .016, sun, base)
  if (!detail) add(thigh(.836), .018, milk, base)

  // The first cream band follows the whole turn of the knee.
  const start = thigh(.898), end = shin(.066)
  const steps = detail ? 2 : 6
  for (let j = 0; j <= steps; j++) {
    const f = j / steps
    const at = start.clone().lerp(knee, f).lerp(knee.clone().lerp(end, f), f)
    add(at, .018 + .002 * sin(PI * f), j === steps ? sun : milk, base, base + 1, f, joint)
  }

  function lower(u: number, radius: number, ink: number) {
    add(shin(u), radius, ink, base + 1)
  }
  if (detail < 2) lower(.114, .016, cane)
  if (!detail) lower(.206, .015, sun)
  lower(.271, .0145, cane)
  if (detail < 2) lower(.285, .0165, milk)
  lower(.336, .016, milk)
  if (detail < 2) lower(.348, .014, sun)
  if (!detail) lower(.429, .0135, cane)
  lower(.516, .013, sun)
  if (detail < 2) lower(.529, .015, milk)
  lower(.589, .014, milk)
  if (detail < 2) lower(.602, .012, cane)
  if (!detail) lower(.69, .011, 0xb9691b)
  const tipStart = stations.length
  lower(.78, .009, green)
  if (!detail) lower(.902, .0075, green)
  if (detail < 2) lower(.967, .006, 0x35462a)
  add(shin(.991), .005, 0x293b25, base + 1, base + 2, .5)
  add(toe, 0, 0x293b25, base + 2)

  let prev: number[] = []
  const armLength = knee.distanceTo(root)
  const across = new T.Vector3().crossVectors(knee.clone().sub(hip), toe.clone().sub(knee)).normalize()
  for (const [j, s] of stations.entries()) {
    // Full shell light at the flare, then copper, cream and an unlit green tip.
    const reach = s.at.distanceTo(root) / armLength
    const copper = s.bone === base + 1 ? .64 : 1 - .36 * smooth(reach, .04, .78)
    const light = s.ink === milk ? -2 : j < tipStart ? -copper : 0
    const next = stations[Math.min(j + 1, stations.length - 1)].at
    const axis = j < cuffEnd - 2 ? outward : next.clone().sub(stations[Math.max(j - 1, 0)].at).normalize()
    across.addScaledVector(axis, -axis.dot(across)).normalize()
    const along = new T.Vector3().crossVectors(across, axis)
    const ring = Array.from({length:s.radius ? s.sides : 1}, (_, k) => {
      const t = 2 * PI * k / s.sides
      const n = across.clone().multiplyScalar(cos(t)).addScaledVector(along, sin(t))
      const v = s.at.clone().addScaledVector(n, s.radius)
      if (j < cuffEnd - 1) {
        const edge = j < cuffEnd - 2 || j === 0
        const u = a + n.dot(tangent) * s.radius / Math.hypot(.339 * sin(a), .265 * cos(a))
        const h = b + n.y * s.radius / .203
        const rim = flank(u,h)
        const alongB = flank(u,h+.025).sub(flank(u,h-.025))
        const normal = alongB.cross(flank(u+.025,h).sub(flank(u-.025,h))).normalize()
        if (edge) v.copy(rim).addScaledVector(normal, j === 0 ? -.008 : .005)
        const crease = detail ? 0 : pleat(u,h)
        const { c } = amber(u,h)
        const match = edge ? (j === 0 ? 1 : .87) : .24
        const id = skin.point(v, colour(s.ink).lerp(c, match), s.bone, s.other, s.mix,
          s.radius, -1, 1 + crease * match)
        skin.smoothAt(id, n.lerp(normal, match).normalize())
        return id
      }
      const id = skin.point(v, colour(s.ink), s.bone, s.other, s.mix, s.radius, light)
      if (s.radius) skin.smoothAt(id, n)
      return id
    })
    if (prev.length) skin.join(prev, ring)
    prev = ring
  }
}

export function coat(study: Study, detail: Detail) {
  return drain(coatSteps(study, detail, new T.MeshStandardMaterial({ vertexColors:true, roughness:.65 }), false))
}

export function* coatSteps(study: Study, detail: Detail, material: T.Material, mobile:boolean) {
  study.at(0, true)
  const frame = study.body.matrixWorld.clone().invert()
  const skin = new Skin(mobile, detail===0 && !mobile)
  shell(skin, detail)
  eyes(skin, detail)
  yield
  for (let i = 0; i < study.limbs.length; i++) {
    leg(skin, study, i, frame, detail)
    if (i % 2) yield
  }
  const mesh = new T.SkinnedMesh(skin.geometry(), material)
  const bones = [study.body, ...study.limbs.flatMap(l => [l.upper, l.lower, l.foot])]
  study.body.add(mesh)
  mesh.updateMatrixWorld(true)
  mesh.bind(new T.Skeleton(bones))
  mesh.frustumCulled = false
  mesh.castShadow = true
  return mesh
}
