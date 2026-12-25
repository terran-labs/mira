/** Night marks in the whale's rest frame, in metres. The same coat and
 * seed serve all three shapes. The half of the map on the hands
 * uses distance out from the spine instead of height up the flank. */
import * as THREE from 'three/webgpu'
import {
  diffuseColor, mix, normalView, normalWorld, positionGeometry, positionView, positionViewDirection,
  select, smoothstep, texture, uniform, uv, vec2, vec3,
} from 'three/tsl'
import { tropicWhaleGlow, tropicWhaleGlowBreath } from '../../../../../shared/faunaParams'
import { skipInNormalsPrePass } from '../../../../core/prePassSkip'
import { deferTextureDispose } from '../../../../core/textureLifecycle'
import { randomStream, smooth } from '../../worldFauna/sculpt'
import { strokePhase } from '../swimBody'

export type WhaleAge = 'calf' | 'adult'
const width = 1024, half = 128
const flank = 3.5, hand = 5.2, shoulder = 3.4, lower = 1.65
const { min, max, exp, cos } = Math

export function whaleMask(seed: number, age: WhaleAge) {
  const pixels = new Uint8Array(width * half * 2)
  const random = randomStream(seed)
  const vary = (amount: number) => (random() * 2 - 1) * amount

  // Draw only within each mark's halo. Leave a dark margin on both
  // sides of the join so the mip levels cannot light the shoulder.
  function dab(x: number, y: number, radius: number, value: number, fin = false) {
    const sx = width / 28, sy = half / (fin ? hand : flank)
    const u = (x + 14) * sx - .5
    const v = (fin ? (y - shoulder) : y + lower) * sy - .5
    const rx = radius * sx, ry = radius * sy
    for (let j = max(2, Math.ceil(v - 5 * ry)); j <= min(half - 3, v + 5 * ry); j++) {
      const dy = ((j - v) / ry) ** 2
      for (let i = max(1, Math.ceil(u - 5 * rx)); i <= min(width - 2, u + 5 * rx); i++) {
        const d = dy + ((i - u) / rx) ** 2
        const light = .84 * exp(-d) + .13 * exp(-.24 * d) + .03 * exp(-.09 * d)
        const index = (j + (fin ? half : 0)) * width + i
        pixels[index] = max(pixels[index], Math.round(255 * light * value))
      }
    }
  }

  // The brow and one hand always show a family resemblance. A second
  // stream chooses the dark gaps independently of each group's fine marks.
  const choose = randomStream(Math.imul(seed, 0x779b43))
  const calf = age === 'calf'
  function group(x: number, y: number, step: number, slope: number, count: number, size: number, scatter: number, fin = false) {
    const main = 1 + Math.floor(random() * (count - 2))
    for (let i = 0; i < count; i++) {
      const a = x - step * (i + vary(.38))
      const b = y + i * slope + vary(scatter)
      const weight = i === main ? 1 : .18 + .53 * random() ** 2
      // Let the brightest points come in first. All ages consume the
      // same draws so no star moves as a calf grows.
      if (calf && i !== main && i !== main - 1) continue
      dab(a, b, size * (.29 + .71 * weight), weight * (calf ? .43 : 1), fin)
      if (!calf && i === main && x >= -9) dab(a + .17, b + .23, size * .34, .23, fin)
    }
  }
  group(11.58, .57, .32, .085, 6, .071, .26)
  if (choose() < .68) group(8.84, .54, .27, -.11, 4, .06, .25)
  const gap = Math.floor(choose() * 4)
  if (gap !== 0) group(6.3, .7, .34, -.058, 6, .112, .46)
  if (gap !== 1) group(2.3, -.33, .39, .1, 8, .113, .46)
  if (gap !== 2) group(-1.25, .28, .35, -.106, 5, .087, .35)
  if (gap !== 3) group(-4, .55, .38, -.088, 6, .093, .28)
  group(-9.41, .21, .32, -.04, 4, .056, .1)
  group(4.82, 4.55, .31, .25, 5, .096, .12, true)
  if (choose() < .63) group(1.22, 6.94, .31, .18, 4, .071, .12, true)

  const mask = new THREE.DataTexture(pixels, width, 2 * half, THREE.RedFormat)
  mask.magFilter = THREE.LinearFilter
  mask.minFilter = THREE.LinearMipmapLinearFilter
  mask.generateMipmaps = true
  mask.needsUpdate = true
  return mask
}

