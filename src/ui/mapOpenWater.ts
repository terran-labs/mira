/**
 * Open water on the minimap (#1019): the leads and pools of a frozen sea, drawn as shapes on the
 * marks layer from the same plan the ice, the water and the physics use (seaLeads.ts, #892).
 *
 * The owner, 24 December 2026: "Ensure that the cracks and open water areas are clearly visible on
 * the mini-map so that when players are cruising at super high speeds, they have a chance to see
 * them coming in and dodge them."
 *
 * Why shapes and not pixels of the ground picture: the map shows the whole planet, so one pixel of
 * its picture is 12.8 m of a 2048 m world and an 18 m lead is under one pixel wide on a phone's
 * 96 px map. Here every lead is drawn at its true width or `hud.mapOpenWaterWidth` pixels,
 * whichever is larger; its length is always true, so its ends are where the ends are.
 *
 * Colours are fixed, not the world's palette: near-black water inside a bright edge reads on pale
 * ice, and on an open dark sea there is no plan and nothing is drawn.
 */
import { wrapDelta } from '../../shared/wrap'
import type { Terrain } from '../world/Terrain'
import type { LeadPlan } from '../world/terrain/seaLeads'
import { mapOpenWater, mapOpenWaterEdge, mapOpenWaterWidth } from './minimapLayers'

/** One lead (a chain of capsules) or one pool, in metres from its own anchor. */
export interface WaterShape {
  /** World position of the anchor, the first capsule's start. */
  x: number; z: number
  /** No point of the shape is farther than this from the anchor, metres: for culling. */
  reach: number
  /** One segment per capsule: from (ax, az) to (bx, bz) relative to the anchor, outer radius r. */
  segments: { ax: number; az: number; bx: number; bz: number; r: number; path: Path2D | null }[]
}

/**
 * Turn a plan into shapes. Each capsule's ends are taken the short way round the world from the
 * shape's anchor, so a lead that crosses the seam stays in one piece.
 */
export function planWaterShapes(plan: LeadPlan, path = typeof Path2D !== 'undefined'): WaterShape[] {
  const shapes: WaterShape[] = [], caps = plan.caps, size = plan.size
  for (let s = 0; s + 1 < plan.shapes.length; s++) {
    const from = plan.shapes[s], to = plan.shapes[s + 1]
    if (!(to > from)) continue
    const x = caps[from * 5], z = caps[from * 5 + 1]
    const shape: WaterShape = { x, z, reach: 0, segments: [] }
    for (let i = from; i < to; i++) {
      const o = i * 5, r = caps[o + 4]
      const ax = wrapDelta(x, caps[o], size), az = wrapDelta(z, caps[o + 1], size)
      let bx = wrapDelta(x, caps[o + 2], size), bz = wrapDelta(z, caps[o + 3], size)
      if (!Number.isFinite(ax + az + bx + bz + r) || !(r > 0)) continue
      // A pool is a capsule with no length: give it a hair, so a round-capped stroke draws its disc.
      if (ax === bx && az === bz) bx += .01
      let p: Path2D | null = null
      if (path) { p = new Path2D(); p.moveTo(ax, az); p.lineTo(bx, bz) }
      shape.segments.push({ ax, az, bx, bz, r, path: p })
      shape.reach = Math.max(shape.reach, Math.hypot(ax, az) + r, Math.hypot(bx, bz) + r)
    }
    if (shape.segments.length) shapes.push(shape)
  }
  return shapes
}

export interface WaterWidths { edge: number; water: number }
/**
 * The two stroke widths of a capsule, in metres: the dark water out to its outer radius `r`, and
 * the bright edge showing `rim` either side of it. The ice is cut at `r` and the shelf slopes away
 * under the water inside it, so `r` is where a driver leaves the ice (the ICE builder, #892).
 * `floor` is the least width the water may be drawn at; `floor` and `rim` are already in metres
 * for this map. Nothing is ever drawn narrower than the truth.
 */
export function waterWidths(r: number, floor: number, rim: number, out: WaterWidths = { edge: 0, water: 0 }): WaterWidths {
  out.water = Math.max(2 * r, floor)
  out.edge = out.water + 2 * rim
  return out
}

const WATER = '#04121c'
const widths: WaterWidths = { edge: 0, water: 0 }

export class MapOpenWater {
  private plan?: LeadPlan
  private shapes: WaterShape[] = []
  /** The edge colour for the brightness last drawn, so a steady frame builds no string. */
  private edgeFor = NaN
  private edge = ''

  /** How many shapes the last draw painted (for checks and cost counts). */
  drawn = 0

  /**
   * Paint the open water. `ctx` is in map units with the player at the origin (Minimap.drawMarks);
   * (cx, cz) is the map's centre for this draw, the same one the ground picture scrolls by.
   * `width` is the map's size in CSS pixels.
   */
  draw(ctx: CanvasRenderingContext2D, terrain: Terrain, cx: number, cz: number, size: number, turn: number, units: number, rim: number, width: number): void {
    this.drawn = 0
    if (!mapOpenWater.value || !(width > 0)) return
    const plan = terrain.seaLeads?.()
    // A replan replaces the plan object and never mutates it (#892's contract), so identity is the key.
    if (plan !== this.plan) { this.plan = plan; this.shapes = plan && plan.count > 0 ? planWaterShapes(plan) : [] }
    if (!plan || !this.shapes.length) return
    const metresPerPixel = size / width, perMetre = units / size
    const floor = mapOpenWaterWidth.value * metresPerPixel, edgeRim = .75 * metresPerPixel
    const reach = size * rim * .5
    const bright = mapOpenWaterEdge.value
    if (bright !== this.edgeFor) {
      this.edgeFor = bright
      this.edge = `rgba(190, 244, 255, ${Math.min(1, Math.max(0, bright)).toFixed(3)})`
    }
    ctx.save()
    ctx.beginPath(); ctx.arc(0, 0, units * rim * .5, 0, Math.PI * 2); ctx.clip()
    ctx.rotate(turn)
    ctx.scale(perMetre, perMetre)
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    for (const shape of this.shapes) {
      const x = wrapDelta(cx, shape.x, size), z = wrapDelta(cz, shape.z, size)
      const far = reach + shape.reach + floor
      if (x * x + z * z > far * far) continue
      ctx.save()
      ctx.translate(x, z)
      // The whole edge first, then the whole water, so where capsules of a chain overlap the
      // water is never crossed by an edge.
      ctx.strokeStyle = this.edge
      for (const seg of shape.segments) {
        if (!seg.path) continue
        ctx.lineWidth = waterWidths(seg.r, floor, edgeRim, widths).edge
        ctx.stroke(seg.path)
      }
      ctx.strokeStyle = WATER
      for (const seg of shape.segments) {
        if (!seg.path) continue
        ctx.lineWidth = waterWidths(seg.r, floor, edgeRim, widths).water
        ctx.stroke(seg.path)
      }
      ctx.restore()
      this.drawn++
    }
    ctx.restore()
  }
}
