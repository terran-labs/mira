/**
 * A model that must be built for in play asks for its pipelines beside ordinary frames (#1008).
 *
 * The bug it guards: a truck body fetched late was mounted in front of its driver and its pipelines were
 * built in that frame. Everything else in the frame must go on being drawn while the model's are built,
 * and the model must never be left in the scene, where the player would see it.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { PlayPreparation } from '../../src/core/playPreparation'

interface Drawn { object: object; pipeline: object; geometry: object; scene: object }

function play() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const world = new THREE.Mesh(), body = new THREE.Mesh(), look = new THREE.Group().add(body)
  scene.add(world); look.position.set(40, 2, 9)
  const built = new Set<object>(), asked: { object: object; async: boolean }[] = []
  let arrive = () => {}
  const backend = {
    device: {},
    draw() {},
    createRenderPipeline(object: Drawn, promises: Promise<unknown>[] | null) {
      asked.push({ object: object.object, async: promises !== null })
      if (promises) promises.push(new Promise<void>(resolve => { arrive = () => { built.add(object.object); resolve() } }))
      else built.add(object.object)
    },
  }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as THREE.WebGPURenderer
  const seen: { worldDrawn: boolean; bodySize: number; behind: boolean }[] = []
  const pipelines = new Set<object>()
  const draw = () => {
    scene.traverseVisible(object => {
      if (!(object instanceof THREE.Mesh) || pipelines.has(object)) return
      pipelines.add(object)
      backend.createRenderPipeline({ object, pipeline: object, geometry: object.geometry, scene }, null)
    })
    const at = new THREE.Vector3().setFromMatrixPosition(body.matrixWorld), size = new THREE.Vector3().setFromMatrixScale(body.matrixWorld)
    seen.push({ worldDrawn: built.has(world), bodySize: size.x, behind: at.sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3())) < 0 })
  }
  return { scene, camera, look, body, world, renderer, asked, seen, draw, arrive: () => arrive() }
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

describe('a model built for in play', () => {
  it('asks for its own pipelines asynchronously, draws the world every frame and is done only once they are here', async () => {
    const { scene, camera, look, body, world, renderer, asked, seen, draw, arrive } = play()
    const work = new PlayPreparation(look, make => make(), new AbortController().signal)
    const frame = () => work.frame(renderer, scene, camera, draw)
    for (let i = 0; i < 20; i++) { frame(); await tick() }
    expect(asked).toEqual([{ object: world, async: false }, { object: body, async: true }])
    expect(work.over, 'done while a pipeline is still being built').toBe(false)
    expect(look.parent).toBeNull()
    expect(scene.children).toEqual([world])
    arrive(); await tick()
    for (let i = 0; i < 20 && !work.over; i++) { frame(); await tick() }
    expect(await work.done).toBe(true)
    expect(seen.every(one => one.worldDrawn && one.behind && one.bodySize < 1e-5)).toBe(true)
  })

  it('a body that hangs hidden on its vehicle is built for where it hangs, and is hidden again after each draw', async () => {
    const { scene, camera, look, body, renderer, asked, seen, draw, arrive } = play()
    const truck = new THREE.Group().add(look)
    scene.add(truck); look.visible = false; look.scale.setScalar(2)
    const work = new PlayPreparation(look, make => make(), new AbortController().signal)
    for (let i = 0; i < 40 && !work.over; i++) {
      work.frame(renderer, scene, camera, draw)
      expect([look.parent, look.visible, look.scale.x, look.position.x]).toEqual([truck, false, 2, 40])
      arrive(); await tick()
    }
    expect(await work.done).toBe(true)
    expect(asked.filter(one => one.object === body)).toEqual([{ object: body, async: true }])
    expect(seen.every(one => one.bodySize < 1e-5)).toBe(true)
  })

  it('given up, it settles at once and leaves nothing in the scene', async () => {
    const { scene, camera, look, world, renderer, draw } = play(), stop = new AbortController()
    const work = new PlayPreparation(look, make => make(), stop.signal)
    work.frame(renderer, scene, camera, draw)
    stop.abort()
    expect(await work.done).toBe(false)
    expect(work.over).toBe(true)
    expect(scene.children).toEqual([world])
  })
})