// Same dusk interval as the reef lights. The stand supplies its sky
// directly because the rising whale looks out of the water.
export function whaleIntensity(seconds: number, daylight: number, offset: number) {
  const tide = 1 - tropicWhaleGlowBreath.value * (.5 - .5 * cos(strokePhase(seconds, 1 / 16, offset)))
  return tropicWhaleGlow.value * (1 - smooth(daylight, .08, .65)) * tide
}

/** Attach once to the whale's own coat, before building its batch. */
export function whaleLight(coat: THREE.MeshStandardNodeMaterial, gloss: THREE.MeshStandardNodeMaterial, seed: number, age: WhaleAge) {
  const mask = whaleMask(seed, age)
  coat.addEventListener('dispose', () => deferTextureDispose(mask))
  const p = positionGeometry, z = p.z.abs()
  const v = select(z.greaterThan(shoulder),
    z.sub(shoulder).div(2 * hand).add(.5),
    p.y.add(lower).div(2 * flank).clamp(0, .5))
  const ink = texture(mask, vec2(p.x.add(14).div(28), v)).r
  // Rigid eye and vent vertices are in their own local frame, close to z=0.
  const light = uniform(0)
  const night = uniform(0)
  const moon = uniform(new THREE.Vector3(0, 1, 0))
  const direct = normalWorld.dot(moon).clamp()
  const horizon = normalWorld.y.mul(.5).add(.5)
  const rim = normalView.dot(positionViewDirection).abs().oneMinus().clamp().pow(3)
  // Use the posed normal for the long reflections down the wet cheek.
  // Keep sky fill in the colour of the skin, including the throat folds.
  const sky = diffuseColor.rgb.mul(vec3(.077, .117, .17))
    .mul(horizon.add(.44).add(direct.mul(.63)))
  const stripe = smoothstep(.08, .7, normalView.x.abs()).mul(smoothstep(.7, 1, normalView.x.abs()).oneMinus())
  const sheen = vec3(.038, .067, .095).mul(rim.add(stripe.mul(.32))).mul(horizon.add(direct))
  const fill = sky.add(sheen).mul(night).mul(smoothstep(.31, .48, p.length()))
  // The eye joins the coat at middle distance. Its two reflection masks
  // follow the iris through that switch and fold under the lid in a blink.
  const reflected = vec3(.39, .53, .68).mul(uv().x).mul(night).mul(direct.mul(.45).add(.63))
    .add(vec3(.16, .067, .021).mul(uv().y).mul(light))
  // Keep the established distant brightness. At arm's length suppress
  // the last few quantised mask values before they can outline the glow.
  const point = ink.mul(ink.mul(ink).mul(.88).add(.12)).mul(smoothstep(.012, .12, ink))
  const radiance = mix(point, ink, smoothstep(10, 36, positionView.length()))
  const stars = vec3(1, .75, .37).mul(light).mul(radiance).mul(smoothstep(.33, .43, z))
  gloss.emissiveNode = skipInNormalsPrePass(reflected, vec3(0))
  coat.emissiveNode = skipInNormalsPrePass(stars.add(reflected).add(fill), vec3(0))
  const offset = randomStream(Math.imul(seed, 0x779b43))()
  return (seconds: number, daylight: number, target?: THREE.Vector3) => {
    light.value = whaleIntensity(seconds, daylight, offset)
    night.value = 1 - smooth(daylight, .08, .65)
    if (target) moon.value.copy(target)
  }
}
