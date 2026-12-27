import { type BufferGeometry, Color, MathUtils, Triangle, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { buildFernGeometry } from '../../src/world/terrain/ArchipelagoFerns'
import { grow as desert } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { grow as fire, species as firePlants } from '../../src/world/terrain/fireFlora/plants'
import { grow as mire, species as mirePlants } from '../../src/world/terrain/mireFlora/flora'
import { bloomGeometry } from '../../src/world/terrain/starBloom/bloomGeometry'
import { grow, species } from '../../src/world/terrain/tropicFlora/tropicSpecies'

// A branch can jump to the other side of a tree without changing its bounding box.
// Project the indexed triangles into 5 cm cells, counting overlapping leaves just once.
function silhouette(g: BufferGeometry, angle: number) {
  const p = g.attributes.position, indices = g.index!.array
  const c = Math.cos(angle), s = Math.sin(angle)
  const x = (i: number) => (c * p.getX(i) + s * p.getZ(i)) / .05
  const y = (i: number) => p.getY(i) / .05
  const cells = new Set<number>()
  for (let i = 0; i < indices.length; i += 3) {
    const ax = x(indices[i]), ay = y(indices[i])
    const bx = x(indices[i + 1]), by = y(indices[i + 1])
    const cx = x(indices[i + 2]), cy = y(indices[i + 2])
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) continue
    const right = Math.max(ax, bx, cx), top = Math.max(ay, by, cy)
    for (let row = Math.floor(Math.min(ay, by, cy)); row <= top; row++) {
      for (let col = Math.floor(Math.min(ax, bx, cx)); col <= right; col++) {
        const dx = col + .5 - ax, dy = row + .5 - ay
        const u = (dx * (cy - ay) - dy * (cx - ax)) / area
        const v = (dy * (bx - ax) - dx * (by - ay)) / area
        if (u >= 0 && v >= 0 && u + v <= 1) cells.add(row * 4096 + col)
      }
    }
  }
  return cells
}

type Leaf = (g: BufferGeometry, a: number, b: number, c: number) => boolean
type Switch = 'near to middle' | 'middle to far' | 'both'
type Canopy = { leaf: Leaf, area: Switch, tint: Switch }
const tropicLeaf: Leaf = (g, i) => g.attributes.uv.getY(i) < .5
const crownPetal: Leaf = ({ attributes: { tissue } }, a, b, c) => {
  // The vein grows along a petal. The nectar well has a constant vein.
  const vein = tissue.getZ(a)
  return vein > 0 && (vein !== tissue.getZ(b) || vein !== tissue.getZ(c))
}

// Losing the darker lower leaves can brighten a whole grove without changing its
// shape. Weight the leaf tint by surface area so adding rows does not change it.
function crownTint(g: BufferGeometry, leaf: Leaf) {
  const { position, pigment, color = pigment } = g.attributes, indices = g.index!.array
  const face = new Triangle(), sum = new Vector3(), tint = new Vector3()
  let area = 0
  for (let i = 0; i < indices.length; i += 3) {
    if (!leaf(g, indices[i], indices[i + 1], indices[i + 2])) continue
    face.a.fromBufferAttribute(position, indices[i])
    face.b.fromBufferAttribute(position, indices[i + 1])
    face.c.fromBufferAttribute(position, indices[i + 2])
    const weight = face.getArea()
    for (let j = i; j < i + 3; j++) sum.addScaledVector(tint.fromBufferAttribute(color, indices[j]), weight / 3)
    area += weight
  }
  return new Color(sum.x / area, sum.y / area, sum.z / area).convertLinearToSRGB().toArray()
}

