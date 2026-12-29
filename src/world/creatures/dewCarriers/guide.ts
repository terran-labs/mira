import { faunaRange } from '../../../../shared/faunaParams'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'

export const NOTICE = 9
type Member = { x: number; y: number; z: number; scale: number }

/** Search and the map follow one actual walker even on the bends.
 * Keep the individual positions for steering and gear clearance. */
export function guideToCarriers(family: () => readonly Member[] | undefined, activity: () => string) {
  const mark: WildlifeMark = { kind:'dew-carriers', x:0, z:0 }
  const middle = () => {
    const line = faunaRange.value ? family() : undefined
    return line?.[line.length>>1]
  }
  const unmark = registerWildlifeMarkSource(emit => {
    const p = middle()
    if (!p) return
    mark.x = p.x
    mark.z = p.z
    emit(mark)
  })
  const remove = registerWildlifeSource(visit => {
    const line = faunaRange.value ? family() : undefined
    if (!line) return
    for (const p of line) visit(p.x,p.y,p.z,.38*p.scale,4,'dew-carriers','Dew carriers',true,NOTICE,middle,activity)
  })
  return () => { unmark(); remove() }
}
