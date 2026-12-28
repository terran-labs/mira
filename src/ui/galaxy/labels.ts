/** A planet on screen. depth: distance from the eye along the view; smaller is nearer. */
export interface ScreenDisc { x: number; y: number; radius: number; depth?: number }
export interface LabelPlace extends ScreenDisc { id: string; visible: boolean; depth: number }

export function insideDisc(disc: ScreenDisc, x: number, y: number): boolean {
  const dx = x - disc.x, dy = y - disc.y
  return disc.radius > 0 && dx * dx + dy * dy < disc.radius * disc.radius
}

/** How much of disc a is covered by disc b, 0 to 1. */
export function covered(a: { x: number; y: number; radius: number }, b: { x: number; y: number; radius: number }): number {
  const r = a.radius, s = b.radius
  if (!(r > 0) || !(s > 0) || !Number.isFinite(r + s)) return 0
  const dx = a.x - b.x, dy = a.y - b.y
  const d2 = dx * dx + dy * dy
  if (!Number.isFinite(d2)) return 0
  const sum = r + s
  if (d2 >= sum * sum) return 0
  const diff = Math.abs(s - r)
  if (d2 <= diff * diff) return s >= r ? 1 : (s * s) / (r * r)
  const r2 = r * r, s2 = s * s
  const d = Math.sqrt(d2)
  const c1 = Math.max(-1, Math.min(1, (d2 + r2 - s2) / (2 * d * r)))
  const c2 = Math.max(-1, Math.min(1, (d2 + s2 - r2) / (2 * d * s)))
  const radical = Math.max(0, (-d + r + s) * (d + r - s) * (d - r + s) * (d + r + s))
  // The lens where two circles cross, as a share of the first circle's area.
  const lens = r2 * Math.acos(c1) + s2 * Math.acos(c2) - 0.5 * Math.sqrt(radical)
  return Math.max(0, Math.min(1, lens / (Math.PI * r2)))
}

/**
 * Whether a planet's caption should be faded: more than half of it lies behind a nearer
 * planet, or it sits behind the sun's core (the sun is drawn over a far planet). `sun` is the
 * sun's disc on screen with its depth, when known.
 */
export function captionHidden(place: LabelPlace, places: readonly LabelPlace[], sun?: ScreenDisc): boolean {
  for (let i = 0; i < places.length; i++) {
    const other = places[i]
    if (other.id !== place.id && other.visible && other.depth < place.depth && covered(place, other) > 0.5) return true
  }
  return !!sun && sun.depth !== undefined && sun.depth < place.depth && covered(place, sun) > 0.5
}

/** A planet wholly behind a nearer body has no visible disc for a caption to name. */
function coversDisc(body: ScreenDisc, place: ScreenDisc): boolean {
  const margin = body.radius - place.radius
  if (margin < 0) return false
  const dx = body.x - place.x, dy = body.y - place.y
  return dx * dx + dy * dy <= margin * margin
}

/** A rectangle on screen, in CSS pixels. */
export interface ScreenBox { left: number; top: number; right: number; bottom: number }

const CONTROL_MARGIN = 8
const INV_APPROACH_SPAN = 1 / (CONTROL_MARGIN * 3)
/** The least gap between a caption and the screen's edge, px. */
export const CAPTION_INSET = 6

/** Only local projection changes can travel visibly with the globe. */
export function captionNeedsSnap(returning: boolean, drawn: { x: number; y: number } | undefined, anchor: { x: number; y: number }, shortSide: number): boolean {
  if (returning || !drawn) return true
  const dx = drawn.x - anchor.x, dy = drawn.y - anchor.y
  const lim = Math.min(96, shortSide * .12)
  return dx * dx + dy * dy > lim * lim
}
/** Finish an in-place fade before showing the latest anchor, even if it changed mid-fade. */
export function captionMove(changed: boolean, oldSafe: boolean, fadeRemaining?: number): 'follow' | 'fade' | 'reanchor' {
  if (fadeRemaining === undefined && !changed) return 'follow'
  return oldSafe && (fadeRemaining ?? Infinity) > 0 ? 'fade' : 'reanchor'
}

/** Keep a fading name's deadlines ahead of `now` while it is still drawn: its own until it is gone, its neighbours' until it is under half. */
export function captionFadeHeld(held: { until: number; blockUntil: number; underHalf?: boolean }, now: number, opacity: number): void {
  const next = now + 50
  held.underHalf = opacity < .5
  if (!held.underHalf) held.blockUntil = Math.max(held.blockUntil, next)
  if (opacity >= .05) held.until = Math.max(held.until, next)
}

const CAPTION_SEPARATION = 2
const MOON_CLEARANCE = 5
// Match the widest canvas pick margin so a compact caption does not steal a neighbour's tap.
const FALLBACK_PICK_CLEARANCE = 16
// The bright bloom extends beyond the physical solar core, even on the near side of its depth.
const SOLAR_GLARE_SCALE = 6
// The renderer's horizontal lens streak reaches well past the circular bloom. Its
// shoulder needs more clearance vertically than the thin bright line at its centre.
const SOLAR_STREAK_WIDTH = 16
const SOLAR_STREAK_HEIGHT = 1.25

/**
 * Whether a caption's box comes within `margin` of any of the lobby's own controls (the buttons
 * in the lower right, the settings card, the version): such a caption fades out and takes no
 * taps, so it never draws over a control or reads through the card (the owner's iPad mini, 21
 * November 2026). The planet itself stays.
 */
export function captionBlocked(box: ScreenBox, blockers: readonly ScreenBox[], margin = CONTROL_MARGIN): boolean {
  for (let i = 0; i < blockers.length; i++) if (boxesOverlap(box, blockers[i], margin)) return true
  return false
}

