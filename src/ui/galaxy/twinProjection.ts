import { cleanRecipeId } from '../../../shared/recipes'
import { captionHidden, insideDisc, type LabelPlace, type ScreenDisc } from './labels'

export type TwinAction = 'public' | 'private' | 'choose'
export interface TwinPlace extends LabelPlace {
  /** Where the connecting band meets the public rim, in CSS pixels. */
  rimX: number
}

export function projectTwins(
  places: readonly LabelPlace[], sun: ScreenDisc, width: number, height: number,
  eligible: (id: string) => boolean,
): TwinPlace[] {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width + height)) return []
  const out: TwinPlace[] = []
  for (let i = 0; i < places.length; i++) {
    const place = places[i]
    if (!cleanRecipeId(place.id) || !eligible(place.id)) continue
    if (!Number.isFinite(place.x + place.y + place.radius)) continue
    const radius = Math.max(5, place.radius * 0.64)
    const offset = place.radius + 6 + radius
    const side = place.x + offset + radius <= width || place.x - offset - radius < 0 ? 1 : -1
    const x = place.x + side * offset
    const twin: TwinPlace = { ...place, x, radius, rimX: place.x + side * place.radius }
    twin.visible = place.visible && x - radius >= 0 && x + radius <= width &&
      place.y - radius >= 0 && place.y + radius <= height && !captionHidden(twin, places, sun)
    out.push(twin)
  }
  return out
}

export function pickTwin(
  places: readonly LabelPlace[], twins: readonly TwinPlace[], sun: ScreenDisc,
  x: number, y: number, margin: number, touch: boolean,
): { id: string; action: TwinAction } | undefined {
  if (!Number.isFinite(x + y + margin)) return undefined
  const cutoff = insideDisc(sun, x, y) ? sun.depth ?? Infinity : Infinity
  let directId = '', directAction: 'public' | 'private' = 'public', directDepth = Infinity
  let paddedId = '', paddedAction: 'public' | 'private' = 'public', paddedEdge = Infinity
  for (let pass = 0; pass < 2; pass++) {
    const list = pass === 0 ? places : twins
    const action: 'public' | 'private' = pass === 0 ? 'public' : 'private'
    for (let i = 0; i < list.length; i++) {
      const place = list[i]
      if (!place.visible || place.depth >= cutoff) continue
      const dx = place.x - x, dy = place.y - y
      const d = Math.sqrt(dx * dx + dy * dy) - place.radius
      if (d < 0 && place.depth < directDepth) {
        directDepth = place.depth
        directId = place.id
        directAction = action
      }
      if (d < margin && d < paddedEdge) {
        paddedEdge = d
        paddedId = place.id
        paddedAction = action
      }
    }
  }
  const hasDirect = directDepth < Infinity
  if (hasDirect && !touch) return { id: directId, action: directAction }
  if (!hasDirect && cutoff !== Infinity) return undefined
  const chosenId = hasDirect ? directId : paddedId
  const chosenAction = hasDirect ? directAction : paddedAction
  if (!chosenId) return undefined
  // Resolve the foreground disc first, then check whether the touch also reaches its twin.
  if (touch) {
    const opposite = chosenAction === 'public' ? twins : places
    for (let i = 0; i < opposite.length; i++) {
      const other = opposite[i]
      if (other.id !== chosenId || !other.visible || other.depth >= cutoff) continue
      const dx = other.x - x, dy = other.y - y
      if (Math.sqrt(dx * dx + dy * dy) - other.radius < margin) {
        return { id: chosenId, action: 'choose' }
      }
    }
  }
  return { id: chosenId, action: chosenAction }
}
