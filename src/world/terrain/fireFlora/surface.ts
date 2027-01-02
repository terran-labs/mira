import { paintedTexture } from './mips'
import { BarkMaterial, NightBarkLighting, barkForm } from '../barkGround'
import * as T from 'three/webgpu'
import {
  attribute,
  bumpMap,
  cameraPosition,
  diffuseColor,
  float,
  max,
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

/**
 * Cretaceous primordial prehistoric palette for Veslanis / Fire (#1700, Round 2).
 * Uses 4 distinct grounded dark olive, deep moss, shadow-pine, and charcoal-olive species
 * tones with warm golden-amber sunlit rims and subtle rust/ochre on older lower fronds.
 * Turquoise is reserved strictly for night bioluminescent glow and the rare rosette accent.
 */
export const CRETACEOUS_FIRE_INK = {
  charcoal: 0x151412,
  // Red cedar hues at the old inks' reflectances. The same tile
  // paints the trunk and the distant tree. Only the bark uses these.
  barkShadow: 0x1b120d,
  basaltBark: 0x2f2015,
  darkWood: 0x3d2b1a,
  mossBark: 0x40301e,
  barkRim: 0x655135,
  deepShadow: 0x10130c,
  // Species 1 (Umbrella-canopy prehistoric tree): deep dark olive with warm sunlit olive-gold tips.
  deepPine: 0x192112,
  midPine: 0x2c391c,
  brightPine: 0x445428,
  sunEmerald: 0x6f7c3b,
  // Species 2 (Volcanic palm / tree-fern): lush dark prehistoric moss with warm amber-olive veins and aged rust touch.
  deepTeal: 0x162413,
  midTeal: 0x28401e,
  vividTeal: 0x3f5d2a,
  sunTeal: 0x72863d,
  agedRust: 0x6e4e24,
  // Species 3 (Broad low volcanic palm / cycad): deep shadowy forest-sage green with sunlit golden-olive tips.
  deepCycad: 0x142218,
  midCycad: 0x243b25,
  brightCycad: 0x3b5733,
  aquaTip: 0x687b46,
  veinCyan: 0x867e3e,
  rachisDark: 0x2a2417,
  rachisLight: 0x544a2a,
  // Species 4 (Rare nocturnal rosette): dark slate-teal by day, turquoise bioluminescent glow after dusk.
  bioBase: 0x122424,
  bioMid: 0x1c4a49,
  bioGlow: 0x6cd8d2,
  coneDark: 0x241a16,
  coneCoral: 0x8c3a24,
  coneEmber: 0xc96628,
  coneGold: 0xe8a848,
} as const

export const CRETACEOUS_FIRE_LIGHT = {
  /** Warm golden-amber sunlit leaf transmission by day (Artboard B rim light). */
  transmission: [0.88, 0.78, 0.30] as const,
  /** Cool turquoise-cyan reserved strictly for night bioluminescence. */
  bioCyan: [0.18, 0.94, 0.96] as const,
  /** Warm glowing volcanic amber cones and branch tips after dusk (#1700 Round 3). */
  warmCone: [1.06, 0.50, 0.17] as const,
  canopy: 0.56,
} as const

const ink = Object.fromEntries(Object.entries(CRETACEOUS_FIRE_INK).map(([name, hex]) =>
  [name, '#' + hex.toString(16).padStart(6, '0')])) as Record<keyof typeof CRETACEOUS_FIRE_INK, string>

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
  function stroke(x: number, y: number, u: number, v: number, a: number, b: number, color: string, width: number) {
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.quadraticCurveTo(u, v, a, b)
    ctx.strokeStyle = color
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
          const aged = (fern || k === tile.cycad) && i < Math.round(n * 0.22) && rand() < 0.55
          g.addColorStop(0, pine ? ink.deepPine : fern ? ink.deepTeal : ink.deepCycad)
          g.addColorStop(0.28, pine ? ink.midPine : fern ? ink.midTeal : ink.midCycad)
          g.addColorStop(0.76, aged ? ink.agedRust : pine ? ink.brightPine : fern ? ink.vividTeal : ink.brightCycad)
          g.addColorStop(1, aged ? ink.veinCyan : pine ? ink.sunEmerald : fern ? ink.sunTeal : ink.aquaTip)
          ctx.fillStyle = g
          ctx.beginPath()
          ctx.moveTo(-5, 0)
          ctx.bezierCurveTo(length * 0.24, -w - rise * 0.5, length * 0.72, -rise - w * 0.75, length, -rise)
          ctx.bezierCurveTo(length * 0.81, -rise + w, length * 0.38, w - rise * 0.31, -5, 5)
          ctx.fill()
          stroke(0, 1, length * 0.43, -rise * 0.79, length, -rise, ink.veinCyan, pine ? 3 : 1.8)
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
              (pine ? ink.sunEmerald : ink.aquaTip) + '7d',
              1.2,
            )
            stroke(
              f * length,
              v,
              (f + 0.05) * length,
              v + w * 0.44,
              (f + 0.09) * length,
              v + w * 0.55,
              ink.deepShadow + '66',
              1.5,
            )
          }
          ctx.restore()
        }
      stroke(256, 514, 254, 162, 256, 7, ink.rachisDark, pine ? 27 : 13)
      stroke(253, 514, 252, 162, 255, 7, ink.rachisLight, pine ? 9 : 5)
    })
  // Flatten the Hero's secondary fans into a whole frond for distant tiers.
  paint(tile.plume, () => {
    stroke(256, 514, 256, 246, 256, 8, ink.rachisLight, 9)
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
          ? [ink.deepShadow, ink.bioBase, ink.bioMid, ink.brightCycad, ink.bioGlow]
          : k === tile.scale
            ? [ink.coneDark, ink.coneCoral, ink.coneEmber, ink.coneGold]
            : k === tile.bark
              ? [ink.barkShadow, ink.basaltBark, ink.mossBark]
              : [ink.deepShadow, ink.bioBase, ink.bioMid]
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
            ctx.fillStyle = [ink.basaltBark, ink.barkShadow, ink.darkWood, ink.mossBark][Math.floor(rand() * 4)]
            ctx.fill()
            ctx.strokeStyle = ink.barkShadow
            ctx.lineWidth = 5
            ctx.stroke()
            stroke(x, y, x + 12, y - 19, x + 23, y - 31, ink.barkRim, 3)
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
          rand() < 0.5 ? (k === tile.scale ? ink.coneGold : ink.aquaTip) + '1e' : ink.charcoal + '25',
          rand() * 2,
        )
      }
      if (k === tile.petal) {
        for (const s of [-1, 1]) {
          for (let i = 0; i < 16; i++) {
            const y = 600 - i * 33
            stroke(256, y, 256 + s * 138, y - 52, 256 + s * 247, y - 218, ink.bioGlow + '87', 2)
            stroke(256, y + 6, 256 + s * 138, y - 46, 256 + s * 247, y - 212, ink.deepShadow + '80', 4)
          }
          stroke(256 + s * 247, 512, 256 + s * 248, 252, 256 + s * 245, 0, ink.veinCyan, 15)
        }
        stroke(256, 512, 256, 246, 256, 0, ink.bioGlow, 6)
      }
    })
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
  for (let i = 0; i < data.data.length; i += 4) {
    const grain = (rand() - 0.5) * 20
    for (let j = 0; j < 3; j++) data.data[i + j] += grain
  }
  return paintedTexture(data)
}