/** Take the occupied bounds of the rendered controls, even when the dock wrapper has no box. */
export function dockButtonBounds(buttons: readonly ScreenBox[]): ScreenBox | undefined {
  let bounds: ScreenBox | undefined
  for (const button of buttons) {
    const { left, top, right, bottom } = button
    if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) continue
    // DOMRect edges are inherited accessors. A spread loses them and poisons projection.
    if (!bounds) { bounds = { left, top, right, bottom }; continue }
    bounds.left = Math.min(bounds.left, left)
    bounds.top = Math.min(bounds.top, top)
    bounds.right = Math.max(bounds.right, right)
    bounds.bottom = Math.max(bounds.bottom, bottom)
  }
  return bounds
}

function boxesOverlap(a: ScreenBox, b: ScreenBox, margin: number): boolean {
  return a.left - b.right < margin && b.left - a.right < margin && a.top - b.bottom < margin && b.top - a.bottom < margin
}

function boxClearance(a: ScreenBox, b: ScreenBox): number {
  let m = a.left - b.right
  const t1 = b.left - a.right; if (t1 > m) m = t1
  const t2 = a.top - b.bottom; if (t2 > m) m = t2
  const t3 = b.top - a.bottom; if (t3 > m) m = t3
  return m
}

/** Signed distance from the caption to the closest planet limb or the sun. */
export function captionClearance(box: ScreenBox, place: LabelPlace, places: readonly LabelPlace[], sun?: ScreenDisc): number {
  let gap = Infinity
  for (let i = 0; i < places.length; i++) {
    const disc = places[i]
    if (!disc.visible || disc.id === place.id) continue
    const g = discClearance(box, disc)
    if (g < gap) gap = g
  }
  if (sun) {
    const g = discClearance(box, sun)
    if (g < gap) gap = g
  }
  return gap
}

export function discClearance(box: ScreenBox, disc: ScreenDisc): number {
  let dx = box.left - disc.x
  const dx2 = disc.x - box.right
  if (dx2 > dx) dx = dx2
  if (dx < 0) dx = 0
  let dy = box.top - disc.y
  const dy2 = disc.y - box.bottom
  if (dy2 > dy) dy = dy2
  if (dy < 0) dy = 0
  if (dx === 0) return dy - disc.radius
  if (dy === 0) return dx - disc.radius
  return Math.sqrt(dx * dx + dy * dy) - disc.radius
}

function screenDiscClearance(width: number, height: number, disc: ScreenDisc): number {
  let dx = -disc.x
  const dx2 = disc.x - width
  if (dx2 > dx) dx = dx2
  if (dx < 0) dx = 0
  let dy = -disc.y
  const dy2 = disc.y - height
  if (dy2 > dy) dy = dy2
  if (dy < 0) dy = 0
  if (dx === 0) return dy - disc.radius
  if (dy === 0) return dx - disc.radius
  return Math.sqrt(dx * dx + dy * dy) - disc.radius
}

export interface CaptionSize { width: number; height: number }

/** Clamp a caption under its planet, easing clear of the adjacent controls. */
export function captionBox(place: LabelPlace, top: number, size: CaptionSize, width: number, height: number, blockers: readonly ScreenBox[] = []): ScreenBox | undefined {
  if (screenDiscClearance(width, height, place) > 0) return
  return placeCaption(place.x, top, size, width, height, blockers)
}

function placeCaption(x: number, top: number, size: CaptionSize, width: number, height: number, blockers: readonly ScreenBox[]): ScreenBox | undefined {
  const inset = CAPTION_INSET
  const sw = size.width, sh = size.height
  if (sw > width - 2 * inset || sh > height - 2 * inset) return
  const halfW = sw * 0.5
  const left = Math.max(inset, Math.min(width - inset - sw, x - halfW))
  top = Math.max(inset, Math.min(height - inset - sh, top))
  const bottom = top + sh
  const right = left + sw
  let pushRight = 0, pushLeft = 0
  for (let i = 0; i < blockers.length; i++) {
    const blocker = blockers[i]
    const min = blocker.left - CONTROL_MARGIN, max = blocker.right + CONTROL_MARGIN
    if (left >= max || right <= min) continue
    let verticalGap = blocker.top - CONTROL_MARGIN - bottom
    const vg2 = top - blocker.bottom - CONTROL_MARGIN
    if (vg2 > verticalGap) verticalGap = vg2
    if (verticalGap < 0) verticalGap = 0
    // Ease into the side clearance before reaching the control's corner.
    const approach = 1 - verticalGap * INV_APPROACH_SPAN
    if (approach <= 0) continue
    if (blocker.left + blocker.right > width) {
      const p = approach * (right - min)
      if (p > pushLeft) pushLeft = p
    } else {
      const p = approach * (max - left)
      if (p > pushRight) pushRight = p
    }
  }
  const offset = Math.max(-halfW, Math.min(halfW, pushRight - pushLeft))
  const shifted = Math.max(inset, Math.min(width - inset - sw, left + offset))
  const box = { left: shifted, top, right: shifted + sw, bottom }
  return captionBlocked(box, blockers) ? undefined : box
}

export type CaptionContent = 'full' | 'with-count' | 'name'

export interface CaptionOption {
  box: ScreenBox
  content: CaptionContent
  /** Which side of its globe it sits on ('below', 'above', 'left', 'right', or a glare-avoiding spot). */
  anchor?: string
  inGlare?: true
  inline?: 'start' | 'end'
  blockEnd?: true
  fallback?: true
  /** The name in two lines at a word break, at the same size: the last resort (CaptionMetrics.wrap). */
  wrap?: true
}

interface CaptionMetrics {
  scale: number
  name: CaptionSize
  biome: CaptionSize
  count?: CaptionSize
  moon?: boolean
  /** Paired public globe for a private twin companion, used to try parent-clearing outward anchors. */
  twinOf?: ScreenDisc
  /**
   * The name's two lines at its most even word break, each measured as drawn, before the scale.
   * Given, a name that has no single-line place may wrap there as a last resort (#747: a planet
   * beside its moon, a neighbour's name below and another globe above can leave no line long
   * enough). Absent for a name of one word.
   */
  wrap?: readonly [CaptionSize, CaptionSize]
}

