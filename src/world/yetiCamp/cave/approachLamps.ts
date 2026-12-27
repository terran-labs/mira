import { type CavernPlacement, toWorld } from '../../terrain/caves/cavernShape'
import { rng } from '../../terrain/noise'
import { approachPosts } from './layout'

/** Shared by the model and solid bodies. All lengths in metres. The centre
 * is at the snow surface and lean is the world offset at the post's head.
 * Number each shoulder independently so a missing gate never moves a guide. */
export function planApproachLamps(cavern: CavernPlacement, seed: number, heightAt: (x: number, z: number) => number) {
  return approachPosts(cavern).map(post => {
    const { li, sideSign, s, t } = post
    const rand = rng(seed ^ Math.imul(1 + 2 * li + Number(sideSign > 0), 0x9e3779b1))
    const { x, z } = toWorld(cavern, s, t, { x: 0, z: 0 })
    const tall = li === 2
    const height = tall ? 3.22 + .36 * rand() : 1.62 + .34 * rand()
    const postRadius = (tall ? .16 : .13) + .018 * rand()
    const cairnRadius = (tall ? .45 : .37) + .045 * rand()
    const cairnHeight = (tall ? .33 : .26) + .06 * rand()
    const outward = sideSign * (.03 + .05 * rand())
    const along = .14 * rand() - .07
    return {
      ...post, worldX: x, worldY: heightAt(x, z), worldZ: z,
      height, postRadius, cairnRadius, cairnHeight,
      leanX: outward * cavern.dirZ + along * cavern.dirX,
      leanZ: along * cavern.dirZ - outward * cavern.dirX,
      arm: tall ? 1.21 + .23 * rand() : .64 + .14 * rand(),
      drop: tall ? .69 + .15 * rand() : .41 + .08 * rand(),
      phase: rand() * Math.PI * 2,
    }
  })
}

export type ApproachLamp = ReturnType<typeof planApproachLamps>[number]
