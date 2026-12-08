// Watched curve subtrees (src/world/curve.ts markWatchedCurveTree): a vehicle is walked in full
// only when something under it changed. Bug it catches: a swapped or added material drawn
// unbent on a round world, or culling left on, because the change went unnoticed.
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { curveWatchCounts, markWatchedCurveTree, syncCurveObject } from '../../src/world/curve'

const bent = (m: T.Material) => (m as T.Material & { curved?: boolean }).curved === true
function vehicle() {
  const root = new T.Group(), body = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial()), part = new T.Group()
  const wheel = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial())
  part.add(wheel); root.add(body, part)
  markWatchedCurveTree(root)
  return { root, body, part, wheel }
}

describe('watched curve subtrees', () => {
  it('walks once, then skips while nothing under it changes', () => {
    const { root, body, wheel } = vehicle()
    expect(syncCurveObject(root, true)).toBe(4)
    expect(bent(body.material as T.Material) && bent(wheel.material as T.Material)).toBe(true)
    expect(body.frustumCulled).toBe(false)
    const skips = curveWatchCounts.skips
    expect(syncCurveObject(root, true)).toBe(0)
    expect(syncCurveObject(root, true)).toBe(0)
    expect(curveWatchCounts.skips - skips).toBe(2)
  })

  it('bends a material swapped onto a part the same frame', () => {
    const { root, wheel } = vehicle()
    syncCurveObject(root, true)
    const tier = new T.MeshPhysicalMaterial()
    wheel.material = tier
    expect(syncCurveObject(root, true)).toBeGreaterThan(0)
    expect(bent(tier)).toBe(true)
    expect(syncCurveObject(root, true)).toBe(0)
  })

  it('sees an element of a material array replaced in place', () => {
    const { root, body } = vehicle()
    const multi = body as unknown as { material: T.Material[] }
    multi.material = [new T.MeshStandardMaterial(), new T.MeshStandardMaterial()]
    syncCurveObject(root, true)
    const next = new T.MeshStandardMaterial()
    multi.material[1] = next
    expect(syncCurveObject(root, true)).toBeGreaterThan(0)
    expect(bent(next)).toBe(true)
  })

  it('bends and unculls a part added anywhere under it, and notices removals', () => {
    const { root, part } = vehicle()
    syncCurveObject(root, true)
    const ghost = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial())
    part.add(ghost)
    expect(syncCurveObject(root, true)).toBeGreaterThan(0)
    expect(bent(ghost.material as T.Material)).toBe(true)
    expect(ghost.frustumCulled).toBe(false)
    // A part built off the tree and added whole: its inner nodes are walked too.
    const pose = new T.Group(), inner = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial())
    pose.add(inner); ghost.add(pose)
    syncCurveObject(root, true)
    expect(bent(inner.material as T.Material)).toBe(true)
    part.remove(ghost)
    expect(syncCurveObject(root, true)).toBeGreaterThan(0)
    expect(syncCurveObject(root, true)).toBe(0)
  })

  it('walks again when culling is turned back on, and restores it on a flat world', () => {
    const { root, body } = vehicle()
    syncCurveObject(root, true)
    body.frustumCulled = true
    expect(syncCurveObject(root, true)).toBeGreaterThan(0)
    expect(body.frustumCulled).toBe(false)
    expect(syncCurveObject(root, false)).toBeGreaterThan(0)
    expect(body.frustumCulled).toBe(true)
    expect(syncCurveObject(root, false)).toBe(0)
  })
})