export interface CaptionSpace extends CaptionSize {
  blockers: readonly ScreenBox[]
}

/** The same minimum button box as shell.css, before the projection scale. */
const MIN_CAPTION_WIDTH = 44
const MIN_CAPTION_HEIGHT = 32
const MIN_COMPACT_HEIGHT = 24

/** Ends of the nearest free span on either side of the globe at one vertical anchor. */
function fallbackCenters(x: number, top: number, size: CaptionSize, space: CaptionSpace,
  bodies: readonly ScreenDisc[], glare?: ScreenDisc, streak?: ScreenBox): (number | undefined)[] {
  const bottom = top + size.height, half = size.width / 2
  const left = Math.max(CAPTION_INSET + half, x - half), right = Math.min(space.width - CAPTION_INSET - half, x + half)
  if (top < CAPTION_INSET || bottom > space.height - CAPTION_INSET || left > right) return []

  // At this height each obstacle excludes one interval of caption centres.
  const limit: [number, number][] = []
  const exclude = (min: number, max: number) => { limit.push([min - half, max + half]) }
  const excludeDisc = (disc: ScreenDisc, margin: number) => {
    const dy = Math.max(top - disc.y, disc.y - bottom, 0), r = disc.radius + margin + 0.25
    if (dy >= r) return
    const dx = Math.sqrt(r * r - dy * dy)
    exclude(disc.x - dx, disc.x + dx)
  }
  for (const body of bodies) excludeDisc(body, FALLBACK_PICK_CLEARANCE)
  if (glare) excludeDisc(glare, 0)
  for (const box of space.blockers) {
    if (top < box.bottom + CONTROL_MARGIN && bottom > box.top - CONTROL_MARGIN) exclude(box.left - CONTROL_MARGIN, box.right + CONTROL_MARGIN)
  }
  if (streak && top <= streak.bottom && bottom >= streak.top) exclude(streak.left - 0.25, streak.right + 0.25)
  limit.sort((a, b) => a[0] - b[0])

  let before: number | undefined, after: number | undefined, leftEnd: number | undefined, rightEnd: number | undefined
  let start = left
  for (let i = 0; i <= limit.length && start <= right; i++) {
    const end = Math.min(right, limit[i]?.[0] ?? right)
    if (start <= end) {
      if (start <= x) { before = Math.min(x, end); leftEnd = start }
      if (end >= x) { after = Math.max(x, start); rightEnd = end; break }
    }
    if (i < limit.length) start = Math.max(start, limit[i][1])
  }
  return [before, after, leftEnd, rightEnd]
}

/** Printed row bounds within the hit target. Row sizes are in projected pixels. */
export function captionRows(box: ScreenBox, rows: readonly CaptionSize[], inline?: CaptionOption['inline'], blockEnd?: true): ScreenBox[] {
  const n = rows.length
  let top = box.top
  if (blockEnd) {
    let total = 0
    for (let i = 0; i < n; i++) total += rows[i].height
    top = box.bottom - total
  }
  const out = new Array<ScreenBox>(n)
  for (let i = 0; i < n; i++) {
    const { width, height } = rows[i]
    const left = inline === 'start' ? box.left : inline === 'end' ? box.right - width : (box.left + box.right - width) / 2
    const bottom = top + height
    out[i] = { left, right: left + width, top, bottom }
    top = bottom
  }
  return out
}

