import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { runSliced, type SliceStep } from '../../src/core/sliced'
import { ConiferForest } from '../../src/world/terrain/conifers/coniferForest'
import { Trees } from '../../src/world/terrain/trees'

/** A renderer that builds each shader beside the frames when asked to, and says what was drawn without one. */
function standIn() {
  const asked = new WeakSet<object>(), ready = new WeakSet<object>(), seen = { target: null as unknown, drawn: 0, blank: 0 }
  const backend = {
    device: {},
    createRenderPipeline({ object }: { object: object }, promises: Promise<void>[] | null) {
      asked.add(object)
      if (promises) promises.push(new Promise<void>(resolve => setTimeout(() => { ready.add(object); resolve() }, 5)))
      else ready.add(object)
    },
    draw({ object }: { object: object }) { seen.drawn++; if (!ready.has(object)) seen.blank++ },
  }
  const renderer = {
    autoClear: true, backend, _nodes: { nodeFrame: { frameId: 0 } },
    getRenderTarget: () => seen.target, setRenderTarget(target: unknown) { seen.target = target },
    getClearColor: (color: THREE.Color) => color.setHex(0), getClearAlpha: () => 1, setClearColor() {},
    render(scene: THREE.Object3D) {
      scene.traverseVisible(object => {
        if (!(object as THREE.Mesh).isMesh) return
        if (!asked.has(object)) backend.createRenderPipeline({ object }, null)
        backend.draw({ object })
      })
    },
  }
  return { renderer: renderer as unknown as THREE.WebGPURenderer, seen }
}

function forest() {
  const map = new THREE.DataTexture(new Uint8Array([40, 80, 40, 255]), 1, 1)
  return new ConiferForest([{ x: 0, y: 0, z: 0, yaw: 0, girth: 1, height: 1, tint: 1, variant: 0 }], 2048, new THREE.MeshStandardNodeMaterial({ map }), false)
}

// A driver who crosses into Alpine has no cover to bake its far trees behind (#993).
describe('the far conifers baked between the frames of a crossing', () => {
  it('draws no tree before its shader is there, and leaves the game its own target in every frame between', async () => {
    const { renderer, seen } = standIn(), trees = forest()
    function* watched(): Generator<SliceStep> {
      for (const step of trees.bakeSteps(renderer, 16)) {
        expect([seen.target, renderer.autoClear]).toEqual([null, true])
        yield step
      }
    }
    await runSliced(watched())
    expect(trees.baked).toBe(true)
    expect(seen.drawn).toBeGreaterThan(0)
    expect(seen.blank).toBe(0)
  }, 60_000)

  it('leaves every tree a mesh when the shaders are not there, and not a blank picture', () => {
    const { renderer, seen } = standIn(), trees = forest()
    // A cancelled crossing stops the painter while its first shaders are outstanding.
    const painting = trees.bakeSteps(renderer, 16)
    expect(painting.next().done).toBe(false)
    painting.return()
    expect(trees.baked).toBe(false)
    expect(seen.drawn).toBe(0)
    // The next cover bakes it.
    trees.bake(renderer, 16)
    expect(trees.baked).toBe(true)
    expect(seen.blank).toBe(0)
  }, 60_000)

  // A change of graphics level just after a crossing covers the screen and bakes them all. The job went on
  // behind it and drew every tree a second time, in the driver's frames, to throw it away.
  it('draws nothing more once a cover has baked them, and keeps what the cover made', async () => {
    const { renderer, seen } = standIn(), conifers = forest()
    const trees = Object.assign(Object.create(Trees.prototype), { renderer: () => renderer, conifers, patches: [] }) as Trees
    const job = trees.slowSteps()
    expect(job.next().done).toBe(false)
    expect(job.next().done).toBe(false)
    trees.prepareCoveredDraw()
    const made = conifers.group.getObjectByName('Conifer impostors'), drawn = seen.drawn
    expect(made).toBeDefined()
    expect(drawn).toBeGreaterThan(0)
    await runSliced(job)
    expect(seen.drawn).toBe(drawn)
    expect(conifers.group.getObjectByName('Conifer impostors')).toBe(made)
  }, 60_000)
})
