/**
 * The conifer foliage and bark material (issue 762).
 *
 * One material draws a whole tree: the atlas carries spray colour and coverage and the
 * bark, the vertex colour carries crown occlusion, and the `leaf` attribute says which
 * vertices are foliage so light glows through backlit sprays and not through bark.
 * Normals are the baked crown normals on both faces of a card: a spray seen from beneath
 * must shade as the underside of the crown, not flip to face the camera.
 */
import * as THREE from 'three/webgpu'
import { attribute, normalViewGeometry } from 'three/tsl'
import { LEAF_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { CONIFER_ALPHA_CUTOFF } from './coniferAtlas'

export function coniferMaterial(atlas: THREE.Texture): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: 0.82, metalness: 0, side: THREE.DoubleSide,
    map: atlas, alphaTest: CONIFER_ALPHA_CUTOFF,
  })
  material.name = 'Conifer sprays'
  material.normalNode = normalViewGeometry
  useSubsurfaceLighting(material, attribute('leaf', 'float'), LEAF_TINT, false)
  return material
}