/** Candidate hit boxes. Keep the richer text if it fits near the disc. */
export function captionOptions(place: LabelPlace, metrics: CaptionMetrics, space: CaptionSpace, places: readonly LabelPlace[], sun?: ScreenDisc): CaptionOption[] {
  const { width, height, blockers } = space
  const { scale, name, biome, count, moon, twinOf, wrap } = metrics
  if (screenDiscClearance(width, height, place) >= 0) return []
  const otherBodies: LabelPlace[] = []
  for (let i = 0; i < places.length; i++) {
    const other = places[i]
    if (!other.visible || other.id === place.id) continue
    if (other.depth < place.depth && coversDisc(other, place)) return []
    otherBodies.push(other)
  }
  if (sun?.depth !== undefined && sun.depth < place.depth && coversDisc(sun, place)) return []

  const gap = 5 * scale
  const glare = sun && { ...sun, radius: sun.radius * SOLAR_GLARE_SCALE }
  const streak = sun && {
    left: sun.x - sun.radius * SOLAR_STREAK_WIDTH, right: sun.x + sun.radius * SOLAR_STREAK_WIDTH,
    top: sun.y - sun.radius * SOLAR_STREAK_HEIGHT, bottom: sun.y + sun.radius * SOLAR_STREAK_HEIGHT,
  }
  const nameHeight = name.height * scale
  const solarClearance = (box: ScreenBox, ink: ScreenBox) => {
    if (!glare || !streak) return Infinity
    // Empty button padding does not brighten the first line. Check its actual alignment.
    return Math.min(discClearance(box, glare), boxClearance(ink, streak))
  }
  const clear: CaptionOption[] = [], bright: CaptionOption[] = []
  const fallback: CaptionOption[] = []
  const bodyGap = moon ? MOON_CLEARANCE : 1
  const wrapped: CaptionOption[] = []
  const alternatives: { content: CaptionContent; rows: readonly CaptionSize[]; wraps?: true }[] = [
    { content: 'full', rows: count ? [name, biome, count] : [name, biome] },
    ...(count ? [{ content: 'with-count' as const, rows: [name, count] }] : []),
    { content: 'name', rows: [name] },
    // Last: the name alone in two lines, offered only behind every single-line place.
    ...(wrap && !moon && !twinOf ? [{ content: 'name' as const, rows: wrap, wraps: true as const }] : []),
  ]
  for (const { content, rows, wraps } of alternatives) {
    const inkSizes = new Array<CaptionSize>(rows.length)
    let maxRowWidth = MIN_CAPTION_WIDTH * scale
    let totalRowHeight = 0
    for (let i = 0; i < rows.length; i++) {
      const rw = rows[i].width * scale, rh = rows[i].height * scale
      inkSizes[i] = { width: rw, height: rh }
      if (rw > maxRowWidth) maxRowWidth = rw
      totalRowHeight += rh
    }
    const size = {
      width: maxRowWidth,
      height: Math.max((content === 'full' ? MIN_CAPTION_HEIGHT : MIN_COMPACT_HEIGHT) * scale, totalRowHeight),
    }
    const side = place.radius + gap + size.width / 2
    const middleY = place.y - size.height / 2
    const anchors: [number, number, string][] = [
      [place.x, place.y + place.radius + gap, 'below'],
      [place.x, place.y - place.radius - gap - size.height, 'above'],
      [place.x - side, middleY, 'left'],
      [place.x + side, middleY, 'right'],
    ]
    if (twinOf) {
      // A smaller private companion sits beside its public parent at slightly greater depth, so
      // centered below/above boxes overlap the parent disc. Try outward-aligned and parent-cleared
      // vertical anchors (including left/right-aligned clears when the sun or a neighbor sits on
      // the outward side) so the twin caption clears its parent without colliding with any globe.
      const dir = place.x >= twinOf.x ? 1 : -1
      const outwardX = dir > 0
        ? Math.max(place.x, twinOf.x + twinOf.radius + 4 + size.width / 2)
        : Math.min(place.x, twinOf.x - twinOf.radius - 4 - size.width / 2)
      const clearBelowY = Math.max(place.y + place.radius + gap, twinOf.y + twinOf.radius + 2)
      const clearAboveY = Math.min(place.y - place.radius - gap - size.height, twinOf.y - twinOf.radius - 2 - size.height)
      const extendRightX = place.x - place.radius + size.width / 2
      const extendLeftX = place.x + place.radius - size.width / 2
      anchors.push(
        [outwardX, place.y + place.radius + gap, 'twin-below'],
        [outwardX, place.y - place.radius - gap - size.height, 'twin-above'],
        [place.x, clearBelowY, 'twin-clear-below'],
        [place.x, clearAboveY, 'twin-clear-above'],
        [extendLeftX, clearAboveY, 'twin-clear-above-left'],
        [extendRightX, clearAboveY, 'twin-clear-above-right'],
        [extendLeftX, clearBelowY, 'twin-clear-below-left'],
        [extendRightX, clearBelowY, 'twin-clear-below-right'],
      )
    }
    const [belowX, belowY] = anchors[0]
    const below = { left: belowX - size.width / 2, right: belowX + size.width / 2, top: belowY, bottom: belowY + size.height }
    const belowInGlare = solarClearance(below, captionRows(below, inkSizes)[0]) <= 0
    type Scored = CaptionOption & { solarGap: number }
    const build = (positions: readonly (readonly [number, number, string])[]): Scored[] => {
      const out: Scored[] = []
      for (let pi = 0; pi < positions.length; pi++) {
        const [x, y, anchor] = positions[pi]
        const box = placeCaption(x, y, size, width, height, blockers)
        if (!box || discClearance(box, place) <= 1 || (sun && discClearance(box, sun) <= 1)) continue
        let hitOther = false
        for (let oi = 0; oi < otherBodies.length; oi++) {
          if (discClearance(box, otherBodies[oi]) <= bodyGap) { hitOther = true; break }
        }
        if (hitOther) continue
        const toward: CaptionOption['inline'] = place.x < (box.left + box.right) / 2 ? 'start' : 'end'
        // Above a globe, align ink to the bottom of the hit box first so extra min-height padding
        // sits above the text instead of opening a gap between the caption and its disc.
        const alignments: Pick<CaptionOption, 'inline' | 'blockEnd'>[] = place.y >= box.bottom
          ? [{ blockEnd: true }, { inline: toward, blockEnd: true }, {}, { inline: toward }]
          : [{}, { inline: toward }]
        let brightOption: Scored | undefined
        let pickedClear = false
        for (let ai = 0; ai < alignments.length; ai++) {
          const alignment = alignments[ai]
          const ink = captionRows(box, inkSizes, alignment.inline, alignment.blockEnd)
          // Leave a pixel for placement rounding and the difference between line and glyph bounds.
          let closeEnough = false
          for (let ii = 0; ii < ink.length; ii++) {
            if (discClearance(ink[ii], place) <= nameHeight - 1) { closeEnough = true; break }
          }
          if (!closeEnough) continue
          const solarGap = solarClearance(box, ink[0])
          const centered = Math.abs((box.left + box.right) / 2 - place.x) <= 1
          const side = !centered && (anchor === 'above' || anchor === 'below') ? `${anchor}-shifted` : anchor
          const option: Scored = { box, content, anchor: side, solarGap, ...alignment }
          if (solarGap > 0) { out.push(option); pickedClear = true; break }
          brightOption ??= option
        }
        if (!pickedClear && brightOption) out.push(brightOption)
      }
      return out
    }
    const choices = build(anchors)
    // Compact diagonal positions can fit when the cardinal placements are tied up by
    // another label or globe, especially for close pairs on portrait screens.
    if (content === 'name') {
      const corner = (place.radius + gap) / Math.SQRT2
      choices.push(...build([
        [place.x - corner - size.width / 2, place.y - corner - size.height, 'upper-left'],
        [place.x + corner + size.width / 2, place.y - corner - size.height, 'upper-right'],
        [place.x - corner - size.width / 2, place.y + corner, 'lower-left'],
        [place.x + corner + size.width / 2, place.y + corner, 'lower-right'],
      ]))
    }
    if (belowInGlare && sun) {
      choices.sort((a, b) => b.solarGap - a.solarGap)
      // A diagonal on the outward side can clear a neighbouring caption beside the globe.
      const outward = place.x < sun.x ? place.x - side : place.x + side
      choices.push(...build([[outward, anchors[1][1], 'outward-above'], [outward, belowY, 'outward-below']]))
      // Slide the outward line just above or below the streak if its normal side
      // position is occupied. Keep the slide within one caption height of that side.
      if (streak) {
        const edge = [streak.top - nameHeight - 1, streak.bottom + 1]
        choices.push(...build(edge.filter(y => Math.abs(y - middleY) <= size.height).map((y, i) => [outward, y, i ? 'streak-below' : 'streak-above'] as const)))
      }
    }
    if (content === 'name' && !moon && width <= 650 && height > width) {
      // On a narrow portrait screen a neighbor can cover an anchor's far edge while
      // the space along the same limb is clear. Try a one-line slide with the same hit box.
      const slide = nameHeight
      const aboveY = anchors[1][1]
      choices.push(...build([
        [place.x - slide, belowY, 'below-shift-left'],
        [place.x + slide, belowY, 'below-shift-right'],
        [place.x - slide, aboveY, 'above-shift-left'],
        [place.x + slide, aboveY, 'above-shift-right'],
        [place.x - side, middleY - slide, 'left-shift-up'],
        [place.x - side, middleY + slide, 'left-shift-down'],
        [place.x + side, middleY - slide, 'right-shift-up'],
        [place.x + side, middleY + slide, 'right-shift-down'],
      ]))
    }
    if (wraps) {
      // Lowered and raised by a third and two thirds of a line, within the rule that keeps the
      // name by its disc: a wrap beside a neighbour's name can then start off that name's row, so
      // the two do not read as one (captionLayout prefers a staggered wrap where one is free).
      const step = nameHeight / 3, corner = (place.radius + gap) / Math.SQRT2, slide = nameHeight, aboveY = anchors[1][1]
      const lowY = place.y + corner, highY = place.y - corner - size.height
      const left = place.x - corner - size.width / 2, right = place.x + corner + size.width / 2
      for (const k of [1, 2]) {
        const d = k * step
        choices.push(...build([
          [place.x, belowY + d, `below-drop${k}`], [left, lowY + d, `lower-left-drop${k}`], [right, lowY + d, `lower-right-drop${k}`],
          [place.x - slide, belowY + d, `below-shift-left-drop${k}`], [place.x + slide, belowY + d, `below-shift-right-drop${k}`],
          [place.x, aboveY - d, `above-rise${k}`], [left, highY - d, `upper-left-rise${k}`], [right, highY - d, `upper-right-rise${k}`],
        ]))
      }
      // A wrapped name is a fallback, clear of the glare: captionLayout takes it only for a name
      // that has no other place, so every ordinary placement is kept and returns once it is free.
      for (const { solarGap, ...choice } of choices) {
        const { box } = choice
        if (solarGap <= 0 || wrapped.some(option => option.box.left === box.left && option.box.top === box.top &&
          option.box.right === box.right && option.box.bottom === box.bottom)) continue
        wrapped.push({ ...choice, anchor: `wrap-${choice.anchor}`, fallback: true, wrap: true })
      }
      continue
    }
    for (const { solarGap, ...choice } of choices) {
      const { box } = choice
      if (moon && solarGap <= 0) continue
      const options = solarGap > 0 ? clear : bright
      if (!options.some(option => option.box.left === box.left && option.box.top === box.top &&
          option.box.right === box.right && option.box.bottom === box.bottom)) {
        options.push(solarGap > 0 ? choice : { ...choice, inGlare: true })
      }
    }
    if (content === 'name' && !clear.length && !moon && !twinOf) {
      // Try compact, local rows below and above the limb. The whole name stays
      // within one line of the globe, even at the furthest of the three offsets.
      const furthest = nameHeight - 1.25
      if (furthest > gap) {
        const offsets = [gap, (gap + furthest) * 0.5, furthest]
        for (const side of ['below', 'above'] as const) {
          for (const [step, offset] of offsets.entries()) {
            const top = side === 'below' ? place.y + place.radius + offset : place.y - place.radius - offset - size.height
            const centers = fallbackCenters(place.x, top, size, space, otherBodies, glare, streak)
            for (const [anchor, x] of centers.entries()) {
              if (x === undefined || centers.indexOf(x) !== anchor) continue
              const box = { left: x - size.width / 2, right: x + size.width / 2, top, bottom: top + size.height }
              const blockEnd = side === 'above' ? true : undefined
              const [ink] = captionRows(box, inkSizes, undefined, blockEnd)
              if (discClearance(ink, place) <= nameHeight - 1) {
                fallback.push({ box, content, anchor: `fallback-${side}-${step}-${anchor}`, fallback: true, blockEnd })
              }
            }
          }
        }
      }
    }
  }
  // Keep glare avoidance and collision rules. Prefer a centered vertical relationship even
  // when it needs a shorter caption, with off-axis placements still available in tight scenes.
  if (!moon && !twinOf) {
    clear.sort((a, b) => captionAnchorRank(a) - captionAnchorRank(b))
    bright.sort((a, b) => captionAnchorRank(a) - captionAnchorRank(b))
  }
  return [...clear, ...bright, ...fallback, ...wrapped]
}

