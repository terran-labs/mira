import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import { mergedMaterial, mergedSurfaces } from '../skins/mergeStatic'
import { pageSize, type SolarTonneau } from './solarTonneau'

/**
 * The original six parts still drive the fold and Studio export. Give the
 * moving array the closed cover's one draw. In the distance, append just
 * the plates and posts to a private copy of the reduced truck's draw.
 * Update only changing slots, only during the fold, at the visible level.
 */
export function solarDraw(
  solar: SolarTonneau,
  parent: T.Group,
  liner: T.MeshStandardMaterial,
  reduced?: T.Mesh<T.BufferGeometry, T.Material>,
) {
  const original = reduced?.geometry
  const materials = reduced ? mergedSurfaces.get(reduced.material)! : []
  const slots: { part: T.Mesh; index: number; source: T.BufferGeometry; offset: number; role: number }[] = []
  const bodyCount = original?.attributes.position.count ?? 0
  let count = bodyCount
  const { w, l } = pageSize(solar.cover)
  solar.object.traverse(part => {
    if (!(part instanceof T.Mesh)) return
    let source = part.geometry
    if (reduced) {
      if (part.name === 'cyber-solar-frame') source = new T.BoxGeometry(w, 0.005, l).translate(w / 2, 0, l / 2)
      else if (part.name === 'cyber-solar-struts') source = new T.CylinderGeometry(0.18, 0.24, 1, 4, 1, true).translate(0, 0.5, 0)
      else return
    }
    if (source.index) source = source.toNonIndexed()
    let role = materials.indexOf(part.material)
    if (role < 0) role = reduced ? Math.max(0, materials.indexOf(liner)) : materials.push(part.material) - 1
    const n = part instanceof T.InstancedMesh ? part.count : 1
    part.updateMatrix()
    for (let index = 0; index < n; index++) {
      slots.push({ part, index, source, offset: count, role })
      count += source.attributes.position.count
    }
  })
  const geometry = new T.BufferGeometry()
  function attribute(name: string, size: number) {
    const a = new T.BufferAttribute(new Float32Array(count * size), size)
    if (original?.attributes[name]) a.array.set(original.attributes[name].array)
    geometry.setAttribute(name, a)
    return a
  }
  const positions = attribute('position', 3).setUsage(T.StreamDrawUsage)
  const normals = attribute('normal', 3).setUsage(T.StreamDrawUsage)
  const ids = attribute('surfaceId', 1)
  attribute('uv', 2)
  if (original?.attributes.color) attribute('color', 3).array.fill(1, bodyCount * 3)
  const model = new T.Matrix4(),
    normal = new T.Matrix3()
  solar.object.updateMatrix()
  const local = solar.object.matrix.clone()
  local.elements[13] -= parent.position.y
  const writes = slots.map(({ part, index, source, offset, role }) => {
    const end = offset + source.attributes.position.count
    ids.array.fill(role, offset, end)
    const p = new T.BufferAttribute(positions.array.subarray(offset * 3, end * 3), 3)
    const n = new T.BufferAttribute(normals.array.subarray(offset * 3, end * 3), 3)
    const previous = new T.Matrix4().makeScale(0, 0, 0)
    return () => {
      if (!part.visible || !part.parent!.visible) model.makeScale(0, 0, 0)
      else if (part instanceof T.InstancedMesh) part.getMatrixAt(index, model)
      else model.copy(part.matrix)
      if (previous.equals(model)) return false
      previous.copy(model)
      model.premultiply(local)
      p.copyArray(source.attributes.position.array).applyMatrix4(model)
      n.copyArray(source.attributes.normal.array).applyNormalMatrix(normal.getNormalMatrix(model))
      return true
    }
  })
  const material = reduced ? null : mergedMaterial(materials)
  const mesh = reduced ?? new T.Mesh(geometry, material!)
  if (reduced) reduced.geometry = geometry
  else {
    mesh.name = 'cyber-solar-fold'
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
  }
  // The nine pages sweep past the tailgate and over the roof.
  geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 1.5, 2), 7)
  return {
    mesh,
    update(open: boolean) {
      geometry.setDrawRange(0, open ? count : bodyCount)
      if (!reduced) mesh.visible = open
      if (!open) return
      let changed = false
      for (const write of writes) if (write()) changed = true
      if (changed) positions.needsUpdate = normals.needsUpdate = true
    },
    dispose() {
      if (original) mesh.geometry = original
      else {
        mesh.removeFromParent()
        retire(mesh)
      }
      geometry.dispose()
      material?.dispose()
    },
  }
}
