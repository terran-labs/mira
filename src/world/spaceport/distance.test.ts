import { it, expect, vi } from 'vitest'
import { Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import { createWorld, initPhysics } from '../../core/physics'
import * as timetable from './schedule'
import { createSpaceport, portSite } from './index'

it('covers every draw before use, batches distant towers and skips hidden poses', async () => {
  await initPhysics()
  const world = createWorld(0), scene = new Scene(), camera = new PerspectiveCamera(80, 2, .1, 2000)
  const site = portSite({ x: 0, y: 0, z: 0 }, 0, 2048, { x: 0, y: 0, z: 700 }, 130)
  let t = 0
  const port = createSpaceport({ camera, scene, world }, site, 0, () => 0, () => 1, () => t)
  const prepared = new Set(port.precompileMeshes())
  const ships = vi.spyOn(timetable, 'flightAt'), hopper = vi.spyOn(timetable, 'hopperAt')
  try {
    function view(z: number, target: number) {
      camera.position.set(0, 28, z)
      camera.lookAt(0, 28, target)
      camera.updateMatrixWorld()
      for (let i = 0; i < 6; i++) port.renderUpdate(1)
      const drawn: Mesh[] = []
      scene.traverseVisible(m => {
        if (m instanceof Mesh) {
          expect(prepared.has(m)).toBe(true)
          if (!m.material.transparent) drawn.push(m)
        }
      })
      return drawn
    }
    for (t = 0; t < 1200; t += 7) expect(view(900, 1000)).toHaveLength(0)
    expect(ships).not.toHaveBeenCalled()
    expect(hopper).not.toHaveBeenCalled()
    t = 2
    expect(view(550, 0)).toHaveLength(5)
    expect(view(160, 0)).toHaveLength(9)
    expect(view(67, 0)).toHaveLength(9)
    for (t of [1193, 1199, 0, 51, 302]) view(110, 0)
    const wake = scene.getObjectByName('Upper air wake')!
    for (t of [1152, 319]) {
      view(680, 0)
      expect(wake.visible).toBe(true)
      view(900, 1000)
      expect(wake.visible).toBe(false)
    }
    t = 6
    view(110, 0)
    expect(wake.visible).toBe(false)
    expect(scene.getObjectsByProperty('isLight', true)).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    port.dispose()
    world.free()
  }
})
