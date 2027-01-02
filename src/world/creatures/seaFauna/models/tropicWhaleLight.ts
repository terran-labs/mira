/** Night marks in the whale's rest frame, in metres. The same coat and
 * seed serve all three shapes. The half of the map on the hands
 * uses distance out from the spine instead of height up the flank. */
import * as THREE from 'three/webgpu'
import {
  atan, cameraPosition, cos as cosine, diffuseColor, float, materialColor, mix, normalView, normalWorld, positionGeometry, positionView, positionViewDirection, positionWorld,
  select, sin, smoothstep, texture, uniform, uv, vec2, vec3,
} from 'three/tsl'
import { tropicWhaleGlow, tropicWhaleGlowBreath } from '../../../../../shared/faunaParams'
import { skipInNormalsPrePass } from '../../../../core/prePassSkip'
import { deferTextureDispose } from '../../../../core/textureLifecycle'
import { lampsAsPainted } from '../../../../vehicles/effects/lampDarkGround'
import { liquidDaylightNode } from '../../../water/daylight'
import { randomStream, smooth } from '../../worldFauna/sculpt'
import { strokePhase } from '../swimBody'
import { makeSeaDermal, SEA_SKIN_ROUGHNESS } from '../skin'
import { CROWN, eye } from './tropicWhaleSkin'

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
  song?: THREE.Node<'float'>
  height: THREE.Node<'float'>
  runoff: THREE.Node<'float'>
  sun: THREE.Node<'vec3'>
}

