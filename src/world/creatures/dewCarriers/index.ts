import type * as T from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { lodHysteresis, lodViewFactor, wantedLevel } from '../../lod/lodTransitions'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, randomStream, type Ground } from '../worldFauna/sculpt'
import { fanBody, type Fan } from './body'
import { fanMaterials } from './shell'

// Match the Desert lizards' ranges. A zoomed view holds the finer mesh
// until the carrier covers the same angle as it does in the chase camera.
const reaches = [0,0]
export function selectFanDetail(fan: Fan, distance: number, fov: number) {
  const { userData } = fan.root
  reaches[0] = (faunaDetail.value ? 6 : 4)*faunaRange.value
  reaches[1] = 16*faunaRange.value
  userData.level = wantedLevel(distance*lodViewFactor(fov),reaches,userData.level ?? -1,lodHysteresis.value)
  return userData.level
}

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
