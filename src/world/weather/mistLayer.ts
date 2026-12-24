/**
 * The mist added to a planet's own haze, and who draws it (#954, slice F).
 *
 * The froxel volume (src/fx/post/froxelFog.ts) adds a thin mist of its own so sun shafts have something to
 * show in. Only Cinematic and Ultra draw the volume, so only they had the mist: a level changed how thick
 * the air was. `post.mistMatch` settles it one way or the other:
 *
 *   0  as shipped: the volume draws its mist, and no other level has any
 *   1  the scene's fog draws the mist at every level, land and sky alike; the volume only lights it
 *   2  no level has the mist; the volume keeps the light of its shafts and hides nothing with them
 *
 * With 1 the mist goes into the second height layer the land's fog and the sky's haze already work out
 * (fog.ts aerialDensityNow), which is 0 whenever the planet's own air is drawn. So the scene's shaders are
 * the same at every setting: this is one number, worked out on the CPU.
 */
import { postMistLevel, postMistMatch, postVolumetricFogDensity } from '../../fx/post/params'
import { shaftLook } from './shaftLooks'

export type MistMatch = 0 | 1 | 2

const share01 = (v: number) => (v >= 1 ? 1 : v > 0 ? v : 0)

/** The setting as one of its three values. Anything else reads as 0, the shipped picture. */
export function mistMatch(value: number = postMistMatch.value): MistMatch {
  return value === 1 || value === 2 ? value : 0
}

/** The added mist, per metre at sea level, in `air` of the planet's atmosphere: one number for the scene and the volume. */
export function addedMistDensity(air: number): number {
  return postVolumetricFogDensity.value * Math.max(0, air) * shaftLook().mist
}

let volumeShare = 0
/** The volume's share of the picture across a level step (PostChain, cloudHandover.ts): 1 while a level draws it whole. */
export function setVolumeMistShare(share: number): void { volumeShare = share01(share) }

/**
 * The mist the scene's own fog draws now. A level that asks for less of it than the volume's levels
 * (`post.mistLevel`) takes the rest with the volume's share, so a step to or from it fades.
 */
export function sceneMistDensity(air: number): number {
  if (mistMatch() !== 1) return 0
  const level = share01(postMistLevel.value)
  return addedMistDensity(air) * (level + (1 - level) * volumeShare)
}
