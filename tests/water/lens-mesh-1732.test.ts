import { afterEach, describe, expect, it } from 'vitest'
import { BufferGeometry, Float32BufferAttribute, Mesh, PerspectiveCamera, Vector3 } from 'three/webgpu'
import type { Terrain } from '../../src/world/Terrain'
import { curveOffset, updateCurve } from '../../src/world/curve'
import { bakeInlandPatch, clearInlandPatch, lensReach } from '../../src/world/water/inlandLens'
import { lensCoverNow, resetDrawnSea, setLensCamera, setLensPlane, syncLensPatchForTest, updateDrawnSea } from '../../src/world/water/drawnSurface'

function sheet(grade: number, calm: boolean) {
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute([-1,49,-1, 1,49,-1, 1,49+grade,1, -1,49+grade,1], 3))
  g.setAttribute('groundHeight', new Float32BufferAttribute([45,45,45,45], 1))
  g.setAttribute('churn', new Float32BufferAttribute(new Array(4).fill(calm ? -1 : 0), 1))
  g.setIndex([0,2,1,0,3,2])
  const mesh = new Mesh(g)
  mesh.position.set(60,0,-326)
  mesh.userData.spacing = 1
  return mesh
}

afterEach(() => {
  clearInlandPatch()
  setLensPlane(false)
  resetDrawnSea()
  setLensCamera(null)
  updateCurve(new Vector3(), 2048)
})

describe('mesh and lens agreement', () => {
  it.each([
    ['upland lake', 0, false, 19.93, .2, 0],
    ['sloping river', -.2, false, 90, -.25, .4],
    ['sheltered spring', 0, true, 68, 0, -.4],
  ] as const)('reconstructs bent corners from the same vertex lift on a %s', (_, grade, calm, fov, pitch, roll) => {
    const camera = new PerspectiveCamera(fov, 2040 / 1153, .5, 20000)
    camera.position.set(59.7, 49, -325.8)
    camera.rotation.set(pitch, .86, roll, 'YXZ')
    camera.updateMatrixWorld()
    updateCurve(camera.position, 2048)
    const mesh = sheet(grade, calm)
    const terrain = { visitLensWater: visit => visit(mesh, Infinity) } as Terrain
    const patch = bakeInlandPatch(camera, terrain, 49, lensReach(camera))
    expect(patch.faces).toBe(2)
    expect(patch.vertices).toBe(4)
    const g = mesh.geometry
    for (let i = 0; i < 6; i++) {
      const id = g.index!.getX(i)
      const flat = new Vector3().fromBufferAttribute(g.attributes.position, id).add(mesh.position)
      flat.y = patch.corners.slice(0, patch.vertices).find(v => v.x === mesh.id && v.y === id)!.z
      const bend = curveOffset(flat.x, flat.y, flat.z, new Vector3())
      const point = patch.planes[i].clone()
      if (i % 3) point.add(patch.planes[i - i % 3])
      expect(point.x + camera.position.x).toBeCloseTo(flat.x + bend.x, 6)
      expect(point.y + camera.position.z).toBeCloseTo(flat.z + bend.z, 6)
      expect(point.z).toBeCloseTo(flat.y + bend.y, 6)
    }
    setLensCamera(camera)
    setLensPlane(true, 'water', 59.7, -325.8, 49, 0, 0, lensReach(camera), terrain)
    for (const [y, side] of [[51,'above'],[47,'under']] as const) {
      camera.position.y = y
      camera.updateMatrixWorld()
      expect(lensCoverNow(camera)).toBe(side)
    }
    mesh.position.x += 2048
    expect(bakeInlandPatch(camera, terrain, 49, lensReach(camera)).faces).toBe(0)
  })

  it('keeps the widest rolled sea lens on the active grid through zoom and level changes', () => {
    const cam = new PerspectiveCamera(110, 2.4, .5, 20000)
    cam.position.set(-.24, 0, .24)
    cam.rotation.set(-.22, .5, .6)
    cam.updateMatrixWorld()
    setLensCamera(cam)
    const cell = .25
    for (const level of [0, 1]) {
      updateDrawnSea({ level, near: true, cell, components: [], shoal: 0 })
      for (const zoom of [1, 3]) {
        cam.zoom = zoom
        cam.updateProjectionMatrix()
        const grid = syncLensPatchForTest({ camera: cam, frameId: 1 })
        for (const x of [-1, 1]) for (const y of [-1, 1]) {
          const p = new Vector3(x,y,-1).unproject(cam)
          for (const [i, v] of [p.x,p.z].entries()) {
            const g = v / cell - grid.origin[i]
            expect(Math.floor(g)).toBeGreaterThanOrEqual(grid.bounds[i])
            expect(Math.ceil(g)).toBeLessThanOrEqual(grid.bounds[i+2])
          }
        }
        expect(grid.heightAt(-grid.origin[0],-grid.origin[1])).toBe(level)
      }
    }
  })
})
