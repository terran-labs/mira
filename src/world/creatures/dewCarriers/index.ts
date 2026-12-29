import type * as T from 'three/webgpu'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream, type Ground } from '../worldFauna/sculpt'
import { fanBody } from './body'
import { fanMaterials } from './shell'

/** Build the complete set under cover. The caller owns placement and time. */
export function createFans(scene: T.Scene, ground: Ground, mobile: boolean, seed: number, count: number) {
  const top = joint(scene,'Desert dew carriers')
  const batch = new FaunaBatch()
  const palette = fanMaterials(mobile)
  const fans = Array.from({ length:count },(_,i) => {
    const tone = (seed + i*65521) >>> 0
    const root = joint(top,'Fan ' + (i+1))
    return fanBody({ batch, palette, mobile, random:randomStream(tone) }, root, tone)
  })
  batch.build(top,palette.fur,palette.polished,!mobile,ground)
  return {
    top, fans, batch,
    dispose() {
      batch.dispose()
      palette.dispose()
      top.removeFromParent()
      top.clear()
    },
  }
}
