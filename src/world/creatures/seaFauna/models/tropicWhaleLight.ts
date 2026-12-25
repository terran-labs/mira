/** Night marks in the whale's rest frame, in metres. The same coat and
 * seed serve all three shapes. The half of the map on the hands
 * uses distance out from the spine instead of height up the flank. */
import * as THREE from 'three/webgpu'
import {
  atan, cos as cosine, diffuseColor, float, materialColor, mix, normalView, normalWorld, positionGeometry, positionView, positionViewDirection,
  select, sin, smoothstep, texture, uniform, uv, vec2, vec3,
} from 'three/tsl'
import { tropicWhaleGlow, tropicWhaleGlowBreath } from '../../../../../shared/faunaParams'
import { skipInNormalsPrePass } from '../../../../core/prePassSkip'
import { deferTextureDispose } from '../../../../core/textureLifecycle'
import { randomStream, smooth } from '../../worldFauna/sculpt'
import { strokePhase } from '../swimBody'
import { SEA_SKIN_ROUGHNESS } from '../skin'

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

export interface WhaleWater {
  height: THREE.Node<'float'>
  runoff: THREE.Node<'float'>
}

/** Attach once to the whale's own coat, before building its batch. */
export function whaleLight(coat: THREE.MeshStandardNodeMaterial, gloss: THREE.MeshStandardNodeMaterial,
  seed: number, age: WhaleAge, water?: WhaleWater) {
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
  const drain = uniform(0)
  const moon = uniform(new THREE.Vector3(0, 1, 0))
  const direct = normalWorld.dot(moon).clamp()
  const skyward = smoothstep(-.38, .86, normalWorld.y)
  const distance = positionView.length()
  const close = smoothstep(10, 15, distance).oneMinus()
  const air = water?.height ?? float(1)
  const contact = smoothstep(.02, .2, air).oneMinus()
  // The pale underside sees mostly water. Limit the bounce there instead
  // of adding the same sky colour to the throat and the upper cheek.
  const exposure = skyward.mul(.52).add(.035).mul(direct.mul(.86).add(.14))
  const bounce = diffuseColor.rgb.min(.26).mul(vec3(.077, .117, .17))
    .mul(exposure).mul(mix(float(.5), float(.33), night))

  // These marks follow the unbent skin, not the water or the camera.
  const warp = sin(p.x.mul(1.41).add(p.y.mul(3.1)).add(sin(z.mul(5.2))))
  const grain = sin(p.x.mul(.92).add(p.y.mul(7.6)).add(warp.mul(1.5))).add(warp).mul(.5)
    .mul(smoothstep(-.37, .2, p.y))
  const trace = p.y.add(p.x.sub(9.1).mul(.24)).sub(.4).add(grain.mul(.014))
  const scar = smoothstep(.003, .021, trace.abs()).oneMinus()
    .add(smoothstep(.002, .014, trace.add(.09).abs()).oneMinus().mul(.54))
    .mul(smoothstep(.06, .45, p.x.sub(9.1).abs()).oneMinus())
  const down = p.y.negate().max(.01)
  const valley = cosine(atan(z, down).mul(16)).mul(.5).add(.5)
  const grooves = smoothstep(.68, 1, down).mul(valley.mul(valley))
  const detail = grain.mul(.085).sub(grooves.mul(.36)).mul(close).add(1)
  // The level of the live swell sweeps the narrow reflections across the
  // curved cheek. The last hand's breadth above it carries a wet film.
  const turn = normalView.x.add(sin(air.mul(1.62).add(p.y.mul(3))).mul(.033))
  const streak = smoothstep(.008, .072, turn.add(.53).abs()).oneMinus()
    .add(smoothstep(.005, .034, turn.add(.64).abs()).oneMinus().mul(.44))
  const rim = normalView.dot(positionViewDirection).abs().oneMinus().clamp().pow(5)
  // A narrow glint selected by the mesh normal alone also lights the
  // return of the lid and every other triangle in the lip. Keep the close
  // reflection on the convex brow. The threads run down the standing
  // animal, where increasing local X points towards its nose.
  const brow = smoothstep(.12, .62, p.y)
  const thread = sin(p.y.mul(46).add(z.mul(11)).add(warp.mul(.9)))
  const flow = sin(p.x.mul(8).add(drain).add(thread).add(p.y.mul(5)))
  const beads = smoothstep(.75, 1, thread).mul(smoothstep(.45, 1, flow))
  const wetBrow = streak.mul(.29).add(beads.mul(.28)).mul(brow)
  const sheen = rim.mul(.5).add(mix(streak, wetBrow, close)).mul(skyward.add(direct).add(.14))
  const wet = vec3(.009, .017, .024).mul(sheen.add(contact.mul(.55).mul(close.oneMinus())))
  // Follow the two sculpted rolls of the lip with a soft 8 cm shadow.
  // It spans several phone pixels, even when the deepest fold is edge-on.
  const jaw = p.y.add(.76).sub(smoothstep(9.22, 14, p.x).oneMinus().mul(.165))
    .sub(smoothstep(9.26, 10.48, p.x).oneMinus().mul(.065))
  const mouth = smoothstep(.012, .058, jaw.abs()).oneMinus().mul(smoothstep(9.25, 9.54, p.x))
  const marks = vec3(.008, .013, .015).mul(scar.mul(.31).add(grain.mul(.024).add(.068))).mul(close)
  const film = contact.mul(.53).add(mouth.mul(.76)).mul(close).oneMinus().max(.15)
  let fill = bounce.mul(detail).add(wet).add(marks).mul(film).mul(night)
    .mul(smoothstep(.31, .48, p.length())).mul(smoothstep(-.14, .02, air))
  if (water) {
    // At water level the horizontal foam is nearly edge on. A broken
    // meniscus catches light on the skin just above that same wave.
    const lace = sin(p.y.mul(11).add(z.mul(8)).add(warp).add(sin(drain)))
    const edge = air.sub(.055).sub(lace.mul(.025))
    const bead = smoothstep(.008, .069, edge.abs()).oneMinus()
      .mul(smoothstep(-.71, .35, lace.add(thread.mul(.57)))).mul(close)
    const reflection = vec3(.052, .097, .124).mul(bead)
    // A raised back shows a pale shoulder stripe in the daylight.
    const sunlit = night.oneMinus().mul(smoothstep(0, .12, air)).mul(smoothstep(.9, 1.6, p.y))
    const stripe = z.sub(1.02).add(p.x.mul(.041)).add(warp.mul(.075))
    const silver = smoothstep(.045, .25, stripe.abs()).oneMinus()
    const glint = smoothstep(.64, .93, normalView.y.add(warp.mul(.033)))
    const back = vec3(.115, .185, .222).mul(silver.mul(.56).add(glint).add(rim.mul(.31))).mul(sunlit)
    fill = fill.add(reflection).add(back)
    const tracks = sin(p.y.mul(36).add(sin(p.y.mul(9).add(p.x.mul(1.6)))).add(p.z.mul(7)))
    const front = water.runoff.mul(1.5).sub(p.x.sub(8).mul(.085)).add(tracks.mul(.12))
    const sheet = smoothstep(.04, .92, front).mul(water.runoff)
    const damp = mix(float(1), sheet.mul(.42).add(.48), smoothstep(.025, .22, air))
    const above = close.mul(night).mul(smoothstep(-.04, .06, air))
    const throat = smoothstep(.15, .8, p.y.negate())
    const shade = film.mul(throat.mul(.38).oneMinus()).mul(detail)
    const albedo = materialColor.rgb.mul(mix(float(1), float(.72), damp)).mul(mix(float(1), shade, above))
    const rough = mix(float(SEA_SKIN_ROUGHNESS), float(.17), damp)
    coat.colorNode = skipInNormalsPrePass(albedo, materialColor.rgb)
    coat.roughnessNode = skipInNormalsPrePass(mix(rough, float(.58), above.mul(mouth)), float(1))
  }
  // The eye joins the coat at middle distance. Its two reflection masks
  // follow the iris through that switch and fold under the lid in a blink.
  const reflected = vec3(.39, .53, .68).mul(uv().x).mul(night).mul(direct.mul(.45).add(.63))
    .add(vec3(.16, .067, .021).mul(uv().y).mul(light))
  // Keep the established distant brightness. At arm's length suppress
  // the last few quantised mask values before they can outline the glow.
  const point = ink.mul(ink.mul(ink).mul(.77).add(.23)).mul(smoothstep(.012, .12, ink))
  const radiance = mix(point, ink, smoothstep(10, 36, distance))
  const stars = vec3(1, .75, .37).mul(light).mul(radiance).mul(smoothstep(.33, .43, z))
  gloss.emissiveNode = skipInNormalsPrePass(reflected, vec3(0))
  coat.emissiveNode = skipInNormalsPrePass(stars.add(reflected).add(fill), vec3(0))
  const offset = randomStream(Math.imul(seed, 0x779b43))()
  return (seconds: number, daylight: number, target?: THREE.Vector3) => {
    light.value = whaleIntensity(seconds, daylight, offset)
    drain.value = strokePhase(seconds, .64, offset)
    night.value = 1 - smooth(daylight, .08, .65)
    if (target) moon.value.copy(target)
  }
}
