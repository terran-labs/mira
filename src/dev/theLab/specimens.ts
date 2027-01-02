import * as T from 'three/webgpu'
import { flowerTuft, motes, tuft } from '../../world/terrain/flora'
import { applyFireflyParams, fireflies, fireflyMaterial } from '../../world/terrain/fireflies'
import { float, time, uv, vec2 } from 'three/tsl'
import { plasmaSprite } from '../../vehicles/effects/sprites'
import { Spray } from '../../world/water/spray'
import { Ripples } from '../../world/water/ripples'
import { plumePosition } from '../../world/weather/thermals'
import { buildGrottoShroom } from '../../world/terrain/grottoShapes'
import { grottoSpeciesFor } from '../../world/terrain/grottoSpecies'
import { paletteFor } from '../../world/terrain/palettes'
import { createLavaMaterial } from '../../fx/material'
import { createWaterSurface } from '../../world/water/surface'
import type { Exhibit, Model } from './types'

function specimen(g: T.BufferGeometry, m: T.Material): Model {
  const object = new T.Mesh(g, m)
  return {
    object,
    dispose() {
      g.dispose()
      m.dispose()
    },
  }
}
function flower(look: number, grass: boolean) {
  const p = paletteFor(look)
  const source = grass
    ? tuft(11, 0.44, p.groundDark, p.groundLight)
    : flowerTuft(0.46, 4, 9, 0.13, 0x415a34, 0xf0b828)
  // A cover cell normally instances this blade layout. The stand holds one specimen.
  const g = new T.BufferGeometry()
  g.setAttribute('position', source.getAttribute('position'))
  g.setAttribute('color', source.getAttribute('color'))
  g.computeVertexNormals()
  source.dispose()
  return specimen(g, new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide }))
}
function mushroom(look: number) {
  const shape = buildGrottoShroom(look % 3, 1, 219)
  const paint = grottoSpeciesFor(look, look)
  for (let i = 0; i < shape.position.length / 3; i++) {
    const zone = shape.bio[i * 4]
    const pigment = zone < 0.9 ? paint.stem : zone < 2.5 ? paint.gill : zone < 3.7 ? paint.rim : paint.cap
    for (let c = 0; c < 3; c++) shape.color[i * 3 + c] *= pigment[c]
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(shape.position, 3))
  g.setAttribute('normal', new T.BufferAttribute(shape.normal, 3))
  g.setAttribute('color', new T.BufferAttribute(shape.color, 3))
  return specimen(g, new T.MeshStandardMaterial({ vertexColors: true }))
}
function surface(look: number, hot: boolean) {
  const body = hot ? createLavaMaterial() : createWaterSurface('still')
  if ('setColours' in body) {
    const p = paletteFor(look)
    body.setColours(p.seaShallow, p.seaDeep)
    body.setSun(new T.Vector3(-0.4, 0.8, 0.3), new T.Color(0xffe8c6))
  }
  const model = specimen(new T.CircleGeometry(12, 96).rotateX(-Math.PI / 2), body.material)
  model.update = (dt) => {
    if ('setColours' in body) body.update(0)
    else body.update(dt)
  }
  return model
}
function glade(): Model {
  const geometry = motes() as T.InstancedBufferGeometry,
    count = 32
  const positions = new Float32Array(count * 3),
    params = new Float32Array(count * 4),
    tints = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const a = i * 2.4,
      r = Math.sqrt(i / count) * 4
    positions.set([Math.cos(a) * r, -1, Math.sin(a) * r], i * 3)
    params.set([a, 0.8, 0, 1], i * 4)
    tints.set([1, 0.74, 0.21], i * 3)
  }
  geometry.instanceCount = count
  geometry.setAttribute('aOrigin', new T.InstancedBufferAttribute(positions, 3))
  geometry.setAttribute('aParam', new T.InstancedBufferAttribute(params, 4))
  geometry.setAttribute('aPlantTint', new T.InstancedBufferAttribute(tints, 3))
  const model = specimen(geometry, fireflyMaterial(1000, float(1)))
  model.object.frustumCulled = false
  model.radius = 5
  model.update = () => {
    fireflies.night.value = 1
    applyFireflyParams()
  }
  return model
}
function waterMotion(wake: boolean): Model {
  const object = new T.Scene(),
    ripples = new Ripples(),
    spray = new Spray(object, ripples)
  const pos = new T.Vector3(),
    vel = new T.Vector3()
  let age = 0,
    pulse = -1
  return {
    object,
    radius: 11,
    update(dt) {
      age += dt
      spray.update(dt)
      if (wake) {
        const a = age * 1.8
        pos.set(5 * Math.cos(a), 0, 5 * Math.sin(a))
        vel.set(-9 * Math.sin(a), 0, 9 * Math.cos(a))
        spray.vehicle('lab', pos, vel, 0.3, dt)
      } else if (Math.floor(age / 1.8) !== pulse) {
        pulse = Math.floor(age / 1.8)
        spray.impact(pos, 14)
      }
    },
    dispose() {
      spray.dispose()
      ripples.dispose()
    },
  }
}
function thermal(): Model {
  const col = { x: 0, y: -9, z: 0, radius: 3.2, height: 18 }
  const object = new T.Group()
  const mat = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, color: 0xe2b396 })
  mat.opacityNode = uv().sub(0.5).length().smoothstep(0.46, 0.04).mul(0.32)
  const sprites = Array.from({ length: 18 }, () => new T.Sprite(mat))
  object.add(...sprites)
  let age = 0
  return {
    object,
    radius: 10,
    update(dt) {
      age += dt
      sprites.forEach((s, i) => {
        const phase = (age * 0.22 + i * 0.618) % 1
        plumePosition(col, i, sprites.length, i * 2.4, phase, true, s.position)
        const width = Math.sin(Math.PI * phase)
        s.scale.set(width * 0.82, width * 2.9, 1)
      })
    },
    dispose() {
      mat.dispose()
    },
  }
}
function plasma(): Model {
  const material = new T.SpriteNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  })
  material.colorNode = plasmaSprite(false)(uv().mul(2).sub(1), vec2(0.3, 0.79), time, 2).rgb
  return {
    object: new T.Sprite(material),
    radius: 0.6,
    dispose() {
      material.dispose()
    },
  }
}
export const exhibits: Exhibit[] = [
  { id: 'harvestman', label: 'Harvestman', category: 'NPCs', single: true, build: async () => (await import('./harvestman/lantern')).lantern() },
  { id: 'harvestman-study', label: 'Harvestman footfalls', category: 'NPCs', single: true, build: async () => (await import('./harvestman')).crossing() },
  { id: 'grotto', label: 'Grotto mushroom', category: 'Vegetation', build: mushroom },
  { id: 'wildflowers', label: 'Daisy tuft', category: 'Vegetation', build: (look) => flower(look, false) },
  { id: 'groundcover', label: 'Meadow grass', category: 'Vegetation', build: (look) => flower(look, true) },
  { id: 'lava', label: 'Molten lava', category: 'FX', build: (look) => surface(look, true) },
  { id: 'water', label: 'Water surface', category: 'FX', build: (look) => surface(look, false) },
  { id: 'fireflies', label: 'Firefly glade', category: 'NPCs', build: glade },
  { id: 'thermal', label: 'Thermal column', category: 'FX', build: thermal },
  { id: 'plasma', label: 'Plasma charge', category: 'FX', build: plasma },
  { id: 'wake', label: 'Hull wake', category: 'FX', build: () => waterMotion(true) },
  { id: 'splash', label: 'Surface impact', category: 'FX', build: () => waterMotion(false) },
]
