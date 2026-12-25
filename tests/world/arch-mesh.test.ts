/**
 * World arch (#993): what must stay true of the monolith's three looks.
 *
 * The bugs these catch: a vehicle that cannot drive through because stone or a collider stands in
 * the opening; a mesh with a non-finite vertex or a bad index (a crash or a spike across the
 * screen); a world whose glyph is missing from the sign; a floor plate off the forecourt.
 */
import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS, archOpeningOutlineBottom, archRingGap, type ArchLook } from '../../src/world/arch/contract'
import { archDesignation, glyphStrokes, textStrokes } from '../../src/world/arch/archGlyphs'
import { type ArchWorld, archOpeningTop, buildArchShape } from '../../src/world/arch/archShapes'

const LOOKS: readonly ArchLook[] = [0, 1, 2]
const HW = ARCH_OPENING_WIDTH / 2, HH = ARCH_OPENING_HEIGHT / 2

const SITES: readonly { name: string; world: ArchWorld }[] = [
  { name: 'level ground', world: { look: 2, designation: 'VELMORA-0417' } },
  { name: 'a slope', world: { look: 9, designation: 'MARS-0098', groundDrop: 1.2, ground: (x, z) => -1.2 - z * 0.08 + x * 0.03 } },
  // A bed four metres under the sill that rises to a shore fifty metres out on both sides.
  { name: 'a wet site', world: { look: 3, designation: 'OSTRATHE IV-2210', wet: true, ground: (_x, z) => Math.min(0.5, -4 + Math.max(0, Math.abs(z) - 20) * 0.12) } },
]

/** Does the box contain the point, or overlap a ball centred there? */
function insideBox(p: readonly [number, number, number], box: { p: readonly number[]; h: readonly number[]; q?: readonly number[] }, radius = 0): boolean {
  let x = p[0] - box.p[0], y = p[1] - box.p[1], z = p[2] - box.p[2]
  if (box.q) {
    // Turn the point by the conjugate, into the box's axes.
    const qx = -box.q[0], qy = -box.q[1], qz = -box.q[2], qw = box.q[3]
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x)
    const rx = x + qw * tx + (qy * tz - qz * ty), ry = y + qw * ty + (qz * tx - qx * tz), rz = z + qw * tz + (qx * ty - qy * tx)
    x = rx; y = ry; z = rz
  }
  if (radius > 0) {
    const dx = Math.max(0, Math.abs(x) - box.h[0])
    const dy = Math.max(0, Math.abs(y) - box.h[1])
    const dz = Math.max(0, Math.abs(z) - box.h[2])
    return dx * dx + dy * dy + dz * dz < radius * radius - 1e-6
  }
  return Math.abs(x) < box.h[0] && Math.abs(y) < box.h[1] && Math.abs(z) < box.h[2]
}

/** The closest point of every projected edge to the centre of the round window.
 * A check of just the vertices misses a chord that cuts into the view. */
function checkClear(position: Float32Array, index: Uint32Array, shiftY = 0): void {
  const centreY = ARCH_RING_CENTRE_Y
  for (let i = 0; i < index.length; i++) {
    const a = index[i] * 3, b = index[i % 3 === 2 ? i - 2 : i + 1] * 3
    const ax = position[a], ay = position[a + 1] + shiftY - centreY
    const dx = position[b] - ax, dy = position[b + 1] - position[a + 1]
    // Skip the paving and floor marks. These lie outside the stone's throat.
    if (Math.max(ay, ay + dy) + centreY <= -HH + 0.05) continue
    const lengthSq = dx * dx + dy * dy
    const t = lengthSq ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lengthSq)) : 0
    if (archRingGap(ax + t * dx, ay + t * dy + centreY) > 1e-4) {
      throw new Error(`edge clips the destination at ${ax + t * dx}, ${ay + t * dy + centreY}`)
    }
  }
}

