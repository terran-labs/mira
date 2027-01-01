import type * as T from 'three/webgpu'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { drain, orTakenBack } from '../../../core/sliced'
import { lodHysteresis, lodViewFactor, registerLodKind, wantedLevel } from '../../lod/lodTransitions'
import { keepsakeSteps } from '../keepsakes'
import { FaunaBatch, skinSpeck } from '../worldFauna/batch'
import { joint, randomStream, type Ground } from '../worldFauna/sculpt'
import { fanBody, type Fan } from './body'
import { fanMaterials } from './shell'

// Match the Desert lizards' ranges. A zoomed view holds the finer mesh
// until the carrier covers the same angle as it does in the chase camera.
const reaches = [0,0]
export const fanLevels = registerLodKind({
  id:'desert.dewCarriers', levels:['near','middle','far'], transition:'dither', shadow:'none',
  reaches() {
    const range = Math.max(.1,faunaRange.value)
    reaches[0] = (faunaDetail.value ? 6 : 4)*range
    reaches[1] = 16*range
    return reaches
  },
})
export function selectFanDetail(fan: Fan, distance: number, fov: number) {
  const { userData } = fan.root
  userData.level = wantedLevel(distance*lodViewFactor(fov),fanLevels.reaches(),userData.level ?? -1,lodHysteresis.value)
  return userData.level
}

/** Build the complete set under cover. The caller owns placement and time. */
export function createFans(scene: T.Scene, ground: Ground, mobile: boolean, seed: number, count: number) {
  return drain(fanSteps(scene,ground,mobile,seed,count))
}

export function fanSteps(scene: T.Scene, ground: Ground, mobile: boolean, seed: number, count: number) {
  return orTakenBack(function* (made) {
    const palette = yield* keepsakeSteps('Fan stone',()=>fanMaterials(mobile),mobile)
    const top = joint(scene,'Desert dew carriers')
    // WebGPU widens skinIndex on upload. Sharing that buffer with a
    // live coat changes its graph key before the first visible draw.
    const batch = new FaunaBatch(skinSpeck)
    const fans: Fan[] = []
    made.drop = () => {
      batch.dispose()
      palette.dispose()
      top.removeFromParent()
      top.clear()
    }
    for (let i=0; i<count; i++) {
      const tone = (seed + i*65521) >>> 0
      const root = joint(top,'Fan ' + (i+1))
      root.visible = false
      fans.push(fanBody({ batch, palette, mobile, random:randomStream(tone) },root,tone))
      yield
    }
    // Contact shade stays the same on both sides of a change in detail.
    yield* batch.buildSteps(top,palette.fur,palette.polished,false,ground)
    for (const fan of fans) fan.root.visible = true
    return { top, fans, batch, dispose:made.drop }
  })
}