function captionAnchorRank(option: CaptionOption): number {
  return option.anchor === 'below' ? 0 : option.anchor === 'above' ? 1
    : /^(above|below)-shift/.test(option.anchor ?? '') ? 2 : 3
}

/**
 * Whether a wrapped name's lines start off the row of every name close beside it (#747: CORECYNE
 * level with MORIRION PRIME, a word space apart, read as one name). Close is within two of its
 * lines across; off the row is half a line or more, by the tops of top-aligned names and the
 * bottoms of names set to the foot of their box.
 */
function offTheirRows(option: CaptionOption, placed: Iterable<CaptionOption>): boolean {
  const { box } = option, line = (box.bottom - box.top) / 2
  for (const other of placed) {
    const o = other.box
    if (o.bottom < box.top || o.top > box.bottom || Math.max(o.left - box.right, box.left - o.right) > 2 * line) continue
    const offset = option.blockEnd && other.blockEnd ? Math.abs(o.bottom - box.bottom) : Math.abs(o.top - box.top)
    if (offset < line / 2) return false
  }
  return true
}

export interface CaptionCandidate {
  id: string
  priority: number
  options: readonly CaptionOption[]
  moon?: boolean
}

const overlaps = (a: CaptionOption, b: CaptionOption): boolean => boxesOverlap(a.box, b.box, CAPTION_SEPARATION)

