import { expect } from 'vitest'
import type { BufferGeometry } from 'three/webgpu'

/** Linear vertex colour integrated over the triangles facing an orthographic
 * observer. Projected area is half the cross product along the view axis.
 * Measure the same rest pose for each level, without any light or fog. */
export function projectedColour(geometries: readonly BufferGeometry[], view: 'x' | 'y' | 'z'): number[] {
  let area = 0, red = 0, green = 0, blue = 0
  const u = view === 'x' ? 1 : view === 'y' ? 2 : 0
  const v = (u + 1) % 3
  for (const geometry of geometries) {
    const { position, color } = geometry.attributes
    const index = geometry.getIndex()!
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
      const x = position.getComponent(a, u), y = position.getComponent(a, v)
      const weight = (position.getComponent(b, u) - x) * (position.getComponent(c, v) - y)
        - (position.getComponent(b, v) - y) * (position.getComponent(c, u) - x)
      if (weight <= 0) continue
      area += weight
      red += weight * (color.getX(a) + color.getX(b) + color.getX(c))
      green += weight * (color.getY(a) + color.getY(b) + color.getY(c))
      blue += weight * (color.getZ(a) + color.getZ(b) + color.getZ(c))
    }
  }
  if (!(area > 0)) throw new Error('Animal missing from the projected view')
  return [red, green, blue].map(sum => sum / (3 * area))
}

/** A level change may lose a fine marking, but must preserve its share of the colour. */
export function expectSteadyColour(name: string, levels: BufferGeometry[][], side: 'x' | 'z') {
  for (const axis of [side, 'y'] as const) {
    const [close, middle, far] = levels.map(parts => projectedColour(parts, axis))
    for (const [level, tint] of [middle, far].entries()) {
      close.forEach((reference, channel) => {
        const where = [name, axis === 'y' ? 'above' : 'side', level ? 'far' : 'middle', 'RGB'[channel]].join(' ')
        expect.soft(Math.abs(tint[channel] - reference), where).toBeLessThanOrEqual(.06 * reference)
      })
    }
  }
}
