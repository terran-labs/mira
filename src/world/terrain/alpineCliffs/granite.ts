import * as THREE from 'three/webgpu'
import {
  attribute, cameraViewMatrix, float, mix, normalFlat, normalView, normalWorldGeometry, positionLocal,
  positionWorld, renderGroup, smoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { terrainCavityAO } from '../../../../shared/previewParams'
import { contactTable } from './contact'
import { graniteSurfaceNodes, outdoorMinimum } from './surface'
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
  const { sample, lit, setFaces, bake, bakeShade } = contactTable(p)
  const height = p.y.sub(sample.x)
  const wall = smoothstep(0, 10, height).toVar()
  const ground = vec3(sample.y.negate(), 1, sample.z.negate()).normalize()
  const groundView = cameraViewMatrix.mul(vec4(ground, 0)).xyz
  const face = mix(normalView, normalFlat, 0.32).normalize()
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
  // The shade above belongs to the crease at the foot and is gone 10 m up. The sky that far land hides (weather/skyReach.ts)
  // is not: without this a slab close to the hillside darkens and the one beside it, standing further out, does not. It is a
  // second shader, built only when the light map is first switched on: with it off, this file's own above is what draws.
  const plain = material.aoNode
  let withSky: THREE.MeshStandardNodeMaterial['aoNode'] = null, carried = false
  const carrySky = (on: boolean) => {
    if (on === carried) return false
    carried = on
    if (on && !withSky) {
      const here = lit()
      withSky = skipInNormalsPrePass(mix(float(1), mix(here.y, here.x, float(1).sub(wall)), cavityOn), float(1))
    }
    material.aoNode = on ? withSky : plain
    material.needsUpdate = true
    setFaces(on)
    return true
  }
  return { material, bakeContacts: bake, bakeContactShade: bakeShade, carrySky, syncTerrain(data) { summit.value = zoneTop(data) } }
}
