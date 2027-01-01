import { expect, it } from 'vitest'
import { Matrix4, Raycaster, Mesh, MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { shaleContact, shaleMatrix, shaleShape } from '../../src/world/terrain/mireShale'

it('keeps the driving face under the wheels at both drawing distances', async () => {
  await initPhysics()
  const world = new RAPIER.World({x:0, y:-9.81, z:0})
  const material = new MeshBasicMaterial()
  const down = new Vector3(0,-1,0)
  try {
    // Include the near-vertical face of a gate stone.
    for (const [index, variant] of [0,1,2,2].entries()) {
      const s = { x:40*index, z:-10, dx:.6, dz:.8, rise:index === 3 ? 15 : 5,
        length:index === 3 ? 3 : 20, width:12, foot:3, variant }
      const far = shaleShape(variant,false)
      const near = shaleShape(variant,true)
      world.createCollider(shaleContact(s,far))
      world.step()
      for (const geometry of [near,far]) {
        const mesh = new Mesh(geometry,material)
        shaleMatrix(s,mesh.matrixWorld)
        for (const x of [-.81,-.5,-.08]) for(const z of [-.26,0,.26]) {
          const eye = new Vector3(x,0,z).applyMatrix4(shaleMatrix(s,new Matrix4()))
          eye.y += 9
          const rock = new Raycaster(eye,down).intersectObject(mesh)[0]
          const hit = world.castRay(new RAPIER.Ray(eye,down),20,true)
          expect(rock.distance).toBeCloseTo(9,3)
          expect(hit?.timeOfImpact).toBeCloseTo(rock.distance,3)
        }
        geometry.dispose()
      }
    }
  } finally {
    material.dispose()
    world.free()
  }
})
