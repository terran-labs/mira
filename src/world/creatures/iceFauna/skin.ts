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
import { float, mix } from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { belugaFilm, iceColour } from './models/mantle'
import { materials } from '../worldFauna/sculpt'

/** How rough wet skin and sleek plumage are: smoother than fur (0.9), well short of a mirror. */
export const ICE_SKIN_ROUGHNESS = 0.58
// The wet film belongs to the exposed beluga skin even when the
// optional pigment patterns are off. The rest of the batch stays dry.
const sheen = skipInNormalsPrePass(mix(float(ICE_SKIN_ROUGHNESS), float(.32), belugaFilm()), float(ICE_SKIN_ROUGHNESS))

/** The pair the smooth ice animals' batch uses. `dispose` frees everything, the unused hair texture included. */
export function iceSkin(mobile: boolean, markings = true): ReturnType<typeof materials> {
  const palette = materials(mobile, true)
  palette.fur.name = 'ice-skin'
  palette.fur.map = null
  palette.fur.bumpMap = null
  palette.fur.roughness = ICE_SKIN_ROUGHNESS
  palette.fur.roughnessNode = sheen
  if (markings) palette.fur.colorNode = iceColour()
  return palette
}
