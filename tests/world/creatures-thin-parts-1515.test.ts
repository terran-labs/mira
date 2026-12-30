import { Group, SkinnedMesh, Vector3, type BufferGeometry } from 'three/webgpu'
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { flamingo, plumages } from '../../src/world/creatures/drylandFauna/flamingos/model'
import { fennecFox } from '../../src/world/creatures/drylandFauna/models/fennecFox'
import { greatBlueHeron } from '../../src/world/creatures/mireFauna/models/heron'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { riverOtter } from '../../src/world/creatures/worldFauna/freshwater'
import { materials, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'

// A complete marked tube starts at the origin of its own UV strip. The
// flamingo's neck is only partly marked and belongs to the torso's strip.
function strokes(geometry: BufferGeometry) {
  const { color, normal, position, uv } = geometry.attributes
  const ends: Vector3[] = []
  let tracing = false
  for (let i = 0; i < color.count; i++) {
    if (color.getX(i) >= 0 || uv.getY(i) !== 0) continue
    const start = uv.getX(i) === 0
    if (!start && !tracing) continue
    let next = i + 1
    while (next < color.count && color.getX(next) < 0 && uv.getX(next) === uv.getX(i) && uv.getY(next) > 0) next++
    // The seam repeats the first point. Average each side just once.
    const center = new Vector3(), radial = new Vector3(), direction = new Vector3()
    for (let j = i; j < next - 1; j++) center.add(radial.fromBufferAttribute(position, j))
    center.divideScalar(next - i - 1)
    for (let j = i; j < next; j++) {
      radial.fromBufferAttribute(position, j).sub(center).normalize()
      // Caps must not pull the shader's widening direction down the leg.
      expect(direction.fromBufferAttribute(normal, j).dot(radial)).toBeGreaterThan(.99)
    }
    tracing = next < color.count && color.getX(next) < 0 && uv.getX(next) > 0
    if (start || !tracing) ends.push(center)
  }
  return ends
}

const cast: [string, number, (coat: Coat, root: Group) => void][] = [
  ['flamingo', 2, (coat, root) => drain(flamingo(coat, root, plumages[0]))],
  ['heron', 2, greatBlueHeron],
  ['fennec', 6, fennecFox],
  ['otter', 10, riverOtter],
]

it.each(cast)('keeps every phone %s stroke attached at both ends through all detail levels', (name, count, sculpt) => {
  const top = new Group(), root = new Group(), batch = new FaunaBatch(), palette = materials(true)
  root.name = name
  top.add(root)
  try {
    sculpt({ mobile: true, batch, palette, random: randomStream(1515) }, root)
    batch.build(top, palette.fur, palette.polished, false)
    expect(palette.fur.positionNode).toBeTruthy()
    let near: Vector3[] | undefined
    for (const level of [0, 1, 2]) {
      root.userData.level = level
      batch.sync()
      const coat = top.children.find((m): m is SkinnedMesh =>
        m instanceof SkinnedMesh && m.visible && m.material === palette.fur)!
      const ends = strokes(coat.geometry)
      expect(ends).toHaveLength(count * 2)
      near ??= ends
      for (const [i, end] of ends.entries()) expect(end.distanceTo(near[i])).toBeLessThan(.00001)
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})
