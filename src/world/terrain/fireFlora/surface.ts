import { volcanicInk, volcanicLight } from '../volcanicPalette'
import { paintedTexture } from './mips'
import { BarkMaterial, NightBarkLighting, barkForm } from '../barkGround'
import * as T from 'three/webgpu'
import {
  attribute,
  bumpMap,
  cameraPosition,
  diffuseColor,
  float,
  mix,
  normalViewGeometry,
  normalWorld,
  positionWorld,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3,
} from 'three/tsl'
import { lodDitherKeep } from '../../lod/lodFadeNode'

export function random(seed: number) {
  return () => ((seed = (Math.imul(1664525, seed) + 1013904223) | 0) >>> 0) / 4294967296
}

export const tile = { bark: 0, pine: 1, fern: 2, cycad: 3, petal: 4, scale: 5, silk: 6, plume: 7 }
const size = 512
// Convert once, outside the loops that paint individual leaflets and bark scales.
const ink = Object.fromEntries(Object.entries(volcanicInk).map(([name, hex]) =>
  [name, '#' + hex.toString(16).padStart(6, '0')])) as Record<keyof typeof volcanicInk, string>
export function atlas(seed: number, mobile: boolean) {
  const canvas = document.createElement('canvas')
  const scale = mobile ? 0.5 : 1
  canvas.width = 4 * size * scale
  canvas.height = 2 * size * scale
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.scale(scale, scale)
  const rand = random(seed)
  function paint(index: number, draw: () => void) {
    ctx.save()
    ctx.translate((index % 4) * size, Math.floor(index / 4) * size)
    ctx.beginPath()
    ctx.rect(0, 0, size, size)
    ctx.clip()
    draw()
    ctx.restore()
  }
  function stroke(x: number, y: number, u: number, v: number, a: number, b: number, ink: string, width: number) {
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.quadraticCurveTo(u, v, a, b)
    ctx.strokeStyle = ink
    ctx.lineWidth = width
    ctx.stroke()
  }
  // Each pinna is painted leaflet by leaflet. The narrow secondary divisions
  // survive as negative space even when the rachis curves away from the eye.
  for (const k of [tile.pine, tile.fern, tile.cycad])
    paint(k, () => {
      const pine = k === tile.pine,
        fern = k === tile.fern
      const n = pine ? 13 : fern ? 18 : 27
      for (let i = n; i >= 0; i--)
        for (const side of [-1, 1]) {
          const t = i / n,
            y = 492 - t * 438 + 7 * rand()
          const length = (18 + 192 * Math.pow(Math.sin(Math.PI * (0.2 + t * 0.79)), 0.7)) * (0.8 + rand() * 0.2)
          const rise = Math.min(y - 10, (pine ? 0.96 : fern ? 0.38 : 0.58) * length + 29 * t)
          const w = (pine ? 24 : fern ? 17 : 10) * (0.8 + rand() * 0.2) * (1 - 0.47 * t)
          ctx.save()
          ctx.translate(256, y)
          ctx.scale(side, 1)
          const g = ctx.createLinearGradient(0, 0, length, -rise)
          g.addColorStop(0, ink.umber)
          g.addColorStop(0.28, pine ? ink.olive : fern ? ink.oxblood : ink.ironwood)
          g.addColorStop(0.8, pine ? ink.bronze : fern ? ink.copper : ink.sage)
          g.addColorStop(1, ink.amber)
          ctx.fillStyle = g
          ctx.beginPath()
          ctx.moveTo(-5, 0)
          ctx.bezierCurveTo(length * 0.24, -w - rise * 0.5, length * 0.72, -rise - w * 0.75, length, -rise)
          ctx.bezierCurveTo(length * 0.81, -rise + w, length * 0.38, w - rise * 0.31, -5, 5)
          ctx.fill()
          stroke(0, 1, length * 0.43, -rise * 0.79, length, -rise, ink.brass, pine ? 3 : 1.8)
          for (let j = 1; j < 9; j++) {
            const f = j / 10,
              v = -rise * f * (1.55 - 0.55 * f)
            stroke(
              f * length,
              v,
              (f + 0.1) * length,
              v - w * 0.5,
              (f + 0.13) * length,
              v - w * 0.66,
              ink.amber + '7d',
              1.2,
            )
            stroke(
              f * length,
              v,
              (f + 0.05) * length,
              v + w * 0.44,
              (f + 0.09) * length,
              v + w * 0.55,
              ink.coal + '60',
              1.5,
            )
          }
          ctx.restore()
        }
      stroke(256, 514, 254, 162, 256, 7, ink.ironwood, pine ? 27 : 13)
      stroke(253, 514, 252, 162, 255, 7, ink.patina, pine ? 9 : 5)
    })
  // Flatten the Hero's secondary fans into a whole frond for distant tiers.
  paint(tile.plume, () => {
    stroke(256, 514, 256, 246, 256, 8, ink.bronze, 9)
    for (let i = 26; i >= 0; i--) {
      const t = 0.07 + i * 0.034,
        side = i % 2 ? 1 : -1
      ctx.save()
      ctx.translate(256, 512 * (1 - t))
      ctx.scale(side, 1)
      ctx.rotate(1.32 - 0.42 * t)
      const length = 42 + 218 * Math.pow(Math.sin(Math.PI * t), 0.78)
      ctx.drawImage(canvas, tile.fern * size * scale, 0, size * scale, size * scale, -33, -length, 66, length)
      ctx.restore()
    }
  })
  for (const k of [tile.bark, tile.petal, tile.silk, tile.scale])
    paint(k, () => {
      const gradient = ctx.createLinearGradient(0, 512, 0, 0)
      const colors =
        k === tile.petal
          ? [ink.umber, ink.rust, ink.copper, ink.bronze, ink.olive]
          : k === tile.scale
            ? [ink.basalt, ink.rust, ink.brass, ink.amber]
            : k === tile.bark
              ? [ink.basalt, ink.umber, ink.ironwood]
              : [ink.oxblood, ink.copper, ink.amber]
      colors.forEach((c, i) => gradient.addColorStop(i / (colors.length - 1), c))
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, 512, 512)
      if (k === tile.bark)
        for (let i = -1; i < 9; i++)
          for (let j = -1; j < 6; j++) {
            const x = i * 64 + rand() * 18,
              y = j * 105 + rand() * 45
            ctx.beginPath()
            ctx.moveTo(x, y)
            ctx.lineTo(x + 23, y - 31)
            ctx.lineTo(x + 60, y - 4)
            ctx.lineTo(x + 54, y + 57)
            ctx.lineTo(x + 22, y + 101)
            ctx.lineTo(x - 6, y + 52)
            ctx.closePath()
            ctx.fillStyle = [ink.umber, ink.basalt, ink.bark, ink.ironwood][Math.floor(rand() * 4)]
            ctx.fill()
            ctx.strokeStyle = ink.coal
            ctx.lineWidth = 5
            ctx.stroke()
            stroke(x, y, x + 12, y - 19, x + 23, y - 31, ink.bronze, 3)
          }
      for (let i = 0; i < 900; i++) {
        const x = rand() * 512,
          y = rand() * 570
        stroke(
          x,
          y,
          x + 6,
          y - 45,
          x + (256 - x) * 0.06,
          y - 85,
          rand() < 0.5 ? ink.amber + '1e' : ink.coal + '25',
          rand() * 2,
        )
      }
      if (k === tile.petal) {
        for (const s of [-1, 1]) {
          for (let i = 0; i < 16; i++) {
            const y = 600 - i * 33
            stroke(256, y, 256 + s * 138, y - 52, 256 + s * 247, y - 218, ink.ember + '87', 2)
            stroke(256, y + 6, 256 + s * 138, y - 46, 256 + s * 247, y - 212, ink.coal + '80', 4)
          }
          stroke(256 + s * 247, 512, 256 + s * 248, 252, 256 + s * 245, 0, ink.brass, 15)
        }
        stroke(256, 512, 256, 246, 256, 0, ink.ember, 6)
      }
    })
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
  for (let i = 0; i < data.data.length; i += 4) {
    const grain = (rand() - 0.5) * 24
    for (let j = 0; j < 3; j++) data.data[i + j] += grain
  }
  return paintedTexture(data)
}

