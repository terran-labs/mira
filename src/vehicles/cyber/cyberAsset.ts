import { BufferAttribute, Group, Mesh, type Object3D } from 'three/webgpu'
import { breathe } from '../../core/sliced'
import { bakeMeshoptGeometry } from '../skins/meshoptGlb'
import { standardThrusters } from './stockHardware'

/** gltfpack puts its position decode transform on each named assembly. Bake
 * once, before batching the hull or instancing a wheel about its own origin. */
export async function cyberSource(scene: Object3D): Promise<Group> {
  if (scene.getObjectByName('Studio_Tread')) throw new Error('Studio tires cannot be mounted in game')
  scene.updateMatrixWorld(true)
  const source = new Group()
  source.name = 'cyber-class-a'
  source.userData.classA = true
  for (const node of scene.children) {
    const group = new Group()
    group.name = node.name
    node.traverse(part => {
      if (!(part instanceof Mesh)) return
      const geometry = bakeMeshoptGeometry(part)
      const color = geometry.getAttribute('color')
      if (!color) throw new Error('Missing Cyber vertex shading')
      // Blender can export RGBA. Alpha is unused and would switch the
      // showroom's opaque materials to a different vertex layout.
      if (color.itemSize !== 3) {
        const rgb = new BufferAttribute(new Float32Array(color.count * 3), 3)
        for (let i = 0; i < color.count; i++) rgb.setXYZ(i, color.getX(i), color.getY(i), color.getZ(i))
        geometry.setAttribute('color', rgb)
      }
      group.add(new Mesh(geometry, part.material))
    })
    source.add(group)
    await breathe()
  }
  for (const name of ['LOD0_Steel', 'LOD0_Cladding', 'LOD1', 'LOD2', 'Shared_Window', 'Shared_FrontLight', 'Shared_RearLight', 'Wheel_Spin', 'Wheel_Caliper']) {
    if (!source.getObjectByName(name)?.children.length) throw new Error(`Missing Cyber assembly ${name}`)
  }
  // All ten bumper exits are in the shell. Only the belly kit is procedural.
  source.add(standardThrusters())
  return source
}
