/**
 * The light of a Land brush lies on the ground (#1822). The owner, 31 December 2026: "The glow should
 * of course drape over the surface of existing terrain rather than just intersecting it like our
 * current ring does." Bugs these catch: light cut by a slope or left hanging where the ground has
 * gone down, light a world away from a cursor at the tile's edge, and a shader built in view.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { MAX_BRUSH, MIN_BRUSH } from '../../src/world/terrain/sculpt'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { BrushGlow } from '../../src/build/brushGlow'

const SIZE = 2048, CELL = 4
function glow(eye = [0, 200, 0]) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.fromArray(eye)
  let ready = () => {}
  const light = new BrushGlow({ scene, camera, buildsAside: true, warmHiddenMeshes: (_: THREE.Mesh[], done?: () => void) => { ready = done!; return () => {} } } as never)
  // Made, as it is the first time the Build card asks for it.
  void light.mesh
  /** Every corner that is drawn, in the world. */
  const corners = () => {
    const { geometry, position } = light.mesh, at = geometry.getAttribute('position'), index = geometry.index!
    return [...new Set(Array.from({ length: geometry.drawRange.count }, (_, i) => index.getX(i)))].map(i => new THREE.Vector3().fromBufferAttribute(at, i).add(position))
  }
  return { scene, light, corners, ready: () => ready() }
}
const wrap = (v: number) => ((v + SIZE / 2) % SIZE + SIZE) % SIZE - SIZE / 2
const hills = (x: number, z: number) => 30 * Math.sin(wrap(x) / 23) + 18 * Math.cos(wrap(z) / 31)

describe('the light of a Land brush', () => {
  it('shows nothing until its shader is there, and takes its place in the water order', () => {
    const { scene, light, ready } = glow()
    expect(scene.children).toContain(light.mesh)
    light.show({ x: 0, z: 0, r: 30 }, hills, CELL, SIZE)
    expect(light.mesh.visible).toBe(false)
    ready()
    light.show({ x: 0, z: 0, r: 30 }, hills, CELL, SIZE)
    expect(light.mesh.visible).toBe(true)
    light.show(null, hills, CELL, SIZE)
    expect(light.mesh.visible).toBe(false)
    expect(trackedAcrossWater().get(light.mesh)).toBe('above')
  })

  it('is built under the entry\'s cover where a browser cannot build it beside the game, and elsewhere only once a brush is taken up', () => {
    for (const buildsAside of [true, false]) {
      const scene = new THREE.Scene(), light = new BrushGlow({ scene, camera: new THREE.PerspectiveCamera(), buildsAside, warmHiddenMeshes: () => () => {} } as never)
      const covered = light.precompileMeshes()
      expect(covered.map(m => [m.name, m.parent === scene, m.visible])).toEqual(buildsAside ? [] : [['build-brush-glow', true, false]])
      expect(light.precompileQualityMeshes()).toEqual(covered)
      light.show({ x: 0, z: 0, r: 30 }, hills, CELL, SIZE)
      // Once it is there, the next world and another graphics level prepare it again.
      expect([light.precompileMeshes(), light.precompileQualityMeshes()]).toEqual([[light.mesh], [light.mesh]])
      expect(scene.children).toEqual([light.mesh])
    }
  })

  it('has every corner on a corner of the ground, as far as any brush reaches', () => {
    const { light, corners, ready } = glow()
    ready()
    for (const r of [MIN_BRUSH, 18, 45, 80, MAX_BRUSH, MIN_BRUSH]) for (const [x, z] of [[0, 0], [13.7, -211.2]]) {
      light.show({ x, z, r }, hills, CELL, SIZE)
      const all = corners()
      for (const p of all) {
        expect(p.y).toBeCloseTo(hills(p.x, p.z), 3)
        expect([(p.x + SIZE / 2) % CELL, (p.z + SIZE / 2) % CELL]).toEqual([0, 0])
      }
      // Further than the rim on every side, and no more squares for a wide brush than for any other.
      for (const axis of ['x', 'z'] as const) {
        expect(Math.min(...all.map(p => p[axis]))).toBeLessThan((axis === 'x' ? x : z) - r - 2)
        expect(Math.max(...all.map(p => p[axis]))).toBeGreaterThan((axis === 'x' ? x : z) + r + 2)
      }
      expect(all.length).toBeLessThanOrEqual(49 * 49)
    }
  })

  it('lies where the cursor is at the edge of the tile, not a world away', () => {
    const { light, corners, ready } = glow([1020, 200, 0])
    ready()
    // The cursor is 14 m past the edge: its hit is kept inside the tile, on the far side of the world.
    light.show({ x: wrap(1038), z: 0, r: 30 }, hills, CELL, SIZE)
    const xs = corners().map(p => p.x)
    expect([Math.min(...xs) < 1010, Math.max(...xs) > 1066]).toEqual([true, true])
    for (const p of corners()) expect(p.y).toBeCloseTo(hills(p.x, p.z), 3)
  })

  it('goes with the ground: at once under its own stroke, and soon after any other change', () => {
    const { light, corners, ready } = glow()
    ready()
    let up = 0
    const ground = (x: number, z: number) => hills(x, z) + up, at = { x: 5, z: 5, r: 40 }
    const off = () => Math.max(...corners().map(p => Math.abs(p.y - ground(p.x, p.z))))
    light.show(at, ground, CELL, SIZE)
    up = 12
    light.show({ ...at, fresh: true }, ground, CELL, SIZE)
    expect(off()).toBeLessThan(0.01)
    up = -7
    for (let frame = 0; frame < 8; frame++) light.show(at, ground, CELL, SIZE)
    expect(off()).toBeLessThan(0.02)
  })

  // The bugs these catch: every point sent to the graphics card in every frame, and a light left behind by ground that moves slowly.
  it('is sent to the graphics card only when the ground moved, however slowly it does', () => {
    const { light, ready } = glow()
    ready()
    let up = 0, sent = -1, copies = 0, card = new Float32Array(0)
    const points = light.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, index = light.mesh.geometry.index!
    const ground = (x: number, z: number) => hills(x, z) + up
    const frame = () => {
      light.show({ x: 5, z: 5, r: 40 }, ground, CELL, SIZE)
      // As the renderer does.
      if (points.version !== sent) { sent = points.version; card = (points.array as Float32Array).slice(); copies++ }
    }
    for (let i = 0; i < 40; i++) frame()
    expect(copies).toBe(1)
    for (let i = 0; i < 200; i++) { up += 0.002; frame() }
    const { position, geometry } = light.mesh
    let off = 0
    for (let i = 0; i < geometry.drawRange.count; i++) {
      const k = index.getX(i) * 3
      off = Math.max(off, Math.abs(card[k + 1] + position.y - ground(card[k] + position.x, card[k + 2] + position.z)))
    }
    expect(off).toBeLessThan(0.04)
  })
})
