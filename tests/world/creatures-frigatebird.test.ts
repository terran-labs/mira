import { Group, Matrix4, SkinnedMesh, Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { frigatebird } from '../../src/world/creatures/tropicBirds/frigatebird'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

it.each([false, true])('keeps the frigatebird’s long wings and open fork across distances, mobile %s', mobile => {
  const top = new Group(), batch = new FaunaBatch(), palette = materials(mobile)
  const coat = { mobile, batch, palette, random: randomStream(1171) }
  const birds = [0, 1].map(i => {
    const root = new Group()
    root.name = 'Glider ' + i
    top.add(root)
    return { root, model: batch.alike(frigatebird, () => frigatebird(coat, root, i)) }
  })
  batch.build(top, palette.fur, palette.polished, false)
  try {
    const meshes = top.children.filter((m): m is SkinnedMesh => m instanceof SkinnedMesh)
    const at = (t: number, level: number) => {
      for (const { root, model } of birds) {
        root.userData.level = level
        model.pose(t)
      }
      batch.sync()
      top.updateMatrixWorld(true)
      const pair = meshes.filter(m => m.visible)
      expect(pair).toHaveLength(2)
      expect(pair[0].geometry).toBe(pair[1].geometry)
      expect(pair[0].skeleton).not.toBe(pair[1].skeleton)
      return pair.map(m => {
        const place = skinPlacer(m, new Matrix4())
        return Array.from({ length: m.geometry.attributes.position.count }, (_, i) => place(i, new Vector3()))
      })
    }
    // Two gliders can be in different phases even though they wear one skin.
    const clock = 19 * 94000000
    for (const level of [0, 1, 2]) {
      const [glide] = at(clock, level)
      const span = birds[0].model.span
      for (const side of [-1, 1]) {
        const wing = glide.filter(v => side * v.z > .4)
        expect(Math.max(...wing.map(v => side * v.z))).toBeCloseTo(span / 2, 2)
        const leading = Math.max(...wing.map(v => v.x))
        const tip = wing.reduce((a, b) => side * a.z > side * b.z ? a : b)
        expect(leading - tip.x).toBeGreaterThan(.3)
        expect(glide.some(v => v.x < -.62 && side * v.z > .15)).toBe(true)
      }
      expect(glide.some(v => v.x < -.48 && Math.abs(v.z) < .06)).toBe(false)
      // Compare the two birds at the same moment. Only the male shows red
      // below his neck, and a change in detail must not take it away.
      const display = at(13, level)
      const paint = meshes.find(m => m.visible)!.geometry.attributes.color
      const visibleRed = (points: Vector3[]) => points.some((v, i) =>
        v.y < -.06 && paint.getX(i) > 2 * paint.getY(i))
      expect(display.map(visibleRed)).toEqual([true, false])
      const high = at(clock + .37, level), low = at(clock + 1.02, level)
      const height = (v: Vector3[]) => Math.max(...v.map(p => p.y))
      expect(height(high[0])).toBeGreaterThan(height(high[1]) + .4)
      expect(Math.min(...low[0].map(v => v.y))).toBeLessThan(-.35)
      const again = at(clock, level)[0]
      expect(again.every((v, i) => v.equals(glide[i]) && Number.isFinite(v.lengthSq()))).toBe(true)
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})
