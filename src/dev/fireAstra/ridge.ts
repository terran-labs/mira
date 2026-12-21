import * as T from 'three/webgpu'
import { cameraPosition, mix, positionWorld, smoothstep, uniform, vec3, mx_noise_float } from 'three/tsl'
import { random } from './surface'

const { abs, sin, cos, exp, pow } = Math
function noise(x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y)
  const hash = (a: number, b: number) => {
    const n = sin(a * 127.1 + b * 311.7) * 43758.5453
    return n - Math.floor(n)
  }
  const curve = (t: number) => t * t * (3 - 2 * t)
  const s = curve(x - i),
    t = curve(y - j)
  return (
    (hash(i, j) * (1 - s) + hash(i + 1, j) * s) * (1 - t) + (hash(i, j + 1) * (1 - s) + hash(i + 1, j + 1) * s) * t
  )
}
function stone(x: number, y: number) {
  let sum = 0
  for (let i = 1; i <= 32; i *= 2) sum += abs(noise(x * i, y * i) - 0.5) / pow(i, 0.8)
  return sum
}
export const pathX = (z: number) => 1.5 * sin(0.22 * z)
export const land = (x: number, z: number) =>
  0.28 * sin(x * 0.43 + z * 0.23) +
  0.23 * cos(z * 0.72) +
  (0.3 + Math.min(1, abs(x - pathX(z)) * 0.16)) * (stone(x * 0.27, z * 0.27) - 0.43)

function groundMap() {
  const c = document.createElement('canvas')
  c.width = c.height = 512
  const ctx = c.getContext('2d')!,
    data = ctx.createImageData(512, 512),
    rand = random(9090)
  for (let i = 0; i < data.data.length; i += 4) {
    const x = (i / 4) % 512,
      y = Math.floor(i / 2048)
    const value = stone(x * 0.034, y * 0.034) * 0.74 + stone(x * 0.17, y * 0.17) * 0.36 + rand() * 0.23
    data.data.set([value * 220, value * 204, value * 194, 255], i)
  }
  ctx.putImageData(data, 0, 0)
  const map = new T.CanvasTexture(c)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.repeat.set(26, 26)
  map.colorSpace = T.SRGBColorSpace
  return map
}

