import * as T from 'three/webgpu'
import { pass } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { atlas, fireSurface, random } from './surface'
import { grow, type Level, species, type Species } from './plants'
import { land, pathX, ridge, staff } from './ridge'

const query = new URLSearchParams(location.search)
const view = query.get('view'),
  dusk = view === 'dusk',
  macro = view === 'closeup'
const renderer = new T.WebGPURenderer({ antialias: true })
await renderer.init()
if (!('isWebGPUBackend' in renderer.backend)) throw Error('Requires WebGPU')
renderer.setSize(innerWidth, innerHeight, false)
renderer.toneMapping = T.ACESFilmicToneMapping
renderer.toneMappingExposure = dusk ? 0.86 : 1.03
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
document.body.appendChild(renderer.domElement)
const scene = new T.Scene()
const camera = new T.PerspectiveCamera(macro ? 39 : dusk ? 56 : 52, innerWidth / innerHeight, 0.04, 300)
if (macro) {
  camera.position.set(0.2, 2.65, 4.88)
  camera.lookAt(0.12, 1.41, 0)
} else if (dusk) {
  camera.position.set(0.55, 1.66, 11.75)
  camera.lookAt(0.28, 3.06, -1)
} else {
  camera.position.set(1.35, 2.95, 16.75)
  camera.lookAt(0.1, 4.3, -1)
}
const sun = new T.Vector3(dusk ? 0.11 : -0.87, dusk ? 0.205 : 0.93, -1).normalize()
ridge(scene, dusk, sun)
const seed = Number(query.get('seed') ?? 802)
const map = atlas(seed),
  { material, clock } = fireSurface(map, dusk, sun)
const rand = random(seed)
type Specimen = { kind: Species; x: number; z: number; scale: number; yaw: number }
const grove: Specimen[] = []
function place(kind: Species, x: number, z: number, scale: number, yaw = rand() * 6.28) {
  grove.push({ kind, x, z, scale, yaw })
}
if (macro) {
  place('cycad', -0.78, 0, 1.02, 0.12)
  place('rosette', 1.04, 1.02, 0.85, -0.5)
  place('rosette', 1.95, 0.69, 0.48)
  place('fern', 1.91, 0.21, 0.39, 0.08)
} else {
  place('araucaria', -4.35, -1, 1)
  place('araucaria', 6.65, -4, 0.91)
  place('fern', 4.66, 1.35, 1.02)
  place('fern', -6.96, 3.56, 0.91)
  place('cycad', -3.1, 4.6, 1.16, 0.12)
  place('cycad', 6.3, 4.47, 1.04)
  place('rosette', 3.4, 5.68, 1.23)
  place('rosette', 2.15, 5.86, 0.59)
  place('rosette', -3.89, 6.32, 0.88)
  staff(scene, -1.08, 3.52)
}
for (let i = 0; i < 265; i++) {
  const x = rand() * 56 - 28,
    z = rand() * 36 - 30
  if (Math.abs(x - pathX(z)) < 2.7 || (z > -6 && Math.abs(x) < 8)) continue
  const k = species[i % 4]
  if (grove.some((g) => Math.hypot(g.x - x, g.z - z) < (i % 4 < 2 ? 3.45 : 1.6))) continue
  place(k, x, z, 0.64 + 0.73 * rand())
}
for (let i = 0; i < 157; i++) {
  const x = rand() * 34 - 17,
    z = rand() * 23 - 17
  if (Math.abs(x - pathX(z)) < 2.1 || (macro && z > 0) || (z > 2 && Math.abs(x) < 5)) continue
  place(i % 4 ? 'rosette' : 'cycad', x, z, 0.18 + 0.39 * rand())
}

const counts: Record<string, number[]> = {}
const heroes: T.BufferGeometry[] = []
let draws = 0
let shadowDraws = 0
for (const kind of species) {
  counts[kind] = []
  for (const level of [0, 1, 2] as Level[]) {
    const geometry = grow(kind, level, seed)
    if (level === 0) heroes.push(geometry)
    counts[kind].push(geometry.index!.count / 3)
    const group = grove.filter((g) => {
      const distance = Math.hypot(camera.position.x - g.x, camera.position.z - g.z) / g.scale
      return g.kind === kind && level === (distance < 20 ? 0 : distance < 34 ? 1 : 2)
    })
    if (!group.length) continue
    const mesh = new T.InstancedMesh(geometry, material, group.length)
    group.forEach(({ x, z, scale, yaw }, i) => {
      const obj = new T.Object3D()
      obj.position.set(x, land(x, z) - 0.046, z)
      obj.rotation.y = yaw
      obj.scale.set(scale, scale * (0.92 + 0.17 * rand()), scale)
      obj.updateMatrix()
      mesh.setMatrixAt(i, obj.matrix)
    })
    mesh.castShadow = mesh.receiveShadow = true
    mesh.onBeforeRender = (_renderer, _scene, activeCamera) => {
      if (activeCamera === camera) draws++
      else shadowDraws++
    }
    scene.add(mesh)
  }
}
const pipeline = new T.RenderPipeline(renderer)
const color = pass(scene, camera).getTextureNode('output')
pipeline.outputNode = color.add(bloom(color, dusk ? 0.51 : 0.16, 0.55, 0.9))
renderer.info.autoReset = false
function draw(seconds: number) {
  draws = 0
  shadowDraws = 0
  clock.value = seconds
  renderer.info.reset()
  pipeline.render()
  return {
    backend: 'WebGPU',
    counts,
    atlasBytes: map.image.width * map.image.height * 4,
    specimens: grove.length,
    vegetationDraws: draws,
    shadowDraws,
    totalDraws: renderer.info.render.drawCalls,
  }
}
draw(0)
// Exercise the existing baker on demand. The study itself uses mesh LODs
// so the glowing veins can keep their own response to the time of day.
async function checkBake() {
  const { bakeImpostors, IMPOSTOR_GRID } = await import('../../world/terrain/conifers/coniferImpostor')
  const frame = 64
  const baked = bakeImpostors(renderer, heroes, map, frame)
  try {
    const width = frame * IMPOSTOR_GRID * baked.cols
    const height = frame * IMPOSTOR_GRID * baked.rows
    const result = []
    for (const target of [baked.color, baked.normal]) {
      const pixels = await renderer.readRenderTargetPixelsAsync(target.renderTarget!, 0, 0, width, height)
      const covered = new Set<number>()
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          if (pixels[(y * width + x) * 4 + 3] > 0)
            covered.add(Math.floor(y / frame) * width + Math.floor(x / frame))
        }
      if (covered.size !== heroes.length * IMPOSTOR_GRID ** 2) throw Error('Missing impostor views')
      result.push(covered.size)
    }
    return { colorViews: result[0], normalViews: result[1], frame }
  } finally {
    baked.dispose()
  }
}
Object.assign(window, { fireAstra: { draw, checkBake } })
if (!query.has('capture'))
  renderer.setAnimationLoop((t) => {
    draw(t * 0.001)
  })