const BIO_CYAN_LIGHT = vec3(...CRETACEOUS_FIRE_LIGHT.bioCyan).mul(CRETACEOUS_FIRE_LIGHT.canopy)
const WARM_CONE_LIGHT = vec3(...CRETACEOUS_FIRE_LIGHT.warmCone).mul(CRETACEOUS_FIRE_LIGHT.canopy)
/** How bright bioluminescent spore tips are on umbrella-tree branches at dusk and night (#1700 Round 3). */
const SPORE_TIP = 3.85
/** How much of its glow a warm cone or bioluminescent blossom gives, by its paint. */
const hotPaint = (peak: T.Node<'float'>) => peak.mul(0.8).add(0.2)
/** Blend between warm volcanic cone glow and cool Cretaceous turquoise bioluminescence from local paint hue. */
const glowTint = (colour: T.Node<'vec3'>) =>
  mix(WARM_CONE_LIGHT, BIO_CYAN_LIGHT, smoothstep(float(0.008), float(0.045), colour.b.sub(colour.r)))
/** The heat, and the strength of a branch end's spores, that a night's exposure shows about half as bright as it can. */
const HALF_BRIGHT = { heat: 0.14, embers: 1 }
/**
 * What the bake of the flat pictures writes for a plant's own light: the conifer's night spore tips, or the glow of the
 * tree fern's spire and curls and of the cycad's cone, by its paint. No plant has both, so one channel holds them.
 */
