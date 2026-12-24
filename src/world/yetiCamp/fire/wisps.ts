import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraWorldMatrix, cos, float, mix, modelWorldMatrixInverse,
  positionGeometry, positionLocal, sin, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { createSoftDepthTexture, softParticleDepthFactor } from '../../../fx/softDepth'
import { applyFireBlend, fireNoise } from '../../../vehicles/effects/sprites'
import { applyCurve } from '../../curve'
import { rng } from '../../terrain/noise'
import type { Ground, Detail } from './hearth'

const flame = 0, smoke = 1, spark = 2
const turn = Math.PI * 2

/** Static strips through the fire in depth, all animated by the same clock. The
 * smoke rises behind the hot gas and the flying coals are the last light added. */
export function plume(seed: number, ground: Ground, detail: Detail, mobile: boolean) {
  const xyz: number[] = [], st: number[] = [], traits: number[] = [], indices: number[] = []
  function batch(kind: number, count: number, rows: number) {
    const random = rng(seed ^ (0x28a + kind))
    for (let i = 0; i < count; i++) {
      const a = i * 2.4 + random() * .6, r = i === 0 ? 0 : .16 + random() * .34
      const x = Math.cos(a) * r, z = Math.sin(a) * r, y = ground(x, z) + .2
      const phase = random(), size = i === 0 ? 1 : .56 + random() * .43 - .35 * r
      const speed = .72 + .56 * random()
      for (let j = 0; j <= rows; j++) {
        const start = xyz.length / 3
        for (const u of [-1, 1]) {
          xyz.push(x, y, z)
          st.push(u, j / rows)
          traits.push(kind, phase, size, speed)
        }
        if (j > 0) indices.push(start - 2, start - 1, start, start, start - 1, start + 1)
      }
    }
  }
  batch(smoke, detail === 2 ? 3 : detail, 1)
  batch(flame, detail === 2 ? (mobile ? 6 : 8) : detail ? 5 : 3, detail === 2 ? 7 : 4)
  batch(spark, detail === 2 ? (mobile ? 11 : 18) : detail ? 7 : 0, 1)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(st, 2))
  g.setAttribute('wisp', new THREE.Float32BufferAttribute(traits, 4))
  g.setIndex(indices)
  // These vertices are roots. Include the highest point of the animated plume.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, ground(0, 0) + 2, 0), 3.6)
  return g
}