const FIRE_LIGHT = vec3(...volcanicLight.emission).mul(volcanicLight.canopy)
/** How bright an ember's point is. */
const EMBER = 4.2
/** How much of its heat a hot part gives, by its paint. */
const hotPaint = (red: T.Node<'float'>) => red.mul(0.8).add(0.2)
/** The heat, and the strength of a branch end's embers, that a night's exposure shows about half as bright as it can. */
const HALF_BRIGHT = { heat: 0.14, embers: 1 }
/**
 * What the bake of the flat pictures writes for a plant's own light: the conifer's embers, or the heat of the
 * tree fern's spire and curls and of the cycad's cone, by its paint. No plant has both, so one channel holds them.
 *
 * It is written as bright as the screen shows it at night, light / (light + half), and `flatLight` turns it back.
 * The eye's exposure is so high then that a tenth of a lamp's light still shows as a third of the lamp. With the light
 * itself in the picture every blur of it, over the edge of a texel or into the next view, came out as a larger
 * lamp: a cycad's cone gave three times the light of its shape's (issue 1015). A share of this is a share of what is seen.
 */
export const bakedLights = (map: T.Texture) => {
  const warmth = attribute('leafWarmth', 'vec2').y, shown = (light: T.Node<'float'>, half: number) => light.div(light.add(half))
  return shown(warmth.negate().clamp(0, 1), HALF_BRIGHT.embers).add(shown(warmth.max(0).mul(hotPaint(texture(map, uv()).r)), HALF_BRIGHT.heat))
}