describe('world arch monolith', () => {
  for (const look of LOOKS) for (const site of SITES) {
    const shape = buildArchShape(look, site.world)

    it(`look ${look} on ${site.name}: every detail level is finite and well indexed`, () => {
      for (const lod of shape.lods) {
        const count = lod.position.length / 3
        expect(count).toBeGreaterThan(0)
        expect(lod.index.length % 3).toBe(0)
        expect(lod.normal.length).toBe(lod.position.length)
        expect(lod.color.length).toBe(lod.position.length)
        expect(lod.surf.length).toBe(lod.position.length)
        expect(lod.mark.length).toBe(count)
        expect(lod.bed.length).toBe(count)
        for (const a of [lod.position, lod.normal, lod.color, lod.surf, lod.mark, lod.bed]) {
          for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error(`non-finite value at ${i}`)
        }
        for (let i = 0; i < lod.index.length; i++) if (lod.index[i] >= count) throw new Error(`index ${lod.index[i]} past ${count} vertices`)
      }
    })

    it(`look ${look} on ${site.name}: nothing drawn stands in the opening`, () => {
      expect(shape.aperture.depth).toBeGreaterThanOrEqual(3)
      for (const lod of shape.lods) checkClear(lod.position, lod.index)
    })

    it(`look ${look} on ${site.name}: a jet in its default Zorb clears the throat`, () => {
      const radius = 5.95 // Jet clearance specified in the opening contract.
      expect(archRingGap(0, radius - HH)).toBeGreaterThanOrEqual(radius)
      for (const box of shape.colliders) {
        if (box.kind !== 'box') continue
        const z = Math.max(-shape.aperture.depth / 2, Math.min(shape.aperture.depth / 2, box.p[2]))
        if (insideBox([0, radius - HH, z], box, radius)) throw new Error(`Zorb hits box at ${box.p}`)
      }
    })

    it(`look ${look} on ${site.name}: no collider stands in the opening or over the forecourt`, () => {
      expect(shape.colliders.length).toBeGreaterThan(0)
      // Each convex segment must lie beyond a tangent to the opening. Checking
      // the whole hull also proves that the jet's ball cannot snag on an edge.
      const hulls = shape.colliders.filter(c => c.kind === 'hull')
      expect(hulls.length).toBeGreaterThan(0)
      for (const hull of hulls) {
        const pts = hull.points!
        const cy = hull.p[1] - ARCH_RING_CENTRE_Y
        let x = 0, y = 0
        for (let i = 0; i < pts.length; i += 3) {
          x += pts[i] + hull.p[0]
          y += pts[i + 1] + cy
        }
        const len = Math.hypot(x, y)
        for (let i = 0; i < pts.length; i += 3) {
          const projection = (x * (pts[i] + hull.p[0]) + y * (pts[i + 1] + cy)) / len
          if (!(projection >= ARCH_RING_RADIUS - 1e-4)) throw new Error(`hull intrudes at radius ${projection}`)
        }
      }
      const boxes = shape.colliders.filter(c => c.kind === 'box')
      for (let x = -HW + 0.2; x <= HW - 0.2; x += 1.1) {
        for (let y = archOpeningOutlineBottom(x) + 0.2; y <= archOpeningTop(x) - 0.2; y += 0.9) {
          for (let z = -6; z <= 14; z += 1) {
            const hit = boxes.find(col => insideBox([x, y, z], col))
            if (hit) throw new Error(`collider at ${hit.p.join(', ')} holds ${x.toFixed(1)}, ${y.toFixed(1)}, ${z}`)
          }
        }
      }
    })

    it(`look ${look} on ${site.name}: the sill is solid and the plates lie on it`, () => {
      // A wheel on the sill line and on each plate has a collider just under it.
      const under = (x: number, z: number): boolean => shape.colliders.some(col => col.kind === 'box' && insideBox([x, -HH - 0.2, z], col))
      expect(under(0, 0)).toBe(true)
      expect(shape.plates.map(p => p.dir)).toEqual([-1, 1])
      for (const plate of shape.plates) {
        expect(plate.centre[1]).toBeCloseTo(-HH, 5)
        expect(under(plate.centre[0], plate.centre[2])).toBe(true)
        // Clear of the driving line through the middle of the opening.
        expect(Math.abs(plate.centre[0]) - plate.radius).toBeGreaterThan(2)
      }
      for (const [x, y] of shape.aperture.outline) {
        expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true)
      }
    })
  }

  it('every world has a glyph on the sign, and the plate can spell a designation', () => {
    for (const recipe of RECIPE_IDS) {
      const strokes = glyphStrokes(recipe)
      expect(strokes.length, recipe).toBeGreaterThan(0)
      for (const stroke of strokes) {
        expect(stroke.pts.length).toBeGreaterThan(1)
        for (const [x, y] of stroke.pts) {
          if (!(Math.abs(x) <= 0.6 && Math.abs(y) <= 0.6)) throw new Error(`${recipe}: glyph point ${x}, ${y} outside its box`)
        }
      }
    }
    const line = archDesignation('Ostrathe IV', 12345)
    expect(line).toMatch(/^OSTRATHE IV-\d{4}$/)
    const { strokes, width } = textStrokes(line)
    expect(width).toBeGreaterThan(0)
    // Every character but the space is cut.
    expect(strokes.length).toBeGreaterThanOrEqual(line.replace(/ /g, '').length)
  })
})