export function ridge(scene: T.Scene, dusk: boolean, sun: T.Vector3) {
  const rand = random(819)
  const sky = new T.MeshBasicNodeMaterial({ side: T.BackSide, depthWrite: false, fog: false })
  const dir = positionWorld.sub(cameraPosition).normalize()
  const dot = dir.dot(uniform(sun)).max(0)
  const horizon = dusk ? vec3(1.52, 0.34, 0.082) : vec3(1.56, 1.16, 0.76)
  const top = dusk ? vec3(0.03, 0.023, 0.124) : vec3(0.06, 0.29, 0.64)
  const cloud = mx_noise_float(dir.mul(vec3(5, 23, 5))).add(mx_noise_float(dir.mul(34)).mul(0.3))
  const skyColor = mix(horizon, top, smoothstep(-0.02, 0.59, dir.y.add(cloud.mul(0.11))))
  const glow = dot
    .pow(12)
    .mul(0.44)
    .add(dot.pow(186).mul(0.95))
    .add(smoothstep(0.99942, 0.99955, dot).mul(6))
  sky.colorNode = skyColor.add(vec3(1, 0.61, 0.29).mul(glow))
  scene.add(new T.Mesh(new T.SphereGeometry(220, 48, 24), sky))
  scene.fog = new T.Fog(dusk ? 0xa35460 : 0xffcfaa, dusk ? 8 : 12, dusk ? 43 : 54)
  const sunLight = new T.DirectionalLight(dusk ? 0xff812c : 0xffe4af, dusk ? 2.4 : 3.3)
  sunLight.position.copy(sun).multiplyScalar(45)
  sunLight.castShadow = true
  Object.assign(sunLight.shadow.camera, { left: -19, right: 19, bottom: -19, top: 19, near: 1, far: 90 })
  sunLight.shadow.mapSize.set(2048, 2048)
  sunLight.shadow.normalBias = 0.025
  sunLight.shadow.bias = -0.00025
  scene.add(sunLight, new T.HemisphereLight(dusk ? 0x938adf : 0xd0e7ff, 0xe07847, dusk ? 0.57 : 1.04))
  const mat = new T.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.94 })
  mat.map = groundMap()
  mat.bumpMap = mat.map
  mat.bumpScale = 0.32
  const geo = new T.PlaneGeometry(100, 100, 480, 480).rotateX(-Math.PI / 2)
  const pos = geo.attributes.position,
    colors = []
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      z = pos.getZ(i)
    const grit = stone(x * 0.32, z * 0.32)
    pos.setY(i, land(x, z))
    const path = exp(-pow((x - pathX(z)) * 0.44, 4))
    const c = new T.Color(0x352d39).lerp(new T.Color(0xbc5431), Math.min(1, grit * 0.97 + path * 0.37))
    colors.push(c.r, c.g, c.b)
  }
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  const ground = new T.Mesh(geo, mat)
  ground.receiveShadow = true
  scene.add(ground)
  // Broken caldera walls behind the stand.
  for (let layer = 0; layer < 2; layer++) {
    const mountain = new T.PlaneGeometry(160, 50, 260, 64).rotateX(-Math.PI / 2)
    const v = mountain.attributes.position
    for (let i = 0; i < v.count; i++) {
      const x = v.getX(i),
        z = v.getZ(i)
      const d = Math.hypot(x - (layer ? 4 : -28), z)
      // Bury the rim so the near edge cannot float above a hollow in the trail.
      const slope = Math.max(0, 23 - Math.max(d, 3) * 0.91)
      const edge = Math.min(1, (25 - abs(z)) / 7)
      v.setY(i, -3 + edge * (1 + stone(x * 0.089, z * 0.09) * 6 + slope))
    }
    mountain.computeVertexNormals()
    const ridge = new T.Mesh(mountain, new T.MeshStandardMaterial({ color: 0x423847, flatShading: true }))
    ridge.position.z = -36 - layer * 18
    scene.add(ridge)
  }
  const rocks = new T.InstancedMesh(
    new T.DodecahedronGeometry(),
    new T.MeshStandardMaterial({ flatShading: true }),
    3600,
  )
  const dummy = new T.Object3D()
  for (let i = 0; i < rocks.count; i++) {
    const x = rand() * 44 - 22,
      z = rand() * 38 - 28
    const size =
      (0.036 + pow(rand(), 7) * 1.34) * (abs(x - pathX(z)) < 2.4 ? 0.12 : z > -1 && abs(x) < 7 ? 0.24 : 1)
    dummy.position.set(x, land(x, z) - size * 0.14, z)
    dummy.rotation.set(rand() * 0.5, rand() * 6, rand() * 0.44)
    dummy.scale.set(size * (1 + rand()), size * (0.37 + 0.58 * rand()), size)
    dummy.updateMatrix()
    rocks.setMatrixAt(i, dummy.matrix)
    rocks.setColorAt(i, new T.Color(0x201f29).lerp(new T.Color(0x704235), rand() * 0.74))
  }
  rocks.castShadow = rocks.receiveShadow = true
  scene.add(rocks)
  const crack = new T.MeshBasicMaterial({ color: new T.Color(4, 0.52, 0.031), side: T.DoubleSide })
  for (const s of [-1, 1]) {
    const lava = new T.PlaneGeometry(1, 1, 3, 360),
      v = lava.attributes.position
    for (let i = 0; i < v.count; i++) {
      const z = 40 * v.getY(i) - 9
      const x =
        pathX(z) +
        s * (3.4 + sin(z * 0.65) + 0.62 * noise(z * 1.45, s) + v.getX(i) * (0.15 + 0.52 * noise(2, z * 2)))
      v.setXYZ(i, x, land(x, z) + 0.052, z)
    }
    scene.add(new T.Mesh(lava, crack))
    for (const z of [-5, 3, 8]) {
      const light = new T.PointLight(0xff6618, dusk ? 19 : 5, 8)
      light.position.set(pathX(z) + s * (3.7 + sin(z * 0.65)), land(s * 3, z) + 0.5, z)
      scene.add(light)
    }
  }
}

export function staff(scene: T.Scene, x: number, z: number) {
  const g = new T.CylinderGeometry(0.038, 0.038, 2, 10, 20)
  const c = []
  for (let i = 0; i < g.attributes.position.count; i++) {
    const j = Math.round((g.attributes.position.getY(i) + 1) * 10)
    const col = new T.Color(j % 4 < 2 ? 0xff4811 : 0xfff6df)
    c.push(col.r, col.g, col.b)
  }
  g.setAttribute('color', new T.Float32BufferAttribute(c, 3))
  const pole = new T.Mesh(g, new T.MeshStandardMaterial({ vertexColors: true }))
  pole.position.set(x, land(x, z) + 1, z)
  pole.castShadow = true
  scene.add(pole)
}
