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
  private indices: number[] = []
  private bones: number[] = []
  private weights: number[] = []

  point(p: V, c: T.Color, bone = 0, other = bone, weight = 0, radius = 0) {
    const id = this.positions.length / 3
    this.positions.push(p.x, p.y, p.z)
    this.colours.push(this.mobile && radius ? thinRed(c.r,radius) : c.r, c.g, c.b)
    this.bones.push(bone, other, 0, 0)
    this.weights.push(1 - weight, weight, 0, 0)
    return id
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
      const n = i === count ? 1 : sides===64 && Math.min(i,count-i)<=2 ? 32 : sides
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
    g.setAttribute('color', new T.Float32BufferAttribute(this.colours, 3))
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(this.bones, 4))
    g.setAttribute('skinWeight', new T.Float32BufferAttribute(this.weights, 4))
    return g
  }
}

// The ribs fade into a single soft face at the front and disappear under the saddle.
function shellPoint(a: number, b: number, extra = 0) {
  const y = sin(b), side = cos(b), x = side * cos(a)
  const ribs = cos(16 * a - 3.5 * y) * side * (1 - smooth(x, .76, .96)) * (1 - smooth(y, .02, .58))
  const r = side * (1 + .02 * ribs + .055 * y + extra)
  return new T.Vector3(.318 * r * cos(a), .219 * y * (1 + extra), .247 * r * sin(a))
}