/** Attach once to the whale's own coat, before building its batch. */
export function whaleLight(coat: THREE.MeshStandardNodeMaterial, gloss: THREE.MeshStandardNodeMaterial,
  seed: number, age: WhaleAge, mobile: boolean, water?: WhaleWater) {
  const mask = whaleMask(seed, age)
  coat.addEventListener('dispose', () => deferTextureDispose(mask))
  const p = positionGeometry, z = p.z.abs()
  const v = select(z.greaterThan(shoulder),
    z.sub(shoulder).div(2 * hand).add(.5),
    p.y.add(lower).div(2 * flank).clamp(0, .5))
  const ink = texture(mask, vec2(p.x.add(14).div(28), v)).r
  // The slits narrow towards the nose. They are part of the same
  // continuous surface as the stripe, so no separate rim catches light.
  const aperture = uniform(.005)
  const runVent = p.x.sub(CROWN)
  const slot = vec2(runVent.div(.25), z.sub(.225).add(runVent.mul(.31)).div(aperture))
  const slit = smoothstep(.55, 1.14, slot.dot(slot)).oneMinus().mul(smoothstep(1.6, 2, p.y))
  const hide = slit.mul(.96).oneMinus()
  // Rigid eye vertices are in their own local frame, close to z=0.
  const light = uniform(0)
  const night = uniform(0)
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

  // A metre of slow undulation, a handspan of broken colour and finer
  // grain only at arm's length. The eye assemblies use local coordinates.
  const body = smoothstep(.34, .66, p.length())
  // At grazing light the shortest normal variations on the pale throat
  // catch the key in little dashes. Let the pleats carry its relief.
  const throat = smoothstep(.15, .8, p.y.negate())
  const jawRelief = smoothstep(.15, .61, p.y.negate())
    .mul(smoothstep(-3.4, 1.3, p.x)).mul(smoothstep(2.94, 3.36, z).oneMinus())
  const hideDetail = body.mul(jawRelief.oneMinus())
  const dermal = makeSeaDermal(mobile, {
    hideFreq: .24, grainFreq: .39, hideBump: .085, grainBump: .018, mask: hideDetail,
  })
  coat.normalNode = dermal.normal
  const warp = dermal.mottle, grain = dermal.leather
  const near = smoothstep(31, 52, distance).oneMinus().mul(body)
  // Each cheek has a tapered old scrape behind the eye. A shorter,
  // partly healed mark crosses the shoulder. Keep the star centres clear.
  const run = p.x.sub(8.63)
  const trace = p.y.sub(.48).add(run.mul(.23)).add(warp.mul(.084)).add(grain.mul(.025))
  const shoulderX = uniform(3.6 + 1.7 * randomStream(seed)())
  const healed = p.x.sub(shoulderX).sub(p.y.mul(.65)).add(warp.mul(.12)).add(p.z.mul(.18))
  const weathered = uniform(age === 'calf' ? .08 : 1)
  // A fine cut on one side, a longer return to the unmarked skin on the other.
  const seam = (line: THREE.Node<'float'>) => smoothstep(-.012, .001, line)
    .mul(smoothstep(.003, .044, line).oneMinus())
  const scar = seam(trace)
    .mul(smoothstep(.28, 1.48, run.abs()).oneMinus())
    .add(seam(healed)
      .mul(smoothstep(.09, .91, p.y.sub(.85).abs()).oneMinus()).mul(.7))
    .mul(smoothstep(1.28, 2.1, z)).mul(near).mul(weathered).mul(ink.oneMinus())
  const down = p.y.negate().max(.01)
  // The throat's sculpted meridians cast a soft shadow. Retire it
  // sooner on the calf, whose pleats are a quarter of the width.
  const angle = atan(z.mul(.86), down)
  const phase = angle.mul(42)
  const lengthScale = uniform(age === 'calf' ? .25 : 1)
  const metres = distance.div(lengthScale)
  const resolved = smoothstep(32, 48, metres).oneMinus()
  const valley = cosine(phase).mul(.5).add(.5)
  const chin = smoothstep(.48, 1.04, down).mul(smoothstep(1.03, 1.17, angle).oneMinus())
    .mul(smoothstep(-3.4, 1.3, p.x)).mul(smoothstep(12.6, 13.76, p.x).oneMinus())
    .mul(smoothstep(2.81, 3.1, z).oneMinus())
  // Daylight reaches the lower slope of each pleat. Return some of its
  // own colour there, over a broader area than the dark groove.
  const hollow = valley.pow(2).mul(.26).add(valley.pow(6).mul(.58))
  const lowerSlope = cosine(phase.add(1.55)).mul(.5).add(.5).pow(2)
  const daylight = hollow.mul(2 / 3).sub(lowerSlope.mul(.05))
  const shadow = chin.mul(resolved).mul(mix(daylight, hollow, night))
  // Two soft folds trailing away from the eye. Vary their spacing
  // and let the lower one disappear into the pale throat first.
  const cheek = smoothstep(4.8, 8, p.x).mul(smoothstep(8.7, 9.54, p.x).oneMinus())
    .mul(smoothstep(1.26, 2.06, z)).mul(near)
  const crease = p.y.add(.14).add(run.mul(.1)).add(warp.mul(.076)).add(grain.mul(.05))
  const folds = seam(crease)
    .add(seam(crease.add(.29).sub(run.mul(.055))).mul(.58))
    .mul(cheek)
  // Shift each line inside its own strip, fading out before either edge.
  // Interrupt it with the grain and keep the skin round the eye smooth.
  const strip = crease.add(dermal.grain.mul(.011)).mul(24)
  const index = strip.floor()
  const centreLine = index.mul(.381966).fract().mul(.54).add(.23)
  const fibres = strip.fract().sub(centreLine).abs()
  const broken = dermal.grain.add(index.mul(.7236).fract().mul(.72)).add(grain.mul(.24))
  const fromEye = p.xy.sub(vec2(eye.x, eye.y)).length()
  const lines = smoothstep(.012, .19, fibres).oneMinus().mul(smoothstep(.11, .79, broken))
    .mul(smoothstep(.21, .53, fromEye))
    .mul(smoothstep(1.9, 3.6, metres).oneMinus()).mul(smoothstep(1.4, 2.1, z))
  const detail = grain.mul(.13).add(dermal.grain.mul(.024)).sub(lines.mul(.17))
    .mul(near).mul(hideDetail).sub(shadow).sub(folds.mul(.32)).add(1)
  // The level of the live swell sweeps the narrow reflections across the
  // curved cheek. The last hand's breadth above it carries a wet film.
  const turn = normalView.x.add(warp.mul(.056)).add(sin(air.mul(1.62).add(p.y.mul(3))).mul(.023))
  const fold = smoothstep(0, .32, turn.add(.54).abs()).oneMinus()
  const rim = normalView.dot(positionViewDirection).abs().oneMinus().clamp().pow(5)
  const brow = smoothstep(.12, .62, p.y)
  const sheen = rim.mul(.5).add(fold.mul(brow).mul(.21)).mul(skyward.add(direct).add(.14))
  const wet = vec3(.009, .017, .024).mul(sheen.add(contact.mul(.55).mul(close.oneMinus())))
  // Follow the two sculpted rolls of the lip with a soft 8 cm shadow.
  // It spans several phone pixels, even when the deepest fold is edge-on.
  const jaw = p.y.add(.76).sub(smoothstep(9.22, 14, p.x).oneMinus().mul(.165))
    .sub(smoothstep(9.26, 10.48, p.x).oneMinus().mul(.065))
  const mouth = smoothstep(.012, .058, jaw.abs()).oneMinus().mul(smoothstep(9.25, 9.54, p.x))
  const marks = vec3(.007, .01, .012).mul(scar)
    .add(vec3(.004, .008, .011).mul(grain.mul(.31).add(.31)).mul(near).mul(hideDetail))
  const film = contact.mul(.53).add(mouth.mul(.76)).mul(close).oneMinus().max(.15)
  let fill = bounce.add(wet).add(marks).mul(detail).mul(film).mul(night)
    .mul(smoothstep(.31, .48, p.length())).mul(smoothstep(-.14, .02, air))
  // Like the other sea mammals, keep a satin surface between wet patches.
  const base = mix(materialColor.rgb, dermal.color, hideDetail)
  const roughness = mix(dermal.roughness, float(SEA_SKIN_ROUGHNESS), jawRelief)
  let albedo = base
  coat.roughnessNode = roughness
  if (water) {
    // At water level the horizontal foam is nearly edge on. A broken
    // meniscus catches light on the skin just above that same wave.
    const surface = positionWorld.y.sub(air)
    const slope = normalWorld.y.abs().oneMinus()
    const wash = sin(surface.mul(3.7).add(warp).add(p.y.mul(1.28)).add(z.mul(.75)))
    const width = slope.mul(.021).add(wash.mul(.011)).add(.023)
    const filmEdge = smoothstep(0, 1, air.sub(width.mul(.72)).abs().div(width)).oneMinus()
    const edgeLight = smoothstep(-.29, .84, wash).mul(.66).add(.09)
    const reflection = vec3(.012, .022, .029).mul(filmEdge).mul(edgeLight).mul(close)
    // Shore foam measures depth to the bed. Here the swell meets the
    // hide in deep water. Keep the film at least a pixel wide on a phone.
    const day = smoothstep(-.02, .1, water.sun.y)
    const spread = air.fwidth().min(.12).add(width.mul(1.6))
    const lip = smoothstep(0, 1, air.sub(width.mul(.45)).abs().div(spread)).oneMinus()
    const froth = vec3(.29, .38, .43).mul(lip).mul(edgeLight.add(.19)).mul(day)

    // The paired markings break up in the mottling behind the vents.
    const sunlit = night.oneMinus().mul(smoothstep(0, .12, air)).mul(smoothstep(.9, 1.6, p.y))
    const crest = smoothstep(0, 1.5, runVent.abs()).oneMinus()
    const stripe = z.sub(1.02).add(p.x.mul(.041)).add(warp.mul(.075)).add(crest.mul(.23))
    const patch = grain.mul(.55).add(warp.mul(.45))
    const marking = smoothstep(.01, .34, stripe.add(grain.mul(.11)).abs()).oneMinus()
      .mul(smoothstep(-.52, .65, patch))
    // A narrow match on the vertical component painted a bright band
    // across the back even without an environment map. Follow the whole
    // reflection vector and let broad changes in roughness break it up.
    const cut = smoothstep(-.6, .8, grain).mul(near)
    const view = cameraPosition.sub(positionWorld).normalize()
    const sky = view.add(water.sun).add(vec3(0, water.sun.y.min(0).negate().add(1.6), 0)).normalize()
    const bright = normalWorld.dot(water.sun).clamp()
    const gleam = normalWorld.dot(sky).clamp().pow(8).mul(bright)
      .mul(smoothstep(.05, .6, normalWorld.dot(view))).mul(cut.mul(.54).oneMinus())
    const blue = vec3(.008, .017, .036).mul(patch.mul(.53).add(1))
    const slate = blue.add(vec3(.021, .032, .038).mul(marking)).add(vec3(.027, .036, .045).mul(gleam))
    // The water beside her reflects the horizon at a grazing angle and
    // goes dark from above. Fade the film with the sea's scattered light.
    // Only the wet curve along the ridge catches the last pink of the sky.
    const horizon = view.y.clamp().oneMinus().pow(5)
    const ridge = smoothstep(.965, 1, normalWorld.y.add(patch.mul(.012))).mul(cut.mul(.65).oneMinus())
    const twilight = blue.mul(horizon.mul(6).add(1))
      .add(vec3(.095, .034, .029).mul(ridge)).mul(liquidDaylightNode)
    const back = mix(twilight, slate, day).mul(sunlit)
    fill = fill.add(reflection).add(froth).add(back)
    const tracks = grain.add(dermal.grain.mul(.18)).mul(jawRelief.oneMinus())
    const front = water.runoff.mul(1.5).sub(p.x.sub(8).mul(.085)).add(tracks.mul(.12))
    const sheet = smoothstep(.04, .92, front).mul(water.runoff)
    const damp = mix(float(1), sheet.mul(.42).add(.48), smoothstep(.025, .22, air))
    const above = night.mul(smoothstep(-.04, .06, air))
    // The wet throat faces the water. Keep it subdued through dusk
    // as the world light falls, including on the middle coat.
    const shade = film.mul(throat.mul(.66).oneMinus())
      .mul(mix(float(.35), float(1), night))
    albedo = base.mul(mix(float(1), float(.72), damp)).mul(mix(float(1), shade, above.sqrt()))
    const wetSlate = vec3(.58, .60, .81).mul(patch.mul(.27).add(1).sub(cut.mul(.22)))
    albedo = albedo.mul(mix(vec3(1), wetSlate, day.mul(sunlit)))
    // The lit water is a broad reflector. The pale jaw takes more
    // colour than the crown. Below the water, light falls from above.
    if (water.song) {
      const reach = air.abs().mul(.19).add(1).reciprocal()
      const facing = normalWorld.y.mul(contact.mul(2).sub(1)).mul(.33).add(.54)
      const reflectedSea = albedo.sqrt().mul(vec3(.033, .17, .19))
        .mul(water.song).mul(reach).mul(facing).mul(detail).mul(film)
      fill = fill.add(reflectedSea)
    }
    // Only the film in air reflects a distinct sun. Underwater the
    // flippers and crown take the broad sky light across their surface.
    const wetRoughness = roughness.sub(damp.mul(.047)).add(jawRelief.mul(.045))
    const exposed = mix(wetRoughness, float(SEA_SKIN_ROUGHNESS), above.mul(mouth).max(slit))
    coat.roughnessNode = skipInNormalsPrePass(mix(roughness, exposed, smoothstep(-.12, .08, air)), float(1))
  }
  const healedHide = mix(albedo, vec3(.48, .55, .54), scar.mul(.34))
  coat.colorNode = skipInNormalsPrePass(healedHide.mul(hide).mul(detail), materialColor.rgb)
  // The eye joins the coat at middle distance. Its local coordinates
  // stay with the iris, so a glint never spreads over a whole triangle.
  const spot = p.xy.sub(vec2(-.041, .028))
  const width = mix(float(.019), float(.03), smoothstep(6, 30, distance))
  const glint = smoothstep(0, width.mul(width), spot.dot(spot)).oneMinus()
    .mul(uv().x).mul(smoothstep(.2, .26, p.z)).mul(smoothstep(32, 62, distance).oneMinus())
  // The headlamps lift dark ground. On a pupil that gain washes out the
  // iris. Both materials carry the eye, on opposite sides of the LOD cut.
  lampsAsPainted(gloss)
  lampsAsPainted(coat)
  gloss.roughness = .47
  const reflected = vec3(.47, .58, .64).mul(glint).mul(direct.mul(.37).add(.68))
    .add(vec3(.16, .067, .021).mul(uv().y).mul(light))
  // Keep the established distant brightness. At arm's length suppress
  // the last few quantised mask values before they can outline the glow.
  const point = ink.mul(ink.mul(ink).mul(.77).add(.23)).mul(smoothstep(.012, .12, ink))
  const radiance = mix(point, ink, smoothstep(10, 36, distance))
  // A small point can occupy less than one pixel in the submerged
  // broadside view. Recover the filtered centres without brightening
  // the skin between them, or changing the markings above water.
  const submerged = smoothstep(.24, 1.4, air.negate()).mul(smoothstep(6, 17, distance))
  const centre = ink.mul(5.2).min(1.45).mul(smoothstep(.008, .052, ink))
  const points = mix(radiance, centre, submerged)
  const stars = vec3(1, .75, .37).mul(light).mul(points).mul(smoothstep(.33, .43, z))
  gloss.emissiveNode = skipInNormalsPrePass(reflected, vec3(0))
  coat.emissiveNode = skipInNormalsPrePass(stars.add(reflected).add(fill.mul(hide)), vec3(0))
  const offset = randomStream(Math.imul(seed, 0x779b43))()
  return (seconds: number, daylight: number, target: THREE.Vector3 | undefined, halfWidth: number) => {
    aperture.value = halfWidth
    light.value = whaleIntensity(seconds, daylight, offset)
    night.value = 1 - smooth(daylight, .08, .65)
    if (target) moon.value.copy(target)
  }
}
