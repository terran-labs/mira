/**
 * The Players card's small vector icons, generated, never images (AGENTS.md: generate it, do
 * not ship it). Vehicles reuse the side-view glyphs the vehicle switch already draws
 * (VehicleChoice.ts), as plain white silhouettes; the speaker is one path on a 16 unit grid.
 */
import { VEHICLE_GLYPHS } from '../VehicleChoice'
import { markedName, tintDot, type MarkedPlayer } from '../playerMarks'

export { tintDot }

const SVG = 'http://www.w3.org/2000/svg'

/** Wire vehicle kinds that share another kind's glyph (older buggies draw as the Buggy). */
const SAME_AS: Record<string, string> = { buggy: 'buggy-syn3h', 'buggy-classic': 'buggy-syn3h' }
const GLYPH_BY_ID = new Map<string, { label: string; glyph: string }>()
for (let i = 0; i < VEHICLE_GLYPHS.length; i++) GLYPH_BY_ID.set(VEHICLE_GLYPHS[i].id, VEHICLE_GLYPHS[i])

/** The glyph and display name for a vehicle kind, or null for a kind with no drawing. */
export function vehicleGlyph(kind: string | undefined): { label: string; glyph: string } | null {
  if (!kind) return null
  return GLYPH_BY_ID.get(SAME_AS[kind] ?? kind) ?? null
}

/** A vehicle's white silhouette, labelled for screen readers by its name. */
export function vehicleIcon(kind: string | undefined, className = 'vehicle-mark'): SVGSVGElement | null {
  const vehicle = vehicleGlyph(kind)
  if (!vehicle) return null
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 14')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', vehicle.label)
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', vehicle.glyph)
  path.setAttribute('fill', 'currentColor')
  svg.append(path)
  return svg
}

/** A speaker crossed out: the cone filled, the cross stroked. */
const SPEAKER = 'M1.5 5.5h3L8.5 2v12l-4-3.5h-3Z'
const CROSS = 'M10.5 5.5l4.5 5M15 5.5l-4.5 5'

/** The crossed-out speaker. `label` is its accessible name ("Muted for everyone"); none hides it from readers. */
export function mutedIcon(label?: string, className = 'muted-mark'): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 16 16')
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label) } else svg.setAttribute('aria-hidden', 'true')
  const cone = document.createElementNS(SVG, 'path')
  cone.setAttribute('d', SPEAKER); cone.setAttribute('fill', 'currentColor')
  const cross = document.createElementNS(SVG, 'path')
  cross.setAttribute('d', CROSS); cross.setAttribute('fill', 'none'); cross.setAttribute('stroke', 'currentColor')
  cross.setAttribute('stroke-width', '1.6'); cross.setAttribute('stroke-linecap', 'round')
  svg.append(cone, cross)
  return svg
}

/**
 * A name with its mark in a fixed-width slot, so every name in a list starts at the same x:
 * the bot or creator mark from markedName when there is one, otherwise the tint circle.
 */
export function slottedName(player: MarkedPlayer, shown = player.name): Node[] {
  const nodes = markedName(player, shown)
  const slot = document.createElement('span'); slot.className = 'mark-slot'
  const text = document.createElement('span'); text.className = 'mark-name'
  const first = nodes[0]
  let start = 0
  if (first instanceof SVGElement) { slot.append(first); start = 1 } else slot.append(tintDot(player.color))
  for (let i = start; i < nodes.length; i++) text.append(nodes[i])
  return [slot, text]
}
