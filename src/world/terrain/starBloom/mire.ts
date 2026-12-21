import * as T from 'three/webgpu'
import { positionWorld, screenUV, sin, texture, uniform, vec2, vec3 } from 'three/tsl'
import { rng } from '../noise'

const { sin: S, cos: C, PI } = Math
const tau = PI * 2
const V = T.Vector3
const color = (hex: number) => new T.Color(hex)

/** Scenery for the study only. The water samples a half-resolution mirrored scene. */
export function mire(scene: T.Scene, bank: T.Group, dusk: boolean, seed: number) {
  const random = rng(seed)
  const positions: number[] = [], colors: number[] = []
  function triangle(a: T.Vector3, b: T.Vector3, c: T.Vector3, tint: T.Color, tip = tint) {
    positions.push(...a.toArray(), ...b.toArray(), ...c.toArray())
    colors.push(...tint.toArray(), ...tint.toArray(), ...tip.toArray())
  }
  const polar = (o: T.Vector3, a: number, r: number, y: number) =>
    new V(o.x + C(a) * r, o.y + y, o.z + S(a) * r)
  function tuft(o: T.Vector3, size: number, count: number, hue: number) {
    for (let i = 0; i < count; i++) {
      const a = tau * random(), r = size * (.23 + .84 * random()), h = size * (.24 + random())
      const tint = color(hue).multiplyScalar(.4 + random())
      const l = polar(o, a - .19, r * .35, h * .67), b = polar(o, a + .19, r * .35, h * .67)
      triangle(o, l, b, tint.clone().multiplyScalar(.25), tint)
      triangle(l, b, polar(o, a, r, h), tint, tint.clone().lerp(color(0xc6ea72), .18))
    }
  }
  function mound(o: T.Vector3, radius: number, height: number, cliff = false) {
    const hue = color(cliff ? 0x244453 : 0x28484a)
    const n = cliff ? 18 : 42, phase = random() * tau
    const profile = (a: number) => radius * (1 + .13 * S(a * 3 + phase) + .08 * S(a * 7))
    const point = (a: number, v: number) => {
      const p = polar(o, a, profile(a) * (cliff ? (1 - .95 * v ** 1.8) : 1 - v ** 2),
        height * v - .09 + .047 * S(a * 11 + phase))
      if (cliff) p.x += .16 * height * v * S(phase)
      return p
    }
    for (let i = 0; i < n; i++) {
      const a = i * tau / n, b = (i + 1) * tau / n
      for (let j = 0; j < 5; j++) {
        const v = j / 5, w = v + .2
        const l = point(a, v), r = point(b, v), top = point(a, w), end = point(b, w)
        const tint = hue.clone().multiplyScalar(.5 + v * .7 + random() * .22)
        triangle(l, top, r, tint)
        triangle(r, top, end, tint)
        if (cliff && j === 4) {
          triangle(top, end, polar(o, a, 0, height), tint)
          tuft(end, radius * (.05 + .13 * random()), 10, 0x154447)
        }
      }
    }
    if (cliff) return
    for (let i = 0; i < 1050; i++) {
      const a = random() * tau, t = .12 + random() * .82
      const p = point(a, t)
      tuft(p, (.048 + random() ** 5 * .34) * radius, 4, random() < .45 ? 0x72a950 : 0x16836b)
    }
  }
  for (let i = 0; i < 85; i++) {
    const x = (random() - .5) * 96, z = -13 - random() * 63
    const height = 2 + random() ** 2 * 18 * Math.min(1, Math.abs(x) / 18)
    mound(new V(x, 0, z), 1.7 + random() * 4, height, true)
  }
  // Bowed fronds with paired tapering leaflets break up the far shoreline.
  function fern(o: T.Vector3, size: number) {
    const green = color(0x165453)
    for (let k = 0; k < 11; k++) {
      const a = 2.4 * k, length = size * (.5 + .53 * random())
      const crown = polar(o, a, 0, size * .72)
      triangle(polar(o, a, size * .12, -.2), polar(o, a + 1, size * .12, -.2), crown, green)
      const spine = (t: number) => polar(crown, a, length * t, length * (1.65 * t - 1.31 * t * t))
      for (let j = 0; j < 17; j++) {
        const t = j / 17, p = spine(t), q = spine(t + 1 / 17)
        const w = length * (.17 * S(PI * t) + .02)
        for (const side of [-1, 1]) {
          const across = a + side * 1.24
          triangle(p, q, polar(p, across, .019 * size, 0), green)
          const elbow = polar(q, across, w * .6, w * .08)
          triangle(p, q, elbow, green)
          triangle(elbow, q, polar(q, across, w, -w * .44), green)
        }
      }
    }
  }
  for (let i = 0; i < 30; i++) {
    const p = new V((random() - .5) * 39, 0, -7 - random() * 10)
    fern(p, (.9 + random() * 4.8) * Math.min(1, .24 + Math.abs(p.x) / 12))
  }

  // Cleft, dished pads with fluted rims, pale radial veins and small cup flowers.
  function pad(o: T.Vector3, radius: number, flowering: boolean) {
    const start = random() * tau, green = color(0x218066).multiplyScalar(.51 + random() * .5)
    const edge = (t: number) => polar(o, start + t, radius * (1 + .04 * S(t * 9)), radius * (.09 + .043 * S(7 * t)))
    for (let i = 0; i < 44; i++) {
      const a = i * .13
      triangle(o, edge(a + .13), edge(a), green, green.clone().multiplyScalar(i % 4 ? .91 : 1.6))
    }
    if (!flowering) return
    for (let i = 0; i < 28; i++) {
      const a = i * 2.4, t = i / 28, w = (.49 - .4 * t) * radius
      const base = polar(o, a, 0, .075), tip = polar(base, a, w, (.33 + t * .25) * radius)
      const tint = color(0xaf306e).lerp(color(0xffba54), t)
      for (const side of [-1, 1]) {
        const p = polar(base, a + side * .53, w * .63, .14 * radius)
        triangle(base, p, tip, tint, color(0xffdfdc))
      }
    }
  }
  for (let i = 0; i < 110; i++) {
    const x = (random() - .5) * 20, z = 5 - random() * 14
    if (Math.abs(x) < 1.7 && z > -2) continue
    pad(new V(x, .013 + .019 * random(), z), .15 + .39 * random(), i % 6 === 0)
  }
  function finish() {
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    geo.computeVertexNormals()
    const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }))
    mesh.receiveShadow = true
    bank.add(mesh)
  }

  const mirror = new T.RenderTarget(innerWidth / 2, innerHeight / 2, { type: T.HalfFloatType })
  const seconds = uniform(0)
  const surface = new T.MeshBasicNodeMaterial()
  const p = positionWorld
  const ripple = sin(p.x.mul(6).add(p.z.mul(38)).add(seconds)).add(
    sin(p.z.mul(97).add(sin(p.x.mul(11))).sub(seconds.mul(1.52))))
  const reflected = texture(mirror.texture, screenUV.add(vec2(ripple.mul(.002), ripple.mul(.007))))
  surface.colorNode = reflected.rgb.mul(dusk ? vec3(.42, .65, .71) : vec3(.15, .32, .36))
    .add(dusk ? vec3(.003, .011, .025) : vec3(.004, .045, .055))
  const water = new T.Mesh(new T.PlaneGeometry(180, 180), surface)
  water.rotation.x = -PI / 2
  scene.add(water)
  function reflect(renderer: T.WebGPURenderer, camera: T.Camera, time: number) {
    seconds.value = time
    bank.scale.y = -1
    water.visible = false
    renderer.setRenderTarget(mirror)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    bank.scale.y = 1
    water.visible = true
  }
  return { mound, finish, reflect }
}
