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

  point(p: V, c: T.Color, bone = 0, other = bone, weight = 0, radius = 0, transmission = 0, grain = 1) {
    const id = this.positions.length / 3
    this.positions.push(p.x, p.y, p.z)
    this.colours.push(this.mobile && radius ? thinRed(c.r,radius) : c.r, c.g, c.b)
    // Match the shared warm-up mesh. UV holds translucency and the grain
    // mask, keeping the high-frequency surface off eyes and glints.
    this.light.push(transmission, grain)
    this.bones.push(bone, other, 0, 0)
    this.weights.push(1 - weight, weight, 0, 0)
    return id
  }

  smoothAt(id: number, normal: V) {
    this.normals.set(id, normal)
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

// Each pleat follows a curved meridian. Run the mesh down the fold so the
// ridge and the light underneath it stay registered on both close shapes.
const sweep = (y: number) => .28 * y + .07 * y * y
function pleat(a: number, b: number) {
  const y = sin(b), side = cos(b)
  const flank = side * (1 - smooth(cos(a) * side, .78, .945)) * (1 - smooth(y, .07, .56))
  const phase = 16 * (a - sweep(y))
  return flank * (.86 * cos(phase) + .14 * sin(2 * phase))
}

function shellPoint(a: number, b: number, extra = 0, relief = 1) {
  const y = sin(b), side = cos(b)
  const r = side * (1 + .023 * relief * pleat(a, b) + extra)
  // Broad hindquarters, a shallow chin and a gently flattened underside.
  return new T.Vector3(.339 * r * cos(a), .203 * y * (1 + .12 * Math.min(0, y) + extra),
    .265 * r * sin(a) * (1 - .125 * side * cos(a)))
}

function amber(a: number, b: number, rib: number) {
  const y = sin(b), x = cos(a) * cos(b)
  const edge = y - .076 * x + (.044 * cos(5 * a) + .024 * sin(9 * a)) * cos(b)
  const c = colour(0xffd49c).lerp(colour(0xfe7110), smooth(y, -.98, -.25))
    .lerp(colour(0xff861c), smooth(y, -.26, .35))
    .multiplyScalar(1.22 + .22 * rib + .14 * smooth(-y, .24, .94))
  c.lerp(colour(0xaea033), smooth(edge, .32, .53))
    .lerp(colour(0x536232), smooth(edge, .46, .64))
    .lerp(colour(0x81883b), smooth(edge, .73, 1))
  const honey = (.65 - .35 * rib) * smooth(y, -.91, -.29) * (1 - smooth(edge, .2, .55))
  return { c, honey }
}

function shell(skin: Skin, detail: Detail) {
  const relief = detail === 0 ? 1 : 0
  skin.oval(skin.full ? 128 : [64,32,16][detail], skin.full ? 30 : [19,11,8][detail], (angle, b) => {
    const a = angle + sweep(sin(b))
    const { c, honey } = amber(a, b, relief * pleat(a, b))
    return skin.point(shellPoint(a, b, 0, relief), c, 0, 0, 0, 0, honey)
  })
  // Little pale shoots follow the curve of the green saddle. At distance
  // the same seed heads remain, but their stems vanish into the colour.
  const ink = colour(0xffea9e)
  const lift = skin.full ? .004 : [.009, .019, .055][detail]
  const rays = skin.full ? 8 : [5,4,3][detail]
  function seed(a: number, b: number, width: number, height: number, slant: number) {
    const centre = [skin.point(shellPoint(a, b, lift + .002), ink)]
    const rim = Array.from({length:rays}, (_, j) => {
      const t = j * 2 * PI / rays
      return skin.point(shellPoint(a + slant * cos(t) + width * sin(t), b + height * cos(t), lift), ink)
    })
    skin.join(centre, rim)
  }
  for (let j = 0; j < 14; j++) {
    const a = j * PI / 7 + .12, b = .525 + .087 * cos(a) + .060 * sin(j * 2.7)
    const d = j % 2 ? 1 : -1
    if (detail < 2) {
      seed(a, b + .092, .009, .136, d * .052)
      seed(a - d * .045, b + .112, .01, .055, -d * .056)
      seed(a - d * .113, b + .18, .018, .043, -d * .02)
    }
    seed(a + d * .066, b + .245, .022, .038, d * .01)
    seed(a + .20, b + .07, .023, .023, 0)
    if (detail === 0) seed(a + .23, b + .44 + .1 * sin(j), .035, .023, 0)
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
    const point = (x: number, y: number, depth: number, c: T.Color, cut = 0) =>
      skin.point(at.clone().addScaledVector(normal, depth).addScaledVector(right, x)
        .addScaledVector(up, y), c, 0, 0, 0, 0, cut, 0)
    let last = [point(0, 0, .0108, colour(0x1c110d))]
    function ring(r: number, depth: number, ink: number, iris = false, light = 0) {
      const row = Array.from({length:sides}, (_,j) => {
        const t = 2 * PI * j / sides, c = colour(ink)
        if (iris) c.lerp(colour(0x75451a), smooth(-cos(t), .16, 1))
          .lerp(colour(0x456276), smooth(cos(t), .27, 1))
        return point(r * sin(t), r * cos(t), depth, c, light)
      })
      skin.join(last, row)
      last = row
    }
    if (detail === 0) ring(.0105, .009, 0x1c110d, true)
    ring(.0156, .0052, 0x301a0b, true)
    if (detail < 2) ring(.0164, .002, 0x592304)
    ring(.0183, .0039, 0xe47415, false, .28)
    if (detail === 0) ring(.021, .004, 0xffae45, false, .48)
    ring(.032, -.006, 0xff8020, false, .6)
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
  const amber = 0xd56916, sun = 0xee902b, milk = 0xffdf94, green = 0x46552b
  const size = study.probes.includes(i) ? .90 : 1
  const socket = skin.full ? 18 : [12,7,4][detail]
  const shaft = skin.full ? 10 : [6,5,4][detail]
  const joint = skin.full ? 12 : [8,6,4][detail]
  function add(at: V, r: number, ink: number, bone: number, other = bone, mix = 0, sides = shaft) {
    stations.push({ at, radius:r * size, ink, bone, other, mix, sides })
  }

  // The cuff begins below the pleats and narrows away from the shell.
  // Leave the broadest two rings on the body as the femur turns inside.
  const a = Math.atan2(hip.z / .265, hip.x / .339)
  const root = shellPoint(a, -.048, 0, detail ? 0 : 1)
  const outward = new T.Vector3(cos(a) / .339, 0, sin(a) / .265).normalize()
  const cuff = (d: number) => root.clone().addScaledVector(outward, d)
  add(cuff(-.014), .062, 0xfa791b, 0, 0, 0, socket)
  if (detail < 2) add(cuff(.001), .049, 0xff8825, 0, 0, 0, socket)
  if (!detail) add(cuff(.012), .036, 0xfda13f, 0, base, .12, socket)
  add(cuff(.026), .026, 0xe7781a, 0, base, .42, socket)
  const cuffEnd = stations.length
  const thigh = bow(root, knee, .034), shin = bow(knee, toe, .044)
  if (!detail) add(thigh(.132), .022, amber, base)
  add(thigh(.38), .019, sun, base)
  if (detail < 2) add(thigh(.69), .017, amber, base)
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
  if (detail < 2) lower(.114, .016, amber)
  if (!detail) lower(.206, .015, sun)
  lower(.271, .0145, amber)
  if (detail < 2) lower(.285, .0165, milk)
  lower(.336, .016, milk)
  if (detail < 2) lower(.348, .014, sun)
  if (!detail) lower(.429, .0135, amber)
  lower(.516, .013, sun)
  if (detail < 2) lower(.529, .015, milk)
  lower(.589, .014, milk)
  if (detail < 2) lower(.602, .012, amber)
  if (!detail) lower(.69, .011, 0xb9691b)
  lower(.78, .009, green)
  if (!detail) lower(.902, .0075, green)
  if (detail < 2) lower(.967, .006, 0x35462a)
  add(shin(.991), .005, 0x293b25, base + 1, base + 2, .5)
  add(toe, 0, 0x293b25, base + 2)

  let prev: number[] = []
  const across = new T.Vector3().crossVectors(knee.clone().sub(hip), toe.clone().sub(knee)).normalize()
  for (const [j, s] of stations.entries()) {
    const next = stations[Math.min(j + 1, stations.length - 1)].at
    const axis = next.clone().sub(stations[Math.max(j - 1, 0)].at).normalize()
    across.addScaledVector(axis, -axis.dot(across)).normalize()
    const along = new T.Vector3().crossVectors(across, axis)
    const ring = Array.from({length:s.radius ? s.sides : 1}, (_, k) => {
      const t = 2 * PI * k / s.sides
      const n = across.clone().multiplyScalar(cos(t)).addScaledVector(along, sin(t))
      const v = s.at.clone().addScaledVector(n, s.radius)
      const blend = 1 - smooth(j, 0, cuffEnd - 1)
      const id = skin.point(v, colour(s.ink), s.bone, s.other, s.mix, s.radius, .55 * blend)
      // A round cross section even where different ring sizes meet. At
      // the flare its tangent eases out of the flank, not a flat end cap.
      if (s.radius) skin.smoothAt(id, n.lerp(outward, blend).normalize())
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
