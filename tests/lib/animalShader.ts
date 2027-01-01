import * as T from 'three/webgpu'

/** Snapshot before sculpting. An empty batch can later change its draw count,
 * but crossing the instance buffer limit or changing the bones changes the shader. */
export function animalShader(mesh: T.Mesh) {
  const { geometry } = mesh
  const instances = mesh instanceof T.InstancedMesh ? mesh : undefined
  return {
    material: (mesh.material as T.Material).uuid,
    indexed: !!geometry.index,
    attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([key,a]) =>
      [key,[a.itemSize,a.normalized,a.array.constructor.name,a instanceof T.InstancedBufferAttribute]])),
    bones: mesh instanceof T.SkinnedMesh ? mesh.skeleton.bones.length : 0,
    instances: !instances ? 'none' : instances.instanceMatrix.count > 1024 ? 'large' : 'small',
    instanceColour: instances?.instanceColor?.itemSize,
    receiveShadow: mesh.receiveShadow,
    castShadow: mesh.castShadow,
  }
}
