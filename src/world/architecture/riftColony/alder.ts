import '../../terrain/conifers/rawGeometry'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { alderTree } from '../../terrain/conifers/broadleafTree'
import { coniferAtlas } from '../../terrain/conifers/coniferAtlas'
import { coniferMaterial } from '../../terrain/conifers/coniferMaterial'
import { texture } from 'three/tsl'

export interface Planting { x: number; y: number; z: number; height: number }

/** One cutout batch up close. The coloured crowns in the main batch
 * stand in for these trees beyond the first distance transition. */
export function orchard(trees: Planting[]) {
  if (!trees.length) return
  const models = trees.map(({x,y,z,height},i) => {
    const tree = alderTree(1409+i,'mid',{height:8.2,radius:0.24,tip:0.04},4.2)
    const scale = height/8.2
    return tree.scale(scale,scale,scale).rotateY(i*2.4).translate(x,y,z)
  })
  const geometry = mergeGeometries(models)
  for (const tree of models) tree.dispose()
  return geometry
}

export function gardenMaterial() {
  const atlas = coniferAtlas()
  const material = coniferMaterial(atlas,0)
  material.emissiveNode = texture(atlas).rgb.mul(0.15)
  return material
}
