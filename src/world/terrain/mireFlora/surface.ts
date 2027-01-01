import * as T from 'three/webgpu'
import {
  Fn, attribute, float, mat4, mix, modelWorldMatrix, normalViewGeometry, positionLocal, positionPrevious, positionWorld, positionViewDirection,
  sin, smoothstep, texture, uniform, varying, vec3, vec4,
} from 'three/tsl'
import { applyCurve, batchCurvePivot } from '../../curve'
import { rootInGround } from '../vegBlend'
import { resolvedQualityProfile } from '../../../core/quality'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { MIRE_LOOK } from '../../water/mireGlow'
import { drawnPadLift } from '../../water/drawnWaterLift'
import { lensBlend } from '../../water/drawnSurface'
import { BarkMaterial } from '../barkGround'
import { rng } from '../noise'

export const atlasSize = 512

/** A plant's heart on the petals round it at night. */
const HEART = vec3(1.5, .75, .38)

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
// `land` is given for the pads and lotuses: a material of their own, on the land plants' clock and daylight, that rides
// the water. Only they pay for reading it.
type Clock = { seconds: T.UniformNode<'float', number>; daylight: T.UniformNode<'float', number> }
export function surface(atlas: T.Texture, masked: boolean, land?: Clock, clock: Clock | undefined = land) {
  const seconds = clock?.seconds ?? uniform(0), daylight = clock?.daylight ?? uniform(1)
  const material = new BarkMaterial({ side: T.DoubleSide })
  material.name = land ? 'Mire floating foliage' : 'Mire foliage'
  material.userData.foliage = true
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const N = normalViewGeometry
  const facing = N.dot(positionViewDirection)
  material.normalNode = N.mul(facing.sign())
  const rim = facing.abs().min(1).oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(.5)
  const leaf = coord.z.max(0), bark = coord.z.negate().max(0)
  // The mesh gives bark its own depth of grain, from .55 up; all of it is wood. Petals are thin, and take some of the
  // night's light on their far side too.
  const wood = bark.mul(2).min(1)
  material.bark(wood, MIRE_LOOK, daylight.oneMinus(), { upright: wood.mul(.45).add(.55) })
  const vein = map.r.mul(leaf), edge = map.g.mul(leaf)
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5))).mul(.5).add(.5)
  const pearl = mix(vec3(.09, .93, 1), vec3(1, .25, .64), shimmer)
  const back = smoothstep(-.1, .4, facing.negate())
  const pulse = sin(seconds.mul(1.65).add(positionWorld.x.mul(.43)).add(positionWorld.z.mul(.36)))
    .mul(mix(float(.17), float(.035), daylight)).add(1)
  // By day all of it glows a little, as it shipped. At night the mesh says what small part keeps its light.
  const own = attribute('pigment', 'vec4'), light = attribute('glow', 'vec4'), dusk = daylight.oneMinus()
  const night = light.w.max(0)
  // The petal's colour, and beside it a vein's light at night: one of the sixteen inputs a pixel shader has, not two.
  const petal = varying(vec4(own.xyz, light.w.negate().max(0).mul(dusk.mul(15))))
  material.colorNode = petal.xyz.mul(grain.mul(bark.mul(1.25).add(.15)).add(1))
    .add(pearl.mul(vein.mul(.21)))
  const pad = coord.w.negate().max(0)
  material.roughnessNode = float(.4).add(pad.mul(.42)).add(bark.mul(.26)).add(grain.mul(.17)).sub(vein.mul(.13))
  // Light through a thin margin is the sun's: none of it is left at night.
  const scatter = pearl.mul(rim.mul(.31).add(back.mul(.11)).mul(leaf.mul(daylight.mul(.79))))
  const core = facing.abs().pow(3).mul(coord.w.max(0))
  // Its own light with its heart's on it, and how much of itself a lamp's shell keeps round the flame.
  const lamp = varying(vec4(light.xyz.mul(mix(night.mul(1.32), float(.53), daylight)).add(own.xyz.mul(HEART).mul(own.w.mul(dusk))),
    coord.w.max(0).mul(dusk.mul(-.93)).add(1)))
  // A vein shines in its petal's own colour. The lit margin and the cells are the day's.
  const glow = lamp.xyz.mul(core.mul(2.6).add(lamp.w)).add(vec3(1, .77, .42).mul(core.pow(2).mul(daylight.mul(-.6).add(1))))
    .add(vein.mul(pearl.mul(daylight.mul(.25)).add(petal.xyz.mul(petal.w)))).add(vec3(.37, 1, .84).mul(edge.mul(daylight.mul(.69))))
  material.emissiveNode = glow.mul(pulse).add(scatter)
  if (land) {
    // A pad or lotus rides the water drawn under each point of it, wakes and chop included (#1011).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    material.positionNode = Fn((_: unknown[], builder: any) => {
      const p = positionLocal.toVar()
      const lift = drawnPadLift(modelWorldMatrix.mul(vec4(p, 1)).xz, lensBlend.oneMinus())
      // From below the water cuts teeth into the raised lip (#1944). Ease the whole
      // plant down with the lens, keeping the bloom intact. Only the leaf (tissue.w
      // = -1) uncurls, measured from its own scaled, drifting instance base.
      const base = batchCurvePivot('instance', mat4()).y
      const lip = p.y.sub(base).mul(pad).mul(.9)
      p.y.addAssign(lift.sub(lensBlend.mul(lip.add(.18))))
      if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
      return p
    })()
    if (masked) material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
    // No foot in the ground: the bed is at least .35 m down (poolFits), and a leaf takes its colour from the lowest 3 cm.
  } else {
    // With the foot's share of the sky, in one input: a pixel shader has sixteen, and one stays free.
    if (masked) material.maskNode = lodDitherKeep(material.sharedInput(vec3(attribute<'float'>('lodFade', 'float'), 0, 0)).x)
    rootInGround(material, { layers: { shore: true }, wood })
  }
  applyCurve(material, 'instance')
  return { material, seconds, daylight }
}
