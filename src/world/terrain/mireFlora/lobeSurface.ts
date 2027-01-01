import { windPosition } from '../plantWind'
import * as T from 'three/webgpu'
import { attribute, float, mix, smoothstep, texture, vec3 } from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { MIRE_LOOK } from '../../water/mireGlow'
import { BarkMaterial } from '../barkGround'
import { rootInGround } from '../vegBlend'
import type { surface } from './surface'

/** The cup, seed and wood share the grove's painted vessels and clock. `masked` as in `surface`. */
export function lobeSurface(atlas: T.Texture, { daylight }: ReturnType<typeof surface>, masked = false) {
  const material = new BarkMaterial()
  material.name = 'Mire rain cups'
  material.userData.foliage = true
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const skin = attribute<'vec4'>('tissue', 'vec4'), pigment = attribute<'vec3'>('pigment', 'vec3')
  const wood = skin.z.oneMinus().max(0), seed = skin.z.sub(1).max(0)
  const blade = wood.add(seed).oneMinus()
  // Cups are separate instances on rigid forks. Pin the attachment and leave the wood
  // and seed in place so a moving rim cannot detach from its support.
  material.positionNode = windPosition(undefined, blade, skin.y.mul(blade))
  const map = texture(atlas, skin.xy)
  const fibre = map.b.sub(.5)
  const bowl = smoothstep(1.1, 1.9, skin.w)
  const top = skin.w.sub(bowl.mul(2))
  const vein = map.r.mul(blade).mul(top.mul(.68).add(.32))

  material.bark(wood, MIRE_LOOK, daylight.oneMinus(), { upright: wood.mul(.45).add(.55) })
  material.colorNode = pigment.mul(fibre.mul(wood.mul(skin.w.oneMinus()).mul(.86).add(blade.mul(.1))).add(1))
    .add(vec3(.19, .23, .08).mul(vein))
  // Wood is as rough as the soil it stands in.
  material.roughnessNode = float(.48).add(wood.mul(.42)).sub(vein.mul(.14))
  // The atlas paints the midrib between .496 and .504. Light only a
  // stretch of that line, without picking up the adjoining side veins.
  const segment = attribute<'float'>('veinCentre', 'float')
  const centre = segment.sub(bowl.mul(segment.sub(.29).mul(.67)))
  const along = skin.y.sub(centre).abs(), across = skin.x.sub(.5).abs()
  const fade = smoothstep(.085, .22, along).oneMinus()
  const threads = fade.mul(map.r).mul(blade).mul(smoothstep(.004, .009, across).oneMinus())
  // Only the thin tissue next to the seed transmits its light.
  const heel = smoothstep(.05, .51, skin.y.add(across.mul(.73))).oneMinus()
  const under = smoothstep(.21, .54, skin.y.add(across.mul(.31))).oneMinus()
  const pad = mix(under.mul(.22), heel.mul(.18), top)
  const spill = blade.mul(mix(pad, heel.mul(top.mul(.29).add(.15)), bowl))
  material.emissiveNode = vec3(1, .29, .06).mul(seed.mul(skin.w).mul(1.55).add(spill))
    .add(pigment.mul(threads).mul(1.95)).mul(daylight.oneMinus())
  // Beside the foot's share of the sky, in one input, as in `surface`.
  if (masked) material.maskNode = lodDitherKeep(material.sharedInput(vec3(attribute<'float'>('lodFade', 'float'), 0, 0)).x)
  // On wood `segment` is no vein but how high the ground's colour climbs (lobeGrove.ts).
  // The root spreads out flat over the soil. A cup is a mesh of its own that starts at height 0 too, and never takes the ground.
  rootInGround(material, { layers: { shore: true }, wood, takes: skin.z.lessThan(.5), skirt: true, climbs: segment })
  applyCurve(material, 'instance')
  return material
}
