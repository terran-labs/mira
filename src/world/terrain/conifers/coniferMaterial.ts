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
import { attribute, cross, dFdx, dFdy, float, mix, normalViewGeometry, normalize, positionView, smoothstep, texture, uv } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { LEAF_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { CONIFER_ALPHA_CUTOFF } from './coniferAtlas'
import { ditherThreshold } from './coniferImpostor'

export function coniferMaterial(atlas: THREE.Texture): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: 0.82, metalness: 0, side: THREE.DoubleSide,
    map: atlas, alphaTest: CONIFER_ALPHA_CUTOFF,
  })
  material.name = 'Conifer sprays'
  // Where the scene pass is multisampled (desktop), spray edges resolve to partial coverage
  // instead of flickering on and off; three keeps it off on single-sample targets (phones).
  material.alphaToCoverage = true
  material.normalNode = normalViewGeometry
  material.opacityNode = sprayOpacity(atlas)
  useSubsurfaceLighting(material, attribute('leaf', 'float'), LEAF_TINT, false)
  return material
}

/**
 * Spray coverage, dissolved where a card turns edge on to the eye: a card seen along its
 * plane is a straight line, which reads as a stick, not foliage. Bark keeps full coverage.
 */
export function sprayOpacity(atlas: THREE.Texture): Node<'float'> {
  const face = normalize(cross(dFdx(positionView), dFdy(positionView)))
  const facing = face.dot(normalize(positionView)).abs()
  const edge = smoothstep(0.06, 0.32, facing)
  // Foliage right at the camera dissolves in the impostor hand-over's dither: gone inside
  // 1 m, solid beyond 2.5 m, so a camera among the boughs sees past them, not a green wall.
  const near = smoothstep(1, 2.5, positionView.length())
  const keep = near.greaterThanEqual(ditherThreshold()).select(float(1), float(0))
  // A slight mip bias on coverage: the mips keep their coverage, so this trades needle
  // flicker at mid range for a steadier outline.
  return texture(atlas, uv()).bias(float(0.6)).a.mul(mix(float(1), edge.mul(keep), attribute('leaf', 'float'))) as Node<'float'>
}
