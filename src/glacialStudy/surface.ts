import * as T from 'three/webgpu'
import {
  attribute,
  float,
  mix,
  normalViewGeometry,
  positionWorld,
  positionViewDirection,
  sin,
  smoothstep,
  texture,
  uniform,
  vec3,
} from 'three/tsl'
import { rng } from '../world/terrain/noise'

export const atlasSize = 512

/** R stores branching vessels, G carries the lit margin and cells, B is bark relief and velvet grain. */
export function paintVeins(seed: number) {
  const random = rng(seed)
  const canvas = document.createElement('canvas')
  const n = (canvas.width = canvas.height = atlasSize)
  const c = canvas.getContext('2d')!
  const pixels = c.createImageData(n, n)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const k = (y * n + x) * 4
      pixels.data[k + 1] = 255 * Math.exp(-Math.min(x, n - x - 1) / 3.2)
      const stripe = x * 0.39 + 1.3 * Math.sin(y * 0.042 + x * 0.073)
      pixels.data[k + 2] = 128 + 59 * Math.sin(stripe) + 27 * Math.cos(3 * stripe) + 72 * (random() - 0.5)
      pixels.data[k + 3] = 255
    }
  c.putImageData(pixels, 0, 0)
  c.globalCompositeOperation = 'lighter'
  c.scale(n, n)
  c.lineCap = 'round'
  for (const side of [-1, 1]) {
    c.save()
    c.translate(0.5, 0)
    c.scale(side, 1)
    for (let i = 0; i < 28; i++) {
      const y = i / 30 - 0.09 + 0.018 * random()
      const end = 0.32 + random() * 0.17,
        lift = (0.18 + 0.1 * random()) * (1 - y)
      c.strokeStyle = 'rgb(165,0,0)'
      c.lineWidth = 0.002 + random() * 0.002
      c.beginPath()
      c.moveTo(0, y)
      c.bezierCurveTo(0.08, y + lift * 0.6, end * 0.62, y + lift * 0.32, end, y + lift)
      c.stroke()
      for (let j = 1; j < 11; j++) {
        const t = j / 11,
          x = end * (3 * t ** 2 * (1 - t) * 0.62 + t ** 3) + 0.24 * t * (1 - t) ** 2
        const h = y + lift * (1.8 * t * (1 - t) ** 2 + 0.96 * t * t * (1 - t) + t ** 3)
        c.strokeStyle = 'rgb(78,0,0)'
        c.lineWidth = 0.0015
        c.beginPath()
        c.moveTo(x, h)
        c.quadraticCurveTo(x + 0.018, h + 0.02, x + random() * 0.075, h + 0.046)
        c.stroke()
      }
    }
    for (let i = 0; i < 150; i++) {
      const x = 0.48 - random() ** 2 * 0.36
      c.fillStyle = 'rgb(0,196,0)'
      c.beginPath()
      c.ellipse(x, random(), 0.001 + random() ** 3 * 0.007, 0.001 + random() * 0.006, -0.3, 0, Math.PI * 2)
      c.fill()
    }
    c.restore()
  }
  c.fillStyle = 'rgb(220,100,0)'
  c.fillRect(0.496, 0, 0.008, 1)
  // Geometry defines every silhouette. Alpha is one throughout, so every
  // filtered mip retains exactly 100% coverage without alpha rescaling.
  const atlas = new T.CanvasTexture(canvas)
  atlas.generateMipmaps = true
  atlas.minFilter = T.LinearMipmapLinearFilter
  atlas.flipY = false
  atlas.anisotropy = 4
  return atlas
}

// Wrap light around the thin margins and shade a luminous core behind the
// vessels. Keeping depth writes avoids sorting overlapping transparent instances.
export function surface(atlas: T.Texture, dusk: boolean) {
  const seconds = uniform(0)
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  const N = normalViewGeometry
  const facing = N.dot(positionViewDirection)
  material.normalNode = N.mul(facing.sign())
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(0.5)
  const leaf = coord.z.max(0),
    bark = coord.z.negate().max(0)
  const vein = map.r.mul(leaf),
    edge = map.g.mul(leaf)
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5)))
    .mul(0.5)
    .add(0.5)
  const pearl = mix(vec3(0.09, 0.93, 1), vec3(0.75, 0.41, 1), shimmer)
  const back = smoothstep(-0.1, 0.4, facing.negate())
  const pulse = sin(seconds.mul(1.65).add(positionWorld.x.mul(0.43)).add(positionWorld.z.mul(0.36)))
    .mul(dusk ? 0.17 : 0.035)
    .add(1)
  const pigment = attribute('pigment', 'vec3'),
    light = attribute('glow', 'vec3')
  material.colorNode = pigment.mul(grain.mul(bark.mul(1.25).add(0.15)).add(1)).add(pearl.mul(vein.mul(0.21)))
  // The standard material applies instanceColor once to the diffuse channel.
  material.roughnessNode = float(0.31).add(bark.mul(0.26)).add(grain.mul(0.17)).sub(vein.mul(0.13))
  const scatter = pearl.mul(rim.mul(0.31).add(back.mul(0.11)).mul(leaf))
  const core = facing.abs().pow(3).mul(coord.w.max(0))
  const lamp = light.mul(core.mul(2.6).add(1)).add(vec3(1, 0.77, 0.42).mul(core.pow(2)).mul(0.76))
  const glow = lamp.add(vein.mul(pearl).mul(0.28)).add(vec3(0.41, 0.87, 1).mul(edge).mul(1.3))
  material.emissiveNode = glow
    .mul(pulse)
    .mul(dusk ? 1.32 : 0.53)
    .add(scatter.mul(dusk ? 0.48 : 0.79))
  return { material, seconds }
}