/** Biome ground-bounce tint share for Fire vegetation at night (#1317). */
export const FIRE_FLORA_NIGHT_BOUNCE = 0.55

export function fireSurface(map: T.Texture, mobile: boolean, sun: T.Vector3) {
  const dusk = uniform(0)
  const material = new BarkMaterial({
    name: 'Fire plants',
    side: T.DoubleSide,
    map,
    vertexColors: true,
    roughness: 0.69,
    alphaTest: 0.5,
    alphaToCoverage: true,
  })
  material.userData.foliage = true
  // Pack leaf, warmth and lodFade with BarkMaterial's footSky in one pixel input (16-input WebGPU cap, #1015, #1067).
  const leafWarmth = attribute('leafWarmth', 'vec2')
  const carried = material.sharedInput(vec3(leafWarmth, attribute('lodFade', 'float')))
  const leaf = carried.x, warmth = carried.y
  // Blend volcanic soil onto trunks (like Desert/Mire/Tropic/Glacial, #1117) and bring both
  // trunks and fronds into coherent Fire night lighting with warm ground bounce (#1317).
  const wood = leafWarmth.x.oneMinus().clamp(0, 1)
  material.bark(wood, 0, dusk, { upright: float(1), top: 0.3, fade: 3.5 })
  const fillWeight = mix(float(1), float(0.8), leaf)
  const leafForm = diffuseColor.rgb.dot(vec3(0.2126, 0.7152, 0.0722)).max(0).sqrt().mul(1.1).add(0.45).clamp(0.55, 1.35)
  const nightForm = mix(barkForm, leafForm, leaf)
  material.setupLightingModel = () => new NightBarkLighting(dusk, fillWeight, nightForm, FIRE_FLORA_NIGHT_BOUNCE, leaf)
  const tex = texture(map, uv())
  const toEye = cameraPosition.sub(positionWorld)
  const view = toEye.normalize()
  const rim = float(1).sub(normalWorld.dot(view).abs()).max(0).pow(2)
  const toSun = uniform(sun)
  const through = view.negate().dot(toSun).max(0).pow(3)
  const clock = uniform(0)
  const pulse = sin(clock.mul(1.6).add(positionWorld.x.mul(0.35)))
    .mul(0.14)
    .add(0.94)
  // Daylight coming through a leaf. It stays until the sun touches the horizon and is gone when dusk
  // ends: at night the leaf keeps its own dark colour, and only the hot parts below give light.
  const light = through
    .mul(0.43)
    .add(rim.mul(0.14))
    .add(0.035)
    .mul(smoothstep(-0.06, 0, toSun.y))
  const scatter = (colour: T.Node<'vec3'>, leafy: T.Node<'float'>) => colour.mul(vec3(...volcanicLight.transmission)).mul(leafy).mul(light)
  // Warmth above zero burns and pulses, day and night.
  const burn = pulse.mul(dusk.mul(2.6).add(1.2))
  const heat = warmth.max(0).mul(burn).mul(hotPaint(tex.r))
  // Below zero it is an ember, steady and at night only: a point on each needle's bright tip, not on the
  // rib, brighter towards the end of the branch. The texture's smaller levels average the tips away, so
  // a share of plain light grows with distance and the branch end keeps the light its points gave.
  const rib = smoothstep(0.02, 0.09, uv().x.mul(4).fract().sub(0.5).abs())
  const tips = tex.r.mul(tex.r)
  const share = smoothstep(8, 32, toEye.length()).mul(0.11).add(0.06)
  const points = warmth
    .negate()
    .max(0)
    .mul(rib)
    .mul(tips.mul(tips).add(tex.r.mul(share)))
    .mul(dusk)
    .mul(EMBER)
  material.emissiveNode = scatter(tex.rgb, leaf).add(FIRE_LIGHT.mul(heat.add(points)))
  material.maskNode = lodDitherKeep(carried.z)
  // A leaf's own normal, on both of its sides, as the flat picture has it. Left alone, three.js turns the
  // normal round on the back of a leaf, and that side then takes the orange light off the ground: on
  // phones, which have no bump, a green tree turned brown as it changed from the picture to its shape.
  material.normalNode = mobile ? normalViewGeometry : bumpMap(tex.g, float(0.42), normalViewGeometry)
  // The flat picture's own light (bakedLights), as bright on the screen in all as the shape's where the shape gives
  // way to the picture: at 32 m on a phone and three times as far on desktop, where an ember's points have already
  // faded. Set from plants measured one by one at midnight, 15 on a phone page and 9 on desktop (issue 1015).
  const embers = dusk.mul(mobile ? 0.4 : 0.26), flatBurn = burn.mul(0.75)
  /**
   * The flat picture's own light: its embers or its heat, and daylight coming through its leaves as through the
   * shapes'. `kind` is the plant's place in `species`. The conifer, the first, has embers; the others burn as
   * their shapes do, so a cycad's cone does not go out where the tree changes to its picture (issue 1015).
   */
  const flatLight = (lights: T.Node<'float'>, colour: T.Node<'vec3'>, leafy: T.Node<'float'>, kind: T.Node<'float'>) => {
    // No lamp is written brighter than 0.83. The bound keeps an outline's last sliver, divided by next to nothing, finite.
    const hot = kind.greaterThan(0.5), shown = lights.clamp(0, 0.95), light = shown.div(shown.oneMinus())
    return scatter(colour, leafy).add(FIRE_LIGHT.mul(light.mul(hot.select(flatBurn.mul(HALF_BRIGHT.heat), embers.mul(HALF_BRIGHT.embers)))))
  }
  return { material, clock, dusk, leaf, wood, flatLight }
}
