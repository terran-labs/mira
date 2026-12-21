import * as T from 'three/webgpu'
import { mix, smoothstep, positionWorld, screenUV, sin, texture, uniform, vec2, vec3 } from 'three/tsl'
import { rng } from '../world/terrain/noise'

const { sin: S, cos: C, PI } = Math
const tau = PI * 2
const V = T.Vector3
const color = (hex: number) => new T.Color(hex)

export function shelf(scene: T.Scene, bank: T.Group, dusk: boolean, seed: number) {
  const random = rng(seed)
  const sky = new T.MeshBasicNodeMaterial({ side: T.BackSide, fog: false })
  const x = positionWorld.x,
    y = positionWorld.y.abs()
  const band = (phase: number) => {
    const u = x.mul(0.075).add(phase)
    const line = sin(u)
      .mul(7)
      .add(sin(u.mul(2.7)).mul(2))
      .add(19 + phase * 6)
    const dy = y.sub(line)
    const rays = sin(x.mul(6).add(sin(x.mul(1.7)).mul(3)))
      .mul(0.12)
      .add(sin(x.mul(2.7)).mul(0.11))
      .add(0.7)
    return smoothstep(-2, 1, dy)
      .mul(smoothstep(0, 22, dy).oneMinus().pow(2))
      .mul(rays)
  }
  sky.colorNode = dusk
    ? mix(vec3(0.24, 0.09, 0.28), vec3(0.003, 0.007, 0.055), smoothstep(0, 34, y))
        .add(vec3(0.014, 1.3, 0.86).mul(band(0)))
        .add(vec3(0.31, 0.13, 0.88).mul(band(1.8)))
    : mix(vec3(1.83, 1.69, 1.51), vec3(0.032, 0.26, 0.65), smoothstep(2, 51, y))
  bank.add(new T.Mesh(new T.SphereGeometry(123, 64, 32), sky))
  const pos: number[] = [],
    colors: number[] = [],
    ids: number[] = []
  function grid(nx: number, ny: number, point: (u: number, v: number) => [T.Vector3, T.Color]) {
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const k = pos.length / 3
        const [p, c] = point(i / nx, j / ny)
        pos.push(...p.toArray())
        colors.push(...c.toArray())
        if (i && j) ids.push(k - nx - 2, k - nx - 1, k, k - nx - 2, k, k - 1)
      }
  }
  if (dusk) {
    const stars = rng(seed + 1)
    const skyDust = new T.InstancedMesh(
      new T.IcosahedronGeometry(1),
      new T.MeshBasicMaterial({ color: color(0xb3dfff).multiplyScalar(2), fog: false }),
      670,
    )
    for (let i = 0; i < skyDust.count; i++) {
      const r = 0.024 + 0.084 * stars() ** 5
      skyDust.setMatrixAt(
        i,
        new T.Matrix4().makeScale(r, r, r).setPosition(115 * (stars() - 0.5), 12 + stars() * 38, -74),
      )
    }
    bank.add(skyDust)
  }
  // Eroded, fluted cirques recede in three layers across the pass.
  for (let layer = 0; layer < 3; layer++) {
    grid(480, 46, (u, v) => {
      const x = 112 * (u - 0.5)
      const ridge = Math.abs(S(0.17 * x + layer * 4) + 0.31 * S(0.53 * x + layer) + 0.15 * C(1.7 * x))
      const h = (4 + layer * 3 + ridge * 9) * Math.min(1, 0.34 + Math.abs(x) / 23)
      const fold = C(x * 1.2 + v * 2) + 0.42 * S(x * 4.3 + v * 5) + 0.27 * random()
      const z = -26 - layer * 17 - 13 * v + fold * 2.3 + 5 * C(x * 0.34) + Math.abs(x) * 0.47
      const snow = Math.min(1, Math.max(0, (v + 0.15 * fold - 0.54) * 5))
      return [
        new V(x + v * 2, h * v - 0.64 + 0.51 * random(), z),
        color(0x24678b)
          .lerp(color(0xb0eeff), 0.4 * v + 0.12 * fold)
          .lerp(color(0xe4faff), snow),
      ]
    })
  }
  function drift(x: number, z: number, r: number, h: number) {
    grid(48, 12, (u, v) => {
      const a = u * tau,
        d = r * (1 - v) * (0.93 + 0.08 * C(5 * a + x) + 0.07 * S(7 * a + z))
      const y = h * (1 - (1 - v) ** 2) - 0.044 + 0.03 * S(6 * d + a * 4) * (1 - v)
      return [
        new V(x + d * C(a), y, z + d * S(a) * 0.67),
        color(0x5696bf).lerp(color(0xf4fbff), Math.min(1, v * 4)),
      ]
    })
  }
  for (let i = 0; i < 120; i++) {
    const x = (random() - 0.5) * 60,
      z = 9 - random() * 36
    if (Math.abs(x) < 11 && z > -10) continue
    drift(x, z, 1 + random() * 5, 0.24 + random() ** 2 * 1.16)
  }
  function finish() {
    const geo = new T.BufferGeometry()
    geo.setIndex(ids)
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    geo.computeVertexNormals()
    const ice = new T.Mesh(geo, new T.MeshStandardMaterial({ side: T.DoubleSide, vertexColors: true }))
    ice.receiveShadow = true
    bank.add(ice)
  }
  const mirror = new T.RenderTarget(innerWidth / 2, innerHeight / 2, { type: T.HalfFloatType })
  const seconds = uniform(0)
  const surface = new T.MeshBasicNodeMaterial()
  const p = positionWorld
  const ripple = sin(p.x.mul(6).add(p.z.mul(38)).add(seconds)).add(
    sin(
      p.z
        .mul(97)
        .add(sin(p.x.mul(11)))
        .sub(seconds.mul(1.52)),
    ),
  )
  const reflected = texture(mirror.texture, screenUV.add(vec2(ripple.mul(0.0006), ripple.mul(0.0007))))
  const fracture = (angle: number, offset: number) => {
    const axis = p.z.add(p.x.mul(angle)).add(offset)
    const stress = axis
      .add(sin(p.x.mul(2.4).add(axis)).mul(0.19))
      .add(
        sin(p.x.mul(9).add(axis.mul(3)))
          .abs()
          .mul(0.067),
      )
      .add(ripple.mul(0.012))
    return smoothstep(0, 0.023, sin(stress.mul(0.62)).abs())
      .oneMinus()
      .mul(sin(p.x.mul(1.7).add(p.z)).mul(0.5).add(0.5))
  }
  const cracks = fracture(0.37, 1).max(fracture(-1.55, 4)).mul(0.49)
  surface.colorNode = reflected.rgb
    .mul(dusk ? vec3(0.37, 0.59, 0.67) : vec3(0.18, 0.39, 0.5))
    .add(
      vec3(0.38, 0.73, 1)
        .mul(cracks)
        .mul(dusk ? 0.23 : 0.9),
    )
    .add(dusk ? vec3(0.003, 0.011, 0.025) : vec3(0.046, 0.18, 0.29))
  const lake = new T.Mesh(new T.PlaneGeometry(180, 180), surface)
  lake.rotation.x = -PI / 2
  scene.add(lake)
  function reflect(renderer: T.WebGPURenderer, camera: T.Camera, time: number) {
    seconds.value = time
    bank.scale.y = -1
    lake.visible = false
    renderer.setRenderTarget(mirror)
    renderer.render(scene, camera)
    renderer.setRenderTarget(null)
    bank.scale.y = 1
    lake.visible = true
  }
  return { drift, finish, reflect }
}
