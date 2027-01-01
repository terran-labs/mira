import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { uniform } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { bindPackedSources, getPackedSources, sharedPaletteMaterial } from '../../vehicles/skins/sharedPlain'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodField, registerLodKind, solidMask } from '../lod/lodTransitions'
import type { buildWatch } from './watch'

type Watch = ReturnType<typeof buildWatch>

const scale = defineParam({
  id: 'spaceport.range', label: 'Port detail distance', group: 'Graphics', scope: 'client',
  default: 1, min: .4, max: 2, step: .1,
})
export const details = ['near', 'middle', 'far'] as const
const kind = registerLodKind({
  id: 'ares.port', levels: details, transition: 'dither', shadow: 'none',
  reaches: () => [98 * scale.value, 225 * scale.value],
})

/** One static batch across both towers and one moving batch for all arms.
 * Hull palettes stay independent. Only a ship over the ring is lit from below. */
export function batchDistant({ root, rigs }: Watch) {
  const [first, second] = rigs
  const pieces = rigs.map(({ tower, root: frame }) => {
    const { x, y, z } = frame.position
    return tower.geometry.translate(x, y, z)
  })
  first.tower.geometry = mergeGeometries(pieces)
  first.tower.geometry.computeBoundingSphere()
  first.tower.name = 'Both distant towers'
  root.add(first.tower)
  second.tower.removeFromParent()
  for (const piece of pieces) piece.dispose()

  const source = first.arms[0]
  const arms = new T.InstancedMesh(source.geometry, source.material, 4)
  bindPackedSources(arms, source.material, getPackedSources(source)!)
  arms.receiveShadow = true
  arms.name = 'Distant catch rails'
  arms.boundingSphere = new T.Sphere(new T.Vector3(0, 46, 4), 60)
  root.add(arms)
  const matrix = new T.Matrix4()
  for (const rig of rigs) {
    rig.root.updateMatrix()
    for (const arm of rig.arms) {
      arm.removeFromParent()
      if (arm !== source) arm.geometry.dispose()
    }
  }
  return () => {
    let i = 0
    for (const rig of rigs) for (const arm of rig.arms) {
      arm.updateMatrix()
      arms.setMatrixAt(i++, matrix.multiplyMatrices(rig.root.matrix, arm.matrix))
    }
    arms.instanceMatrix.needsUpdate = true
  }
}

export function distanceLevels(watches: Watch[], mobile: boolean) {
  const field = new LodField(kind, 2)
  const masked = solidMask(mobile)
  const meshes: T.Mesh[] = []
  const material = masked ? sharedPaletteMaterial(T.FrontSide).clone() : null
  if (material) {
    material.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({ object }) => Number(object?.userData.fade ?? 1)))
  }
  const parts = watches.map(({ root, hopper }) => [root, hopper].map(group => {
    const batch: T.Mesh[] = []
    group.visible = false
    group.traverse(o => {
      if (!(o instanceof T.Mesh)) return
      if (material) o.material = material
      batch.push(o)
      meshes.push(o)
    })
    return { batch, group }
  }))
  return {
    meshes,
    begin() { field.begin() },
    show(which: 0 | 1, metric: number, dt: number) {
      const level = field.step(which, metric, dt)
      const from = field.from[which], mix = field.mix[which]
      for (let i = 0; i < parts.length; i++) {
        const { group, batch } = parts[i][which]
        group.visible = i === level || (masked && i === from)
        if (masked && group.visible) {
          const fade = lodFadeValue(mix, i !== level)
          for (const mesh of batch) mesh.userData.fade = fade
        }
      }
    },
    dispose() {
      for (const mesh of meshes) {
        if (mesh instanceof T.InstancedMesh) mesh.dispose()
        mesh.geometry.dispose()
      }
      material?.dispose()
    },
  }
}
