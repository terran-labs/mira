/**
 * Skin for the smooth ice animals (issue #863): penguins, Weddell seals, belugas and narwhals.
 *
 * The fauna batch draws every articulated animal with two materials, a coat and a polished one for
 * eyes. The land animals' coat carries a hair texture, as colour and as bump, and on a penguin, a
 * seal and the whales it drew hair streaks (the Glacial model sheets, f3f43433c, 23 December 2026).
 * They get a skin instead: the same factory's material, so the batch, its shadows and its
 * environment light are unchanged, with no texture and a smoother, slightly wet surface.
 * Penguins, seals and narwhals wear markings in rest coordinates. The arctic fox keeps the fur coat.
 *
 * A near copy of seaFauna/skin.ts on purpose: the lane lead folds the two into one shared helper
 * when the families meet. The textures are cleared here, before any mesh is built or warmed, so
 * the material never changes after its pipeline exists.
 */
import { float, materialColor, mix, vec4 } from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { buildDermalDetail } from '../dermalDetail'
import { belugaFilm, iceColour } from './models/mantle'
import { materials } from '../worldFauna/sculpt'

/** How rough polar marine mammal skin is: satin-matte hide that avoids glossy clay banding (#1738). */
export const ICE_SKIN_ROUGHNESS = 0.68

type SharedIceDermal = {
  normal: ReturnType<typeof buildDermalDetail>['normal']
  roughness: ReturnType<typeof skipInNormalsPrePass>
  shade: ReturnType<typeof float>
}
const sharedIceDermalByMobile = new Map<boolean, SharedIceDermal>()

function sharedIceDermal(mobile: boolean): SharedIceDermal {
  let cached = sharedIceDermalByMobile.get(mobile)
  if (!cached) {
    const dermal = buildDermalDetail({
      mobile,
      hideBump: 0.13,
      grainBump: 0.05,
      hideFreq: .92,
      grainFreq: .98,
    })
    const baseRough = float(ICE_SKIN_ROUGHNESS).add(dermal.leather.mul(.055)).add(dermal.mottle.mul(.035)).clamp(.60, .80)
    const wetRough = float(.48).add(dermal.leather.mul(.045)).clamp(.44, .58)
    const roughness = skipInNormalsPrePass(
      mix(baseRough, wetRough, belugaFilm()),
      float(ICE_SKIN_ROUGHNESS),
    )
    const ao = dermal.leather.negate().max(0).mul(.04)
    const mottle = dermal.mottle.mul(.04).add(dermal.leather.mul(.026)).add(dermal.grain.mul(.014))
    const shade = float(1).sub(ao).add(mottle)
    cached = { normal: dermal.normal, roughness, shade }
    sharedIceDermalByMobile.set(mobile, cached)
  }
  return cached
}

/** The pair the smooth ice animals' batch uses. `dispose` frees everything, the unused hair texture included. */
export function iceSkin(mobile: boolean, markings = true): ReturnType<typeof materials> {
  const palette = materials(mobile, true)
  palette.fur.name = 'ice-skin'
  palette.fur.map = null
  palette.fur.bumpMap = null
  palette.fur.roughness = ICE_SKIN_ROUGHNESS
  const { normal, roughness, shade } = sharedIceDermal(mobile)
  palette.fur.normalNode = normal
  palette.fur.roughnessNode = roughness
  if (markings) palette.fur.colorNode = iceColour().mul(vec4(shade, shade, shade, 1))
  else palette.fur.colorNode = materialColor.rgb.mul(shade)
  return palette
}