function shell(skin: Skin, detail: Detail) {
  // Four samples across each rib in the close shape, through 25 m.
  skin.oval(skin.full ? 96 : [64,32,16][detail], skin.full ? 28 : [18,11,8][detail], (a, b) => {
    const y = sin(b), x = cos(a) * cos(b)
    const edge = y - x * .15 + .028 * cos(8 * a) * cos(b)
    const ribs = cos(16 * a - 3.5 * y) * cos(b) * (1 - smooth(x, .76, .96))
    const c = colour(0xffe4ae).lerp(colour(0xf3a440), smooth(y, -.93, -.15))
      .lerp(colour(0xffbc4c), smooth(y, -.3, .34))
      .multiplyScalar(1.09 + .15 * ribs + .28 * smooth(-y, .02, .88))
    c.lerp(colour(0x9c983b), smooth(edge, .14, .44))
      .lerp(colour(0x506533), smooth(edge, .36, .68))
      .lerp(colour(0x83923e), smooth(edge, .66, 1))
    return skin.point(shellPoint(a, b), c)
  })
  // Little pale shoots follow the curve of the green saddle. At distance
  // the same seed heads remain, but their stems vanish into the colour.
  const ink = colour(0xffeb9d)
  const lift = skin.full ? .009 : [.021, .032, .055][detail]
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
    const a = j * PI / 7 + .12, b = .43 + .15 * cos(a) + .077 * sin(j * 2.7)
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

function eyes(skin: Skin, detail: Detail) {
  for (const side of [-1, 1]) {
    const at = shellPoint(side * .245, .125)
    const normal = new T.Vector3(1, .13, side * .31).normalize()
    const right = new T.Vector3().crossVectors(normal, new T.Vector3(0, 1, 0)).normalize()
    const up = new T.Vector3().crossVectors(right, normal)
    function bead(centre: V, radius: number, depth: number, kind: 'eye' | 'light') {
      const sides = kind === 'light' ? (skin.full ? 8 : [5,4,4][detail]) : (skin.full ? 20 : [16,8,6][detail])
      skin.oval(sides, Math.ceil(sides / 2), (a,b) => {
        const v = centre.clone().addScaledVector(normal, cos(b) * cos(a) * depth)
          .addScaledVector(right, cos(b) * sin(a) * radius).addScaledVector(up, sin(b) * radius)
        const c = kind === 'light' ? colour(0xfffcdf).multiplyScalar(1.5)
          : colour(0x20170f).lerp(colour(0x664119), smooth(-sin(b), .1, .94))
            .lerp(colour(0x3f626e), smooth(sin(b), .22, .93))
        return skin.point(v, c)
      })
    }
    const eye = at.clone().addScaledVector(normal, .002)
    bead(eye, .027, .022, 'eye')
    bead(eye.clone().addScaledVector(normal, .017).addScaledVector(up, .012).addScaledVector(right, .009),
      .0052, .003, 'light')
  }
}

interface Station {
  at: V
  radius: number
  ink: number
  bone: number
  other: number
  mix: number
}

/** A continuous tapered leg. The cream rings at the knee follow a
 * rounded corner, sharing the turn between upper and lower bones. */
function leg(skin: Skin, study: Study, i: number, frame: T.Matrix4, detail: Detail) {
  const bones = study.limbs[i], base = 1 + 3 * i
  const local = (bone: T.Bone) => new T.Vector3().setFromMatrixPosition(bone.matrixWorld).applyMatrix4(frame)
  const hip = local(bones.upper), knee = local(bones.lower), toe = local(bones.foot)
  const outward = hip.clone().normalize()
  const socket = hip.clone().multiplyScalar(.77)
  const stations: Station[] = []
  const amber = 0xc77829, sun = 0xdf933b, milk = 0xffe3a0, green = 0x344d36
  const size = study.probes.includes(i) ? .90 : 1
  function add(at: V, r: number, ink: number, bone: number, other = bone, mix = 0) {
    stations.push({ at, radius:r * size, ink, bone, other, mix })
  }
  const thigh = (u: number) => hip.clone().lerp(knee, u)
  const shin = (u: number) => knee.clone().lerp(toe, u)
  add(socket, .039, sun, 0)
  add(hip.clone().addScaledVector(outward, -.009), .034, sun, 0, base, .12)
  if (detail === 0) add(thigh(.022), .031, 0xf1b560, 0, base, .65)
  add(thigh(.057), .024, amber, base)
  if (detail === 0) add(thigh(.39).add(new T.Vector3(0, .013, 0)), .021, sun, base)
  add(thigh(.86), .018, amber, base)
  add(thigh(.88), .02, milk, base)
  const start = thigh(.94), end = shin(.043)
  for (let j = 0; j <= 4; j += detail ? 2 : 1) {
    const f = j / 4
    const at = start.clone().lerp(knee, f).lerp(knee.clone().lerp(end, f), f)
    add(at, .0215, j === 4 ? sun : milk, base, base + 1, f)
  }
  if (detail < 2) add(shin(.074), .018, amber, base + 1)
  add(shin(.39), .0155, sun, base + 1)
  add(shin(.405), .0185, milk, base + 1)
  add(shin(.467), .018, milk, base + 1)
  add(shin(.48), .015, amber, base + 1)
  if (detail < 2) add(shin(.70), .013, 0xba7423, base + 1)
  add(shin(.82), .012, green, base + 1)
  if (detail < 2) add(shin(.962), .01, green, base + 1)
  add(shin(.991), .008, 0x233629, base + 1, base + 2, .5)
  // The last point, not a cap below the ankle, lands on the sampled plane.
  add(toe, 0, 0x233629, base + 2)

  const shaft = skin.full ? 9 : [6,4,4][detail]
  let prev: number[] = []
  const across = new T.Vector3().crossVectors(knee.clone().sub(hip), toe.clone().sub(knee)).normalize()
  for (const [j, s] of stations.entries()) {
    const next = stations[Math.min(j + 1, stations.length - 1)].at
    const axis = next.clone().sub(stations[Math.max(j - 1, 0)].at).normalize()
    across.addScaledVector(axis, -axis.dot(across)).normalize()
    const along = new T.Vector3().crossVectors(across, axis)
    const sides = j<3 && !detail && !skin.full ? 10 : shaft
    const ring = Array.from({length:s.radius ? sides : 1}, (_, k) => {
      const t = 2 * PI * k / sides
      const v = s.at.clone().addScaledVector(across, cos(t) * s.radius).addScaledVector(along, sin(t) * s.radius)
      return skin.point(v, colour(s.ink), s.bone, s.other, s.mix, s.radius)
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