export const bakedLights = (map: T.Texture) => {
  const sample = texture(map, uv())
  const warmth = attribute('leafWarmth', 'vec2').y, shown = (light: T.Node<'float'>, half: number) => light.div(light.add(half))
  return shown(warmth.negate().clamp(0, 1), HALF_BRIGHT.embers).add(shown(warmth.max(0).mul(hotPaint(max(sample.r, sample.b))), HALF_BRIGHT.heat))
}

/** Biome ground-bounce tint share for Fire vegetation at night (#1317, tuned for Cretaceous foliage #1700). */
export const FIRE_FLORA_NIGHT_BOUNCE = 0.42

export function fireSurface(map: T.Texture, mobile: boolean, sun: T.Vector3) {
  const dusk = uniform(0)
  const material = new BarkMaterial({
    name: 'Fire plants',
    side: T.DoubleSide,
    map,
    vertexColors: true,
    roughness: 0.66,
    alphaTest: 0.5,
    alphaToCoverage: true,
  })
  material.userData.foliage = true
  // Pack leaf, warmth and lodFade with BarkMaterial's footSky in one pixel input (16-input WebGPU cap, #1015, #1067).
  const leafWarmth = attribute('leafWarmth', 'vec2')
  const carried = material.sharedInput(vec3(leafWarmth, attribute('lodFade', 'float')))
  const leaf = carried.x, warmth = carried.y
  // Blend volcanic soil onto trunks (like Desert/Mire/Tropic/Glacial, #1117) and bring both
  // trunks and fronds into coherent Fire night lighting with balanced ground bounce (#1317).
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
  // Daylight coming through a chlorophyll leaf: luminous emerald-jade transmission that fades out after dusk.
  const light = through
    .mul(0.48)
    .add(rim.mul(0.16))
    .add(0.04)
    .mul(smoothstep(-0.06, 0, toSun.y))
  const scatter = (colour: T.Node<'vec3'>, leafy: T.Node<'float'>) =>
    colour.mul(vec3(...CRETACEOUS_FIRE_LIGHT.transmission)).mul(leafy).mul(light)
  // Warmth above zero pulses gently on warm volcanic cones and night-bioluminescent rosettes.
  const burn = pulse.mul(dusk.mul(2.85).add(0.45))
  const heat = warmth.max(0).mul(burn).mul(hotPaint(max(tex.r, tex.b)))
  // Below zero it is a night-only amber + turquoise bioluminescent sparkle at umbrella branch tips (#1700 Round 3).
  const rib = smoothstep(0.02, 0.09, uv().x.mul(4).fract().sub(0.5).abs())
  const tipLuma = max(tex.g, tex.b)
  const tips = tipLuma.pow(2.4)
  const share = smoothstep(8, 32, toEye.length()).mul(0.16).add(0.09)
  const points = warmth
    .negate()
    .max(0)
    .mul(rib)
    .mul(tips.add(tipLuma.mul(share)))
    .mul(dusk)
    .mul(SPORE_TIP)
  const tipHue = sin(positionWorld.x.mul(0.37).add(positionWorld.z.mul(0.29))).mul(0.5).add(0.5)
  const tipColor = mix(WARM_CONE_LIGHT, BIO_CYAN_LIGHT, tipHue)
  material.emissiveNode = scatter(tex.rgb, leaf).add(glowTint(tex.rgb).mul(heat)).add(tipColor.mul(points))
  material.maskNode = lodDitherKeep(carried.z)
  // A leaf's own normal, on both of its sides, as the flat picture has it.
  material.normalNode = mobile ? normalViewGeometry : bumpMap(tex.g, float(0.42), normalViewGeometry)
  // The flat picture's own light (bakedLights), matched to the 3D shapes across the LOD hand-over (issue 1015).
  const embers = dusk.mul(mobile ? 0.36 : 0.24), flatBurn = burn.mul(0.75)
  const flatLight = (lights: T.Node<'float'>, colour: T.Node<'vec3'>, leafy: T.Node<'float'>, kind: T.Node<'float'>) => {
    const hot = kind.greaterThan(0.5), shown = lights.clamp(0, 0.95), l = shown.div(shown.oneMinus())
    const tint = hot.select(glowTint(colour), BIO_CYAN_LIGHT)
    return scatter(colour, leafy).add(tint.mul(l.mul(hot.select(flatBurn.mul(HALF_BRIGHT.heat), embers.mul(HALF_BRIGHT.embers)))))
  }
  return { material, clock, dusk, leaf, wood, flatLight }
}
