import * as T from 'three/webgpu'
import {
  attribute, float, mix, normalViewGeometry, positionWorld, positionViewDirection,
  sin, smoothstep, texture, uniform, vec3,
} from 'three/tsl'
import { applyCurve } from '../../curve'
import { resolvedQualityProfile } from '../../../core/quality'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { rng } from '../noise'

export const atlasSize = 512

/** R stores branching vessels, G carries the lit margin and cells, B is bark relief and velvet grain. */
export function paintVeins(seed: number): T.Texture {
  if (typeof document === 'undefined') return new T.DataTexture(new Uint8Array([0, 0, 128, 255]), 1, 1)
  const random = rng(seed)
  const canvas = document.createElement('canvas')
  const n = canvas.width = canvas.height = atlasSize
  const c = canvas.getContext('2d')!
  const pixels = c.createImageData(n, n)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const k = (y * n + x) * 4
    pixels.data[k + 1] = 255 * Math.exp(-Math.min(x, n - x - 1) / 3.2)
    const stripe = x * .39 + 1.3 * Math.sin(y * .042 + x * .073)
    pixels.data[k + 2] = 128 + 59 * Math.sin(stripe) + 27 * Math.cos(3 * stripe) + 72 * (random() - .5)
    pixels.data[k + 3] = 255
  }
  c.putImageData(pixels, 0, 0)
  c.globalCompositeOperation = 'lighter'
  c.scale(n, n)
  c.lineCap = 'round'
  for (const side of [-1, 1]) {
    c.save()
    c.translate(.5, 0)
    c.scale(side, 1)
    for (let i = 0; i < 28; i++) {
      const y = i / 30 - .09 + .018 * random()
      const end = .32 + random() * .17, lift = (.18 + .1 * random()) * (1 - y)
      c.strokeStyle = 'rgb(165,0,0)'
      c.lineWidth = .002 + random() * .002
      c.beginPath()
      c.moveTo(0, y)
      c.bezierCurveTo(.08, y + lift * .6, end * .62, y + lift * .32, end, y + lift)
      c.stroke()
      for (let j = 1; j < 11; j++) {
        const t = j / 11, x = end * (3 * t ** 2 * (1 - t) * .62 + t ** 3) + .24 * t * (1 - t) ** 2
        const h = y + lift * (1.8 * t * (1 - t) ** 2 + .96 * t * t * (1 - t) + t ** 3)
        c.strokeStyle = 'rgb(78,0,0)'
        c.lineWidth = .0015
        c.beginPath()
        c.moveTo(x, h)
        c.quadraticCurveTo(x + .018, h + .02, x + random() * .075, h + .046)
        c.stroke()
      }
    }
    for (let i = 0; i < 150; i++) {
      const x = .48 - random() ** 2 * .36
      c.fillStyle = 'rgb(0,196,0)'
      c.beginPath()
      c.ellipse(x, random(), .001 + random() ** 3 * .007, .001 + random() * .006, -.3, 0, Math.PI * 2)
      c.fill()
    }
    c.restore()
  }
  c.fillStyle = 'rgb(220,100,0)'
  c.fillRect(.496, 0, .008, 1)
  const atlas = new T.CanvasTexture(canvas)
  atlas.flipY = false
  atlas.anisotropy = 4
  return atlas
}


// Wrap light around the thin margins and shade a luminous core behind the
// vessels. Keeping depth writes avoids sorting overlapping transparent instances. `masked`
// (lodTransitions.solidMask) hands a plant over from one shape to the next pixel by pixel.
export function surface(atlas: T.Texture, masked: boolean) {
  const seconds = uniform(0), daylight = uniform(1)
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  material.name = 'Mire foliage'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const N = normalViewGeometry
  const facing = N.dot(positionViewDirection)
  material.normalNode = N.mul(facing.sign())
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(.5)
  const leaf = coord.z.max(0), bark = coord.z.negate().max(0)
  const vein = map.r.mul(leaf), edge = map.g.mul(leaf)
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5))).mul(.5).add(.5)
  const pearl = mix(vec3(.09, .93, 1), vec3(1, .25, .64), shimmer)
  const back = smoothstep(-.1, .4, facing.negate())
  const pulse = sin(seconds.mul(1.65).add(positionWorld.x.mul(.43)).add(positionWorld.z.mul(.36)))
    .mul(mix(float(.17), float(.035), daylight)).add(1)
  const pigment = attribute('pigment', 'vec3'), light = attribute('glow', 'vec3')
  material.colorNode = pigment.mul(grain.mul(bark.mul(1.25).add(.15)).add(1))
    .add(pearl.mul(vein.mul(.21)))
  const pad = coord.w.negate().max(0)
  material.roughnessNode = float(.4).add(pad.mul(.42)).add(bark.mul(.26)).add(grain.mul(.17)).sub(vein.mul(.13))
  const scatter = pearl.mul(rim.mul(.31).add(back.mul(.11)).mul(leaf))
  const core = facing.abs().pow(3).mul(coord.w.max(0))
  const lamp = light.mul(core.mul(2.6).add(1)).add(vec3(1, .77, .42).mul(core.pow(2)).mul(.76))
  const glow = lamp.add(vein.mul(pearl).mul(.47)).add(vec3(.37, 1, .84).mul(edge).mul(1.3))
  material.emissiveNode = glow.mul(pulse).mul(mix(float(1.32), float(.53), daylight)).add(scatter.mul(mix(float(.48), float(.79), daylight)))
  if (masked) {
    material.opacityNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
    material.alphaTest = .5
  }
  applyCurve(material, 'instance')
  return { material, seconds, daylight }
}