/** One placement decision, as a string: same key, same side, lines and alignment. */
export const captionKey = (option: CaptionOption): string => `${option.content}|${option.anchor ?? ''}|${option.inline ?? ''}|${option.blockEnd ? 1 : 0}`

/**
 * Keep a caption's previous decision first within its anchor preference, so a name keeps its side
 * and lines while they remain valid (the owner, 26 November 2026: "graceful motion only").
 * Without this the first free option in a fixed order wins every frame, and a name at the edge
 * of a rule flips between sides as the planets orbit. An option it left becomes its first
 * choice again only once the one it holds stops working: that is the hysteresis.
 */
export function preferPrevious(captions: readonly CaptionCandidate[], previous: ReadonlyMap<string, string>): CaptionCandidate[] {
  return captions.map(caption => {
    const key = previous.get(caption.id)
    const index = key === undefined ? -1 : caption.options.findIndex(option => captionKey(option) === key)
    if (index <= 0) return caption
    const options = [...caption.options]; const [kept] = options.splice(index, 1)
    if (kept.fallback) {
      const first = options.findIndex(option => option.fallback)
      options.splice(first < 0 ? options.length : first, 0, kept)
      return { ...caption, options }
    }
    if (caption.moon || caption.id.endsWith(':private')) return { ...caption, options: [kept, ...options] }
    // Keep the current side within its rank. A safe centered position below the globe comes first.
    const rank = captionAnchorRank(kept)
    const insertion = options.findIndex(option => option.fallback || (!!option.inGlare === !!kept.inGlare && captionAnchorRank(option) >= rank))
    options.splice(insertion < 0 ? options.length : insertion, 0, kept)
    return { ...caption, options }
  })
}

/** A compact return can use a legible slot clear of the final and still-drawn captions. */
export function compactCaptionReturn(
  id: string, options: readonly CaptionOption[], planned: ReadonlyMap<string, CaptionOption>, drawnBlocked: (box: ScreenBox) => boolean,
): CaptionOption | undefined {
  return options.find(option => {
    if (option.content !== 'name' || option.inGlare) return false
    const box = option.box
    for (const [other, slot] of planned) {
      if (other !== id && boxesOverlap(box, slot.box, CAPTION_SEPARATION)) return false
    }
    return !drawnBlocked({
      left: box.left - CAPTION_SEPARATION, top: box.top - CAPTION_SEPARATION,
      right: box.right + CAPTION_SEPARATION, bottom: box.bottom + CAPTION_SEPARATION,
    })
  })
}

/** The most option pairs one exhaustive search may test before it gives up (#1166). */
const COMPLETE_SEARCH_WORK = 40000
let conflictMemo = new Uint8Array(0)

/**
 * The first layout, in the captions' order and each caption's own order of preference, that gives
 * every caption one of its offered places with no two overlapping. Undefined when there is none,
 * or when finding out would test more than `limit` pairs. A depth-first search that, after each
 * choice, strikes from every later caption the places that choice blocks, and backs up as soon as
 * one is left with none. Backing up changes the last captions first, so the earlier (higher
 * priority) names keep their preferred places whenever any layout allows it.
 */
function completeLayout(domains: readonly (readonly CaptionOption[])[], limit = COMPLETE_SEARCH_WORK): CaptionOption[] | undefined {
  const n = domains.length
  const start: number[] = [], flat: CaptionOption[] = []
  for (const options of domains) { start.push(flat.length); flat.push(...options) }
  const total = flat.length
  if (conflictMemo.length < total * total) conflictMemo = new Uint8Array(total * total)
  else conflictMemo.fill(0, 0, total * total)
  let work = 0
  // 0 untested, 1 apart, 2 overlapping.
  const clash = (a: number, b: number): boolean => {
    const at = a * total + b
    let memo = conflictMemo[at]
    if (!memo) { memo = overlaps(flat[a], flat[b]) ? 2 : 1; conflictMemo[at] = conflictMemo[b * total + a] = memo }
    return memo === 2
  }
  const pick = new Array<number>(n)
  const search = (v: number, live: readonly (readonly number[])[]): boolean | undefined => {
    if (v === n) return true
    for (const choice of live[v]) {
      const next = live.slice()
      let dead = false
      for (let w = v + 1; w < n && !dead; w++) {
        const kept: number[] = []
        for (const other of live[w]) if (!clash(choice, other)) kept.push(other)
        work += live[w].length
        if (work > limit) return undefined
        next[w] = kept
        dead = !kept.length
      }
      if (dead) continue
      pick[v] = choice
      const found = search(v + 1, next)
      if (found !== false) return found
    }
    return false
  }
  const live = domains.map((options, v) => options.map((_, i) => start[v] + i))
  return search(0, live) ? pick.map(i => flat[i]) : undefined
}

/**
 * Keep priority order for unavoidable suppression. Before giving up, try moving up to three
 * other names. Every successful branch keeps all the earlier names, even if one loses a line.
 * Should that bounded search still leave a planet unnamed, an exhaustive one over the places
 * already offered names it whenever any layout of them can (#1166). One still unnamed after the
 * compact gap filler gets the same search over compact and wrapped places as well.
 */
