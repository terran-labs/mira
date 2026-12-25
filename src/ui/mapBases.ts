import { LANDMARK_DEFAULT_COLORS, mapBases } from '../../shared/mapParams'
import { wrapDelta } from '../../shared/wrap'
import { hasCreatorAccess } from '../vehicles/available'
import type { BaseMap } from '../world/architecture/baseMap'
import type { Terrain, TerrainLandmark } from '../world/Terrain'
import { mapLandmarks } from './minimapLayers'

/** Radius of a base's star in map marks, before the map's own mark scale. */
export const BASE_STAR = 9.6
/** An entry arrow in CSS pixels: how long, how wide, and the least gap between two of them. */
const ARROW = 4.6, SPREAD = 2.7, APART = 5.5

export interface EntryMark { x: number; z: number; dx: number; dz: number }

/**
 * Where a base's entry arrows go, in CSS pixels from its star. An arrow stands at its ramp's own foot
 * once that is clear of the star; nearer in, it stands on the same bearing just outside the star.
 * It always points the way a driver goes up the ramp.
 */
export function planEntries(map: BaseMap, pixelsPerMetre: number, star: number): EntryMark[] {
  const marks: EntryMark[] = []
  for (const e of map.entries) {
    const out = Math.hypot(e.x, e.z) * pixelsPerMetre || 1
    const k = Math.max(out, star + ARROW * .8) / out * pixelsPerMetre
    const mark = { x: e.x * k, z: e.z * k, dx: e.dx, dz: e.dz }
    if (marks.every(m => Math.hypot(m.x - mark.x, m.z - mark.z) > APART)) marks.push(mark)
  }
  return marks
}

interface Item { x: number; z: number; kind: 'base' | 'sanctuary'; color: string; roads: Path2D; arrows: Path2D }

/** Each base's roads at the map's own scale, with an arrow at every way in (#542). */
export class MapBases {
  private items: Item[] = []
  private pixels = 0
  private star = 0
  private source?: readonly TerrainLandmark[]

  /** Called with every draw. Makes paths only when somebody has built, the world is new or the map changed size. */
  prepare(terrain: Terrain, pixels: number, star: number): void {
    if (!pixels || typeof Path2D === 'undefined') return
    const source = terrain.landmarks?.()
    if (source === this.source && pixels === this.pixels && star === this.star) return
    this.source = source; this.pixels = pixels; this.star = star
    this.items = []
    const scale = pixels / terrain.size
    for (const mark of source ?? []) {
      if (!mark.base || (mark.kind !== 'base' && mark.kind !== 'sanctuary')) continue
      const roads = new Path2D(), arrows = new Path2D()
      for (const { points, closed } of mark.base.roads) {
        points.forEach((p, i) => i ? roads.lineTo(p.x * scale, p.z * scale) : roads.moveTo(p.x * scale, p.z * scale))
        if (closed) roads.closePath()
      }
      for (const { x, z, dx, dz } of planEntries(mark.base, scale, star)) {
        arrows.moveTo(x + dx * ARROW / 2, z + dz * ARROW / 2)
        arrows.lineTo(x - dx * ARROW / 2 - dz * SPREAD, z - dz * ARROW / 2 + dx * SPREAD)
        arrows.lineTo(x - dx * ARROW / 2 + dz * SPREAD, z - dz * ARROW / 2 - dx * SPREAD)
        arrows.closePath()
      }
      this.items.push({ x: mark.x, z: mark.z, kind: mark.kind, color: mark.color ?? LANDMARK_DEFAULT_COLORS[mark.kind], roads, arrows })
    }
  }

  /** Shown and hidden with the base's own star: by the host for everyone, and by each player for themselves. */
  draw(ctx: CanvasRenderingContext2D, cx: number, cz: number, size: number, turn: number, units: number, rim: number): void {
    if (!this.items.length || (!mapBases.value && !hasCreatorAccess())) return
    const pixels = this.pixels, scale = pixels / size
    ctx.save()
    ctx.rotate(turn)
    ctx.scale(units / pixels, units / pixels)
    ctx.beginPath(); ctx.arc(0, 0, pixels * rim * .5, 0, Math.PI * 2); ctx.clip()
    ctx.lineJoin = ctx.lineCap = 'round'
    for (const item of this.items) {
      if (!mapLandmarks[item.kind].value) continue
      ctx.save()
      ctx.translate(wrapDelta(cx, item.x, size) * scale, wrapDelta(cz, item.z, size) * scale)
      ctx.strokeStyle = 'rgba(12, 16, 28, .55)'; ctx.lineWidth = 2.6; ctx.stroke(item.roads)
      ctx.strokeStyle = 'rgba(226, 250, 255, .8)'; ctx.lineWidth = 1.2; ctx.stroke(item.roads)
      ctx.strokeStyle = 'rgba(12, 16, 28, .85)'; ctx.lineWidth = 1.6; ctx.stroke(item.arrows)
      ctx.fillStyle = item.color; ctx.fill(item.arrows)
      ctx.restore()
    }
    ctx.restore()
  }
}