export function livePlume() {
  const material = new THREE.MeshBasicNodeMaterial({
    name: 'Hearth wisps', side: THREE.DoubleSide, forceSinglePass: true,
  })
  applyFireBlend(material)
  applyCurve(material)
  const clock = uniform(0), night = uniform(0)
  // Height, downwind reach, spiral strength, blue roots.
  const look = uniform(new THREE.Vector4())
  const wind = look.y, curl = look.z, blue = look.w
  const data = attribute('wisp', 'vec4')
  const kind = data.x, phase = data.y, size = data.z
  const flow = clock.mul(data.w)
  const wave = flow.mul(4).add(phase.mul(turn))
  const age = flow.mul(kind.equal(smoke).select(.26, .47)).add(phase).fract().toVarying()
  const u = uv().x, v = uv().y
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz
  const view = modelWorldMatrixInverse.mul(cameraWorldMatrix)

  material.positionNode = Fn(() => {
    const at = positionGeometry.toVar()
    If(kind.equal(flame), () => {
      const height = size.mul(look.x).mul(sin(wave).mul(.085).add(.925))
      const y = v.mul(height)
      const bend = v.mul(y).mul(wind).mul(.75)
      const twist = v.mul(7.4).sub(wave.mul(.56))
      const swirl = curl.mul(.245).add(.05).mul(v)
      const axis = vec3(bend.add(sin(twist).mul(swirl)), y, cos(twist).mul(swirl))
      // A cross section turns about the up axis. Looking down, give it depth
      // along the sight line as well so the coals still breathe from above.
      const face = eye.xz.sub(at.xz)
      const dir = face.length().lessThan(.001).select(vec2(0, 1), face.div(face.length().max(.001)))
      const width = size.mul(.36).add(.08).mul(float(1).sub(blue.mul(.46)))
      const across = vec2(dir.y, dir.x.negate()).mul(u.mul(width))
      const overhead = smoothstep(.55, .99, eye.y.sub(at.y).div(eye.sub(at).length().max(.001)))
      const depth = dir.mul(float(.5).sub(v).mul(width).mul(overhead).mul(1.65))
      const off = across.add(depth)
      at.addAssign(axis.add(vec3(off.x, 0, off.y)))
    }).Else(() => {
      const isSmoke = kind.equal(smoke)
      const lift = isSmoke.select(look.x.mul(.48).add(age.mul(2.7)), age.mul(size.mul(2.3).add(1.28)))
      const drift = lift.mul(wind.mul(.64).add(.096)).add(sin(wave.mul(.71)).mul(age).mul(.23))
      at.addAssign(vec3(drift, lift, cos(wave.mul(.63)).mul(age).mul(.31)))
      const radius = isSmoke.select(age.mul(.46).add(.33), size.mul(.046).add(.026))
      const offset = view.mul(vec4(u, v.mul(2).sub(1).mul(1.42), 0, 0)).xyz.mul(radius)
      at.addAssign(offset)
    })
    return at
  })()

  const depthTex = createSoftDepthTexture()
  const output = Fn(() => {
    const rgba = vec4(0).toVar()
    const q = vec2(u, v.mul(2).sub(1))
    If(kind.greaterThan(1.5), () => {
      // White head, a cooling filament behind it, then a diffuse halo.
      const tail = float(.18).sub(q.y).clamp()
      const point = vec2(u, q.y.sub(.18).mul(1.42))
      const d2 = point.dot(point)
      const core = float(1).sub(smoothstep(.002, .044, d2))
      const thread = float(1).sub(smoothstep(0, float(.15).sub(tail.mul(.1)), u.abs()))
        .mul(smoothstep(-.95, .19, q.y)).mul(float(1).sub(smoothstep(.16, .24, q.y)))
      const halo = float(1).sub(smoothstep(0, .64, d2))
      const light = vec3(5, 3.9, 2.2).mul(core)
        .add(vec3(2.8, .53, .045).mul(thread)).add(vec3(.46, .089, .012).mul(halo))
      const alive = smoothstep(0, .09, age).mul(float(1).sub(smoothstep(.51, 1, age)))
      const twinkle = sin(wave.mul(3.1)).mul(.22).add(.78)
      rgba.assign(vec4(light.mul(alive).mul(twinkle).mul(float(.83).add(curl).sub(blue.mul(.58))), 0))
    }).ElseIf(kind.greaterThan(.5), () => {
      const edge = float(1).sub(smoothstep(.08, 1, q.dot(q)))
      const noise = fastNoise3(positionLocal.mul(3).sub(vec3(0, age.mul(6), phase.mul(9))))
      const veil = edge.mul(smoothstep(-.38, .49, noise)).mul(sin(age.mul(Math.PI))).mul(.16)
      const grey = mix(vec3(.43, .38, .33), vec3(.053, .051, .066), night)
      rgba.assign(vec4(grey.mul(veil), veil))
    }).Else(() => {
      const x = u.abs()
      const envelope = smoothstep(0, .16, v).mul(float(1).sub(smoothstep(.66, 1, v)))
        .mul(float(1).sub(smoothstep(.58, 1, x)))
      // Advect the large eddies through the whole volume. Finer noise pulls
      // individual wisps apart and leaves only a little light at their hems.
      const eddy = fastNoise3(positionLocal.mul(vec3(4.7, 2.4, 4.7))
        .add(vec3(sin(wave), cos(wave), phase.mul(13))))
      const lace: THREE.Node<'float'> = fireNoise(vec2(u.mul(3.7).add(phase.mul(41)), v.mul(5.4).sub(flow.mul(3.8))))
      const ridge = u.add(eddy.mul(.6).mul(v.add(.17))).abs()
      const heat = float(1).sub(ridge.mul(1.54)).sub(v.mul(.78))
        .add(eddy.mul(.48)).add(lace.sub(.5).mul(.59)).clamp()
      const gas = smoothstep(.035, .66, heat).mul(envelope)
      const root = blue.mul(float(1).sub(smoothstep(.16, .67, v)))
      const honey = mix(vec3(1.38, .125, .009), vec3(3.1, 1.87, .29), heat)
      const pale = mix(vec3(1.24, .34, .075), vec3(2.63, 2.36, 1.55), heat)
      const hue = mix(mix(honey, pale, curl), vec3(.29, .92, 2.48), root)
      const radiance = hue.mul(gas).mul(heat.mul(.86).add(.32))
      rgba.assign(vec4(radiance, gas.mul(.43)))
    })
    // Feather against the black wood and a passing camera. Reuse the scene's
    // existing depth copy where available, with geometric fades on phones.
    If(rgba.x.greaterThan(.0001), () => {
      rgba.mulAssign(softParticleDepthFactor(float(.14), {
        depthTex, nearStart: .18, nearEnd: .72, minRange: .07, scaleByFlameSoftness: true,
      }))
    })
    return rgba
  })().toVar()
  material.colorNode = output.xyz
  material.opacityNode = output.w
  return { material, clock, look, night }
}