export function captionLayout(
  captions: readonly CaptionCandidate[],
  reserved?: ReadonlyMap<string, ScreenBox>,
  held?: ReadonlyMap<string, ScreenBox>,
): Map<string, CaptionOption> {
  const hitsBox = (map: ReadonlyMap<string, ScreenBox> | undefined, id: string, box: ScreenBox, sep: number, moving?: string): boolean => {
    if (!map) return false
    for (const [otherId, rbox] of map) if (otherId !== id && otherId !== moving && boxesOverlap(box, rbox, sep)) return true
    return false
  }
  const hitsReserved = (id: string, box: ScreenBox, sep: number, moving?: string): boolean =>
    hitsBox(reserved, id, box, sep, moving) || hitsBox(held, id, box, sep, moving)
  let placed = new Map<CaptionCandidate, CaptionOption>()
  const occupied: CaptionOption[] = []
  const sorted = [...captions].sort((a, b) => Number(!!a.moon) - Number(!!b.moon) || b.priority - a.priority)
  const firstMoon = sorted.findIndex(caption => caption.moon)
  const planetCount = firstMoon < 0 ? sorted.length : firstMoon
  /**
   * #1166: on a phone, a named room's long names left Mire or Alpine unnamed at 18 of 360
   * headings, for up to seven seconds of a turning view, although moving a few other names made
   * room for all of them: the relocation above stops at three moves and 96 tries. Each planet it
   * left out, in priority order, gets an exhaustive search over the ordinary places already
   * offered, which keeps every name placed so far. Before the moons, which never move a planet.
   */
  const nameEveryPlanet = () => {
    if (placed.size === planetCount) return
    for (let ci = 0; ci < planetCount; ci++) {
      const missing = sorted[ci]
      if (placed.has(missing)) continue
      const usable = (caption: CaptionCandidate) => caption.options.filter(option =>
        !option.fallback && !hitsReserved(caption.id, option.box, CAPTION_SEPARATION))
      if (!usable(missing).length) continue
      const group = sorted.slice(0, planetCount).filter(caption => caption === missing || placed.has(caption))
      const found = completeLayout(group.map(usable))
      if (!found) continue
      placed = new Map(group.map((caption, i) => [caption, found[i]]))
    }
    occupied.length = 0
    for (const option of placed.values()) occupied.push(option)
  }
  for (let ci = 0; ci < sorted.length; ci++) {
    if (ci === planetCount) nameEveryPlanet()
    const caption = sorted[ci]
    const separation = caption.moon ? MOON_CLEARANCE : CAPTION_SEPARATION
    const free = (options: readonly CaptionOption[], clearOnly: boolean): CaptionOption | undefined => {
      for (let i = 0; i < options.length; i++) {
        const option = options[i]
        if (option.fallback || (clearOnly && option.inGlare)) continue
        if (hitsReserved(caption.id, option.box, separation)) continue
        let overlap = false
        for (let j = 0; j < occupied.length; j++) {
          if (boxesOverlap(option.box, occupied[j].box, separation)) { overlap = true; break }
        }
        if (!overlap) return option
      }
      return undefined
    }
    const clearSpot = free(caption.options, true)
    if (clearSpot) { placed.set(caption, clearSpot); occupied.push(clearSpot); continue }
    if (caption.moon) continue // A moon cannot move or compact a planet's name.

    let hasClear = false
    let hasGlare = false
    for (let i = 0; i < caption.options.length; i++) {
      if (caption.options[i].fallback) continue
      if (caption.options[i].inGlare) hasGlare = true
      else hasClear = true
    }

    let budget = 96
    const relocate = (
      pending: readonly CaptionCandidate[], current: Map<CaptionCandidate, CaptionOption>,
      fixed: ReadonlySet<CaptionCandidate>, movesLeft: number, clearOnly: boolean,
    ): Map<CaptionCandidate, CaptionOption> | undefined => {
      const [next, ...rest] = pending
      if (!next) return current
      for (const option of next.options) {
        if (option.fallback) continue
        if (clearOnly && option.inGlare && (next === caption || !placed.get(next)?.inGlare)) continue
        if (budget-- <= 0) return
        if (hitsReserved(next.id, option.box, CAPTION_SEPARATION)) continue
        const conflicts = [...current].filter(([, other]) => overlaps(option, other))
        if (conflicts.length > movesLeft || conflicts.some(([other]) => fixed.has(other))) continue
        const draft = new Map(current), moved = conflicts.map(([other]) => other)
        for (const other of moved) draft.delete(other)
        draft.set(next, option)
        const result = relocate([...rest, ...moved], draft, new Set([...fixed, next]), movesLeft - moved.length, clearOnly)
        if (result) return result
      }
    }
    const syncOccupied = () => {
      occupied.length = 0
      for (const opt of placed.values()) occupied.push(opt)
    }
    const clearLayout = hasClear && relocate([caption], placed, new Set(), 3, true)
    if (clearLayout) { placed = clearLayout; syncOccupied(); continue }
    const brightSpot = free(caption.options, false)
    if (brightSpot) { placed.set(caption, brightSpot); occupied.push(brightSpot); continue }
    if (budget > 0) {
      let anyGlare = hasGlare
      if (!anyGlare) {
        outer: for (const other of placed.keys()) {
          for (let i = 0; i < other.options.length; i++) {
            if (other.options[i].inGlare) { anyGlare = true; break outer }
          }
        }
      }
      if (anyGlare) {
        const relocated = relocate([caption], placed, new Set(), 3, false)
        if (relocated) { placed = relocated; syncOccupied() }
      }
    }
  }
  if (planetCount === sorted.length) nameEveryPlanet()
  const out = new Map<string, CaptionOption>()
  for (const [caption, option] of placed) out.set(caption.id, option)
  // Fill a local gap. Rehome at most one neighbour if it can keep the same content
  // and glare class. A reservation can remain until that neighbour's old name fades.
  for (const caption of sorted) {
    if (out.has(caption.id)) continue
    const options = caption.options.filter(option => option.fallback)
    if (!options.length) continue
    const frees = options.filter(option => !hitsReserved(caption.id, option.box, CAPTION_SEPARATION)
      && ![...out.values()].some(other => overlaps(option, other)))
    // A wrapped name off its neighbours' rows where one is free; otherwise the first free place.
    const free = frees.find(option => !option.wrap || offTheirRows(option, out.values())) ?? frees[0]
    if (free) { out.set(caption.id, free); continue }
    for (const option of options) {
      const conflicts = [...out].filter(([, other]) => overlaps(option, other))
      if (conflicts.length !== 1) continue
      const [[neighborId, current]] = conflicts
      const neighbor = sorted.find(other => other.id === neighborId)
      if (!neighbor || neighbor.moon || current.fallback || hitsReserved(caption.id, option.box, CAPTION_SEPARATION, neighborId)) continue
      const alternate = neighbor.options.find(alt => !alt.fallback && alt.content === current.content
        && (!alt.inGlare || !!current.inGlare) && !overlaps(alt, option)
        && !hitsReserved(neighborId, alt.box, CAPTION_SEPARATION)
        && ![...out].some(([id, other]) => id !== neighborId && overlaps(alt, other)))
      if (!alternate) continue
      out.set(neighborId, alternate)
      out.set(caption.id, option)
      break
    }
  }
  // Last, a planet still unnamed: the same exhaustive search over every place offered, compact and
  // wrapped ones too (#1166: at every phone heading where the ordinary places could not name
  // Alpine or Mire, a layout with one compact name could). Each named planet tries the place it
  // has first, so names move only when they must. A moon's name gives way to a planet's.
  for (let ci = 0; ci < planetCount; ci++) {
    const missing = sorted[ci]
    if (out.has(missing.id)) continue
    const moons: CaptionOption[] = []
    for (let mi = planetCount; mi < sorted.length; mi++) { const moon = out.get(sorted[mi].id); if (moon) moons.push(moon) }
    const usable = (caption: CaptionCandidate, besideMoons: boolean) => {
      const current = out.get(caption.id)
      const options = caption.options.filter(option => option !== current && !hitsReserved(caption.id, option.box, CAPTION_SEPARATION) &&
        (!besideMoons || !moons.some(moon => boxesOverlap(option.box, moon.box, MOON_CLEARANCE))))
      return current ? [current, ...options] : options
    }
    const group = sorted.slice(0, planetCount).filter(caption => caption === missing || out.has(caption.id))
    const found = completeLayout(group.map(caption => usable(caption, true))) ?? (moons.length ? completeLayout(group.map(caption => usable(caption, false))) : undefined)
    if (!found) continue
    group.forEach((caption, i) => out.set(caption.id, found[i]))
    for (let mi = planetCount; mi < sorted.length; mi++) {
      const id = sorted[mi].id, moon = out.get(id)
      if (moon && found.some(option => boxesOverlap(option.box, moon.box, MOON_CLEARANCE))) out.delete(id)
    }
  }
  // #1349: a fading neighbour's held box must not leave a planet unnamed (which would hold its
  // own fading box and cascade across a turning view). Any planet still unnamed gets a final
  // search that keeps already-placed names first in their domains and respects hard `reserved`
  // boxes, while allowing placements over fading `held` boxes (sequenced below half opacity).
  if (held?.size) {
    for (let ci = 0; ci < planetCount; ci++) {
      const missing = sorted[ci]
      if (out.has(missing.id)) continue
      const moons: CaptionOption[] = []
      for (let mi = planetCount; mi < sorted.length; mi++) { const moon = out.get(sorted[mi].id); if (moon) moons.push(moon) }
      const usable = (caption: CaptionCandidate, allowFallback: boolean, besideMoons: boolean) => {
        const current = out.get(caption.id)
        const clear: CaptionOption[] = [], overHeld: CaptionOption[] = []
        for (const option of caption.options) {
          if (option === current) continue
          if (!allowFallback && option.fallback) continue
          if (hitsBox(reserved, caption.id, option.box, CAPTION_SEPARATION)) continue
          if (besideMoons && moons.some(moon => boxesOverlap(option.box, moon.box, MOON_CLEARANCE))) continue
          if (hitsBox(held, caption.id, option.box, CAPTION_SEPARATION)) overHeld.push(option)
          else clear.push(option)
        }
        return current ? [current, ...clear, ...overHeld] : [...clear, ...overHeld]
      }
      const group = sorted.slice(0, planetCount).filter(caption => caption === missing || out.has(caption.id))
      const found = completeLayout(group.map(caption => usable(caption, false, true)))
        ?? (moons.length ? completeLayout(group.map(caption => usable(caption, false, false))) : undefined)
        ?? completeLayout(group.map(caption => usable(caption, true, true)))
        ?? (moons.length ? completeLayout(group.map(caption => usable(caption, true, false))) : undefined)
      if (!found) continue
      group.forEach((caption, i) => out.set(caption.id, found[i]))
      for (let mi = planetCount; mi < sorted.length; mi++) {
        const id = sorted[mi].id, moon = out.get(id)
        if (moon && found.some(option => boxesOverlap(option.box, moon.box, MOON_CLEARANCE))) out.delete(id)
      }
    }
    // If keeping earlier held-avoiding placements still hit the search work limit and left a
    // planet unnamed, fall back to the natural unheld layout (respecting hard `reserved`) so
    // fading held boxes can never reduce the number of named planets (#1349).
    let outPlanets = 0
    for (let ci = 0; ci < planetCount; ci++) if (out.has(sorted[ci].id)) outPlanets++
    if (outPlanets < planetCount) {
      const unheld = captionLayout(captions, reserved)
      let unheldPlanets = 0
      for (let ci = 0; ci < planetCount; ci++) if (unheld.has(sorted[ci].id)) unheldPlanets++
      if (unheldPlanets > outPlanets) return unheld
    }
  }
  return out
}
