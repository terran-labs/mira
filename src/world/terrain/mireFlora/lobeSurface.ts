import * as T from 'three/webgpu'
import {
  Fn, If, attribute, cameraViewMatrix, float, mix, normalViewGeometry,
  positionWorld, smoothstep, texture, varying, vec3, vec4,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { MIRE_LOOK } from '../../water/mireGlow'
import { BarkMaterial } from '../barkGround'
import type { GroundReading } from '../clipmapField'
import type { TerrainMaterial } from '../material'
import type { surface } from './surface'

/** The skirt is the ground itself up to the first of these heights over it, and the plant's own bark from the second, in metres. */
export const FOOT_GROUND = .04
export const FOOT_BARK = .25
/** The ground's fine grit takes this much of its colour on average (material.ts). */
const GRIT = .96

/** The cup, seed and wood share the grove's painted vessels and clock. `masked` as in `surface`. */
export function lobeSurface(atlas: T.Texture, { daylight }: ReturnType<typeof surface>, ground?: TerrainMaterial, masked = false) {
  const material = new BarkMaterial()
  material.name = 'Mire rain cups'
  material.userData.foliage = true
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const skin = attribute<'vec4'>('tissue', 'vec4'), pigment = attribute<'vec3'>('pigment', 'vec3')
  const seat = attribute<'vec3'>('seat', 'vec3')
  const wood = skin.z.oneMinus().max(0), seed = skin.z.sub(1).max(0)
  const blade = wood.add(seed).oneMinus()
  const map = texture(atlas, skin.xy)
  const fibre = map.b.sub(.5)
  const bowl = smoothstep(1.1, 1.9, skin.w)
  const top = skin.w.sub(bowl.mul(2))
  const vein = map.r.mul(blade).mul(top.mul(.68).add(.32))

  // A trunk holds the ground under it as a plane. Read that ground's colour where each point of the
  // wood stands, with the shade of the grass on it, as the terrain paints it. Nothing is read for the blades.
  const climb = vec3(seat.x.negate(), 1, seat.y.negate()).normalize()
  const floor = seat.x.mul(positionWorld.x).add(seat.y.mul(positionWorld.z)).add(seat.z)
  // Beside the colour, how high over the ground the point is.
  const under = varying(Fn(() => {
    const soil = vec3(0).toVar()
    if (ground) If(skin.z.lessThan(.5), () => {
      const at = vec3(positionWorld.x, floor, positionWorld.z).toVar()
      // On the wetland shore (#919) the ground a trunk's foot reads, wet mud and all. Read as the shader is built: `bark` follows the shore.
      if (material.mireShore) {
        const level = { normal: climb, rock: float(0), cavity: float(0), canopy: float(0) } as unknown as GroundReading
        soil.assign(ground.footGround(at, level, { shore: true, mire: true }))
        return
      }
      const bare = ground.groundColour(at, climb.y, float(0))
      soil.assign(vec3(ground.coverShade ? ground.coverShade(at, bare) : bare).mul(GRIT))
    })
    return vec4(soil, positionWorld.y.sub(floor))
  })())
  const share = smoothstep(FOOT_GROUND, FOOT_BARK, under.w).oneMinus().mul(wood)
  // Where the bark leaves the ground it stands in its own shade. None at the edge, or the edge would show.
  const crease = smoothstep(FOOT_GROUND, .2, under.w).mul(smoothstep(.2, .8, under.w).oneMinus()).mul(.3).oneMinus()
  material.bark(wood, MIRE_LOOK, daylight.oneMinus(), {
    upright: wood.mul(.45).add(.55),
    foot: ground && { colour: under.xyz.mul(crease), share },
  })
  // The skirt lies as the ground does, slope and all, and turns into the bole's own round over half a metre.
  const lie = smoothstep(FOOT_GROUND, .55, under.w).oneMinus().mul(wood)
  material.normalNode = mix(normalViewGeometry, cameraViewMatrix.mul(vec4(climb, 0)).xyz, lie).normalize()
  material.colorNode = pigment.mul(fibre.mul(wood.mul(skin.w.oneMinus()).mul(.86).add(blade.mul(.1))).add(1))
    .add(vec3(.19, .23, .08).mul(vein))
  // Wood is as rough as the soil it stands in.
  material.roughnessNode = float(.48).add(wood.mul(.42)).sub(vein.mul(.14))
  // The atlas paints the midrib between .496 and .504. Light only a
  // stretch of that line, without picking up the adjoining side veins.
  const segment = seat.x
  const centre = segment.sub(bowl.mul(segment.sub(.29).mul(.67)))
  const along = skin.y.sub(centre).abs(), across = skin.x.sub(.5).abs()
  const fade = smoothstep(.085, .22, along).oneMinus()
  const threads = fade.mul(map.r).mul(blade).mul(smoothstep(.004, .009, across).oneMinus())
  // Only the thin tissue next to the seed transmits its light.
  const heel = smoothstep(.05, .51, skin.y.add(across.mul(.73))).oneMinus()
  const below = smoothstep(.21, .54, skin.y.add(across.mul(.31))).oneMinus()
  const pad = mix(below.mul(.22), heel.mul(.18), top)
  const spill = blade.mul(mix(pad, heel.mul(top.mul(.29).add(.15)), bowl))
  material.emissiveNode = vec3(1, .29, .06).mul(seed.mul(skin.w).mul(1.55).add(spill))
    .add(pigment.mul(threads).mul(1.95)).mul(daylight.oneMinus())
  if (masked) material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
  applyCurve(material, 'instance')
  return material
}
