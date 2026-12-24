import * as THREE from 'three/webgpu'
import {
  attribute, cameraViewMatrix, float, mix, normalFlat, normalView, normalWorldGeometry, positionLocal,
  positionWorld, renderGroup, smoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { terrainCavityAO } from '../../../../shared/previewParams'
import { contactTable } from './contact'
import { graniteSurfaceNodes, outdoorMinimum, steepGraniteU } from './surface'
import { applyCurve } from '../../curve'
import { zoneTop } from '../elevationZones'
import { shadeAt } from '../seamShift'
import { zoneSnowLine, zoneSnowOn } from '../elevationZonesShader'
import type { OutcropMaterialBundle } from '../TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from '../vegBlend'

/** Share one texture-free pipeline across the ribs, shelves and headwalls. */
export function createGranite(mobile: boolean): OutcropMaterialBundle {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.84 })
  material.name = 'Sierra granite outcroppings'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.84)
  const summit = uniform(200)
  const line = uniform(zoneSnowLine.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowLine.value)
  const snowOn = uniform(zoneSnowOn.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowOn.value)
  const rockData = attribute('cliffCavity', 'vec3')
  const cavity = rockData.x
  // Subtract only the instance's tile offset. Wrapping individual fragments
  // would split a vein exactly where a wall straddles the seam.
  const offset = attribute('cliffTile', 'vec3')
  const delta = attribute('cliffDelta', 'vec4')
  const dip = attribute('cliffDip', 'vec2')
  const m = attribute('cliffMorph', 'vec4')
  material.positionNode = positionLocal.add(vec3(
    m.x.mul(delta.x).add(m.y.mul(delta.z)),
    offset.z.mul(delta.y).add(dip.x.mul(rockData.y)).add(dip.y.mul(delta.w)),
    m.z.mul(delta.x).add(m.w.mul(delta.z)),
  ))
  const p = positionWorld.sub(vec3(offset.x, 0, offset.y)).toVar()
  const { sample, bake } = contactTable(p)
  const height = p.y.sub(sample.x)
  const wall = smoothstep(0, 10, height).toVar()
  const ground = vec3(sample.y.negate(), 1, sample.z.negate()).normalize()
  const groundView = cameraViewMatrix.mul(vec4(ground, 0)).xyz
  // A third of each triangle's own flat normal makes the mesh show as facets. The setting takes it out.
  const face = mix(normalView, normalFlat, steepGraniteU.oneMinus().mul(0.32)).normalize()
  const n = mix(groundView, face, wall).normalize().toVar()
  const up = mix(ground.y, normalWorldGeometry.y, wall)
  const surface = graniteSurfaceNodes(shadeAt(positionWorld), up, n, summit, line, snowOn, mobile, float(1), mix(float(1), cavity, wall))
  const cavityOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number(terrainCavityAO.value > 0.5))
  material.aoNode = skipInNormalsPrePass(mix(float(1), sample.w, cavityOn.mul(float(1).sub(wall))), float(1))
  material.colorNode = skipInNormalsPrePass(surface.colour, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(surface.roughness, float(1))
  material.emissiveNode = skipInNormalsPrePass(outdoorMinimum(n).floor, vec3(0))
  material.normalNode = surface.normal
  applyCurve(material)
  return { material, bakeContacts: bake, syncTerrain(data) { summit.value = zoneTop(data) } }
}
