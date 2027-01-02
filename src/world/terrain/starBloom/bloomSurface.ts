import { landChainPosition } from '../chainSlots'
import * as T from 'three/webgpu'
import {
  attribute, cos, float, length, mix, normalGeometry, normalize, positionGeometry, positionLocal, positionView, positionViewDirection,
  sin, smoothstep, texture, transformNormalToView, uniform, varying, vec3, vec4,
} from 'three/tsl'
import { MIRE_LOOK } from '../../water/mireGlow'
import { BarkMaterial } from '../barkGround'
import { rng } from '../noise'
import { applyCurve } from '../../curve'
import { rootInGround } from '../vegBlend'
import { resolvedQualityProfile } from '../../../core/quality'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { FLORA_OUTER_FADE_FRACTION, MIRE_DESKTOP_REACH } from '../mireFlora/reach'

export const atlasSize = 512

/** The flower's heart on its petals at night. */
const HEART = vec3(1.5, .75, .38)

/** R stores branching vessels, G carries the lit margin and cells, B is the legs' long fibre and velvet grain. */
export function paintVeins(seed: number): T.Texture {
  // Headless terrain consumers have no drawing surface. Keep the same material
  // and water ordering with a neutral texel in place of canvas detail.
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
    for (let i = 0; i < 240; i++) {
      const x = .48 - random() ** 2 * .36
      c.fillStyle = 'rgb(0,196,0)'
      c.beginPath()
      c.ellipse(x, random(), .001 + random() ** 3 * .007, .001 + random() * .006, -.3, 0, Math.PI * 2)
      c.fill()
    }
    c.restore()
  }
  const atlas = new T.CanvasTexture(canvas)
  atlas.flipY = false
  atlas.anisotropy = 4
  return atlas
}

export function bloomSurface(atlas: T.Texture, masked = false) {
  const seconds = uniform(0), daylight = uniform(1), farReach = uniform(MIRE_DESKTOP_REACH)
  const plant = attribute('bloomPose', 'vec4')
  const phase = plant.z
  const cycle = sin(seconds.mul(.39).add(phase)).mul(.5).add(.5)
  const opening = mix(cycle, float(1), plant.w)
  const motion = attribute('motion', 'vec4')
  const wave = seconds.mul(1.85).add(motion.w).add(phase)
  const f = smoothstep(motion.x, motion.x.add(.58), opening)
  const flex = motion.z.mul(f)
  const arch = motion.y.mul(f).mul(f.oneMinus()).mul(4)
  const offset = vec3(sin(wave), cos(wave.mul(.73)).mul(.46), cos(wave.mul(1.21))).mul(flex)
  const material = new BarkMaterial({ side: T.DoubleSide })
  material.name = 'Mire star-bloom'
  material.userData.foliage = true
  // Opaque petals take the scene's materialAir fog exactly once, before water.
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const local = mix(positionGeometry, attribute('openPosition', 'vec3'), f)
    .add(offset).add(vec3(0, arch, 0))
  // Three has translated positionLocal already. Turn the animated shape and its
  // normals together, keeping the root fixed at the instance's wrapped origin.
  const turn = (v: T.Node<'vec3'>) => vec3(
    v.x.mul(cos(plant.x)).sub(v.z.mul(sin(plant.x))), v.y,
    v.z.mul(cos(plant.x)).add(v.x.mul(sin(plant.x))))
  // Open the petals in the plant's own frame, then bow the whole flower at its neck.
  const placed = positionLocal.sub(positionGeometry).add(turn(local).mul(plant.y))
  material.positionNode = landChainPosition(undefined, placed, local.y)
  const N = normalize(varying(transformNormalToView(turn(mix(normalGeometry, attribute('openNormal', 'vec3'), f)))))
  const facing = N.dot(positionViewDirection)
  material.normalNode = N.mul(facing.sign())
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  // Carry the pulse phase beside vein UV and bark weight. Reading both source attributes
  // in the fragment costs two more interstage locations on r188.
  const coord = varying(vec4(attribute('vein', 'vec3'), phase.add(motion.w.mul(.24))))
  const leaf = coord.z.max(0), bark = coord.z.negate().max(0)
  // Petals are thin and people park under them: the whole flower takes some of the night's light on its far side.
  material.bark(bark, MIRE_LOOK, daylight.oneMinus(), { upright: bark.mul(.45).add(.55) })
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(.5)
  const vein = map.r.mul(leaf)
  const edge = map.g.mul(leaf)
  const shimmer = sin(facing.abs().mul(9).add(coord.y.mul(5))).mul(.5).add(.5)
  const pearl = mix(vec3(.15, .92, 1), vec3(1, .34, .75), shimmer)
  const back = smoothstep(-.1, .4, facing.negate())
  const pulse = sin(seconds.mul(2.8).add(coord.w).sub(coord.y.mul(5))).mul(.26).add(.8)
  // By day all of it glows a little, as it shipped. At night the mesh says what small part keeps its light.
  const own = attribute('pigment', 'vec3'), keep = attribute('night', 'vec2'), night = keep.y.max(0), dusk = daylight.oneMinus()
  const intensity = plant.w.mul(.3).add(1)
  // The petal's colour, and beside it a vein's light at night: one of the sixteen inputs a pixel shader has, not two.
  const petal = varying(vec4(own, keep.y.negate().max(0).mul(dusk.mul(14)).mul(intensity)))
  material.colorNode = petal.xyz.mul(grain.mul(bark.mul(1.85).add(.15)).add(1)).add(pearl.mul(vein.mul(.23)))
  material.roughnessNode = float(.44).add(bark.mul(.26)).add(grain.mul(.23)).sub(vein.mul(.15))
  const scatter = pearl.mul(rim.mul(.29).add(back.mul(.12)).mul(leaf.mul(daylight.mul(.73))))
  const lamp = varying(vec4(attribute('bloomLight', 'vec3').mul(mix(night.mul(1.5), float(.55), daylight))
    .add(own.mul(HEART).mul(keep.x.mul(dusk))), daylight.mul(.3135)).mul(intensity))
  // A vein shines in its petal's own colour. The lit margin and the cells are the day's.
  const glow = lamp.xyz.add(vein.mul(pearl.mul(lamp.w).add(petal.xyz.mul(petal.w)))).add(vec3(.62, 1, .81).mul(edge.mul(lamp.w.mul(2.3684))))
  const farGlow = smoothstep(farReach.mul(1 - FLORA_OUTER_FADE_FRACTION), farReach, length(positionView)).oneMinus()
  material.emissiveNode = glow.mul(pulse).mul(farGlow).add(scatter)
  rootInGround(material, { layers: { shore: true }, wood: bark })
  if (masked) material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
  applyCurve(material, 'instance')
  return { material, seconds, daylight, farReach }
}