function checkTransitions(kind: string, levels: BufferGeometry[], canopy?: Canopy) {
  try {
    for (let i = 1; i < levels.length; i++) {
      let shared = 0, total = 0, previous = 0
      for (let view = 0; view < 4; view++) {
        const angle = view * Math.PI / 4
        const a = silhouette(levels[i - 1], angle), b = silhouette(levels[i], angle)
        for (const cell of a) if (b.has(cell)) shared++
        total += a.size + b.size
        previous += a.size
      }
      // Leave two points below the 92 percent design target for sampling at the edges.
      expect(shared / (total - shared), `${kind} from level ${i - 1} to ${i}`).toBeGreaterThanOrEqual(.9)
      const change = i === 1 ? 'near to middle' : 'middle to far'
      if (canopy && (canopy.area === 'both' || canopy.area === change)) {
        const ratio = (total - previous) / previous
        expect(Math.abs(ratio - 1), `${kind} ${change} area`).toBeLessThanOrEqual(.05)
      }
      if (canopy && (canopy.tint === 'both' || canopy.tint === change)) {
        const before = crownTint(levels[i - 1], canopy.leaf), after = crownTint(levels[i], canopy.leaf)
        for (const [channel, value] of before.entries())
          expect(Math.abs(value - after[channel]), `${kind} ${change} leaf colour`).toBeLessThan(.08)
      }
    }
  } finally {
    for (const g of levels) g.dispose()
  }
}

// Sample bloomSurface at time zero. Each whorl opens on its own schedule
// and the petals bow highest between the two stored poses.
function starBloom(level: 'mid' | 'far', phase: number) {
  const g = bloomGeometry(level)
  const { position, openPosition, motion } = g.attributes
  const opening = .5 + .5 * Math.sin(phase)
  const p = new Vector3(), target = new Vector3()
  for (let i = 0; i < position.count; i++) {
    const delay = motion.getX(i), wave = motion.getW(i) + phase
    const f = MathUtils.smoothstep(opening, delay, delay + .58)
    const arch = motion.getY(i) * f * (1 - f) * 4, flex = motion.getZ(i) * f
    p.fromBufferAttribute(position, i).lerp(target.fromBufferAttribute(openPosition, i), f)
    position.setXYZ(i, p.x + Math.sin(wave) * flex, p.y + arch + Math.cos(wave * .73) * .46 * flex,
      p.z + Math.cos(wave * 1.21) * flex)
  }
  return g
}

it('keeps the same plant in view as the player approaches', () => {
  for (const kind of [0, 1]) checkTransitions(species[kind], [grow(kind, 0), grow(kind, 1), grow(kind, 2)],
    { leaf: tropicLeaf, area: 'middle to far', tint: 'middle to far' })
  checkTransitions('cascade fern', [buildFernGeometry('near'), buildFernGeometry('middle'), buildFernGeometry('far')])
  // Both groves use seed 802. Fire bakes the three taller species from their near meshes.
  for (const kind of firePlants) {
    const levels = [fire(kind, 0, 802), fire(kind, 1, 802)]
    if (kind === 'rosette') levels.push(fire(kind, 2, 802))
    checkTransitions(kind, levels)
  }
  for (const kind of mirePlants) {
    const levels = [mire(kind, 0, 802), mire(kind, 1, 802), mire(kind, 2, 802)]
    checkTransitions(kind, levels, kind === 'crown' ? { leaf: crownPetal, area: 'both', tint: 'both' } : undefined)
  }
  const desertLeaves: [Parameters<typeof desert>[0], Leaf][] = [
    ['Sunvault', ({ attributes: { uv } }, i) => uv.getX(i) < .5 && uv.getY(i) > .5],
    ['Dawnwheel', ({ attributes: { uv } }, i) => uv.getX(i) > .5 && uv.getY(i) < .5],
    ['Ember Harp', ({ attributes: { uv, sap } }, i) => uv.getX(i) > .5 && uv.getY(i) > .5 && sap.getW(i) < 1],
  ]
  for (const [kind, leaf] of desertLeaves) {
    checkTransitions(kind, [desert(kind, 0, 802), desert(kind, 1, 802), desert(kind, 2, 802)], { leaf, area: 'both', tint: 'both' })
  }
  for (const [pose, phase] of [['bud', -Math.PI / 2], ['opening', 0], ['open', Math.PI / 2]] as const) {
    checkTransitions('star-bloom ' + pose, [starBloom('mid', phase), starBloom('far', phase)])
  }
})
