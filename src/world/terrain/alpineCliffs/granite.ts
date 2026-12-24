import * as THREE from 'three/webgpu'
import {
  attribute, cameraViewMatrix, color, float, mix, normalFlat, normalView, normalWorldGeometry, positionLocal,
  positionWorld, renderGroup, select, smoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { terrainCavityAO } from '../../../../shared/previewParams'
import { contactTable } from './contact'
import { graniteSurfaceNodes, outdoorMinimum } from './surface'
import { meadowRockTone, WEATHERED_TINT } from './meadow'
import type { GroundNode } from '../material'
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
  // x, y: the shelf dip. z: this piece's lap, the height in metres over which its shading runs into
  // the ground's. TerrainOutcroppings writes it per piece: 10 for a wall, about a metre for a meadow
  // outcrop (#1033), so a rock lower than a wall's lap is not shaded as ground all over.
  const dip = attribute('cliffDip', 'vec3')
  const lap = dip.z
  // True on a meadow outcrop. A wall takes the other side of each select below, which is the
  // expression it had before #1033 with its constant 10, so no wall's look can move.
  const meadow = lap.lessThan(9.5)
  const m = attribute('cliffMorph', 'vec4')
  material.positionNode = positionLocal.add(vec3(
    m.x.mul(delta.x).add(m.y.mul(delta.z)),
    offset.z.mul(delta.y).add(dip.x.mul(rockData.y)).add(dip.y.mul(delta.w)),
    m.z.mul(delta.x).add(m.w.mul(delta.z)),
  ))
  const p = positionWorld.sub(vec3(offset.x, 0, offset.y)).toVar()
  const { sample, lit, setFaces, bake, bakeShade } = contactTable(p)
  const height = p.y.sub(sample.x)
  const wall = select(meadow, smoothstep(0, lap, height), smoothstep(0, 10, height)).toVar()
  const ground = vec3(sample.y.negate(), 1, sample.z.negate()).normalize()
  const groundView = cameraViewMatrix.mul(vec4(ground, 0)).xyz
  const face = mix(normalView, normalFlat, 0.32).normalize()
  const n = mix(groundView, face, wall).normalize().toVar()
  const up = mix(ground.y, normalWorldGeometry.y, wall)
  const tone = uniform(meadowRockTone.value).setGroup(renderGroup).onRenderUpdate(() => meadowRockTone.value)
  // A meadow outcrop has stood in the weather: greyer and darker than a fresh wall, lichen on its
  // back, and soil and turf lapping its foot along a broken edge. No wall takes any of it.
  const dress = (rock: GroundNode, f: { macro: GroundNode; fault: GroundNode; grain: GroundNode }): GroundNode => {
    // A bed top lies open to the sky and weathers more than a riser: it is never one pale sheet.
    const top = smoothstep(0.55, 0.9, up)
    const weathered = mix(rock, rock.mul(vec3(...WEATHERED_TINT)), tone.mul(top.mul(0.45).add(0.75)).clamp())
    // Dark crust lichen in patches a metre or two across, and paler map lichen between them.
    const crust = smoothstep(-0.05, 0.4, f.fault.add(f.macro.mul(0.5))).mul(top)
    const map = smoothstep(0.1, 0.5, f.fault.negate().add(f.grain.mul(0.5))).mul(top)
    const aged = mix(weathered.mul(float(1).sub(crust.mul(0.42))), color(0x7d8468), map.mul(0.22))
    // Turf grows in the hollows of a bed top and laps over its low edge; soil shows at its margin.
    const hollow = smoothstep(0.18, 0.5, f.macro.mul(0.7).sub(f.fault)).mul(smoothstep(0.75, 0.93, up))
    const edge = height.div(lap).add(f.fault.mul(0.38)).add(f.grain.mul(0.22))
    const soil = float(1).sub(smoothstep(0.05, 0.95, edge))
    const turf = soil.mul(smoothstep(0.4, 0.8, up)).max(hollow.mul(0.85))
    const dressed = mix(mix(aged, color(0x4a4032), soil.max(hollow.mul(0.6)).mul(0.85)), color(0x35501f), turf.mul(0.8))
    return select(meadow, dressed, rock)
  }
  const surface = graniteSurfaceNodes(shadeAt(positionWorld), up, n, summit, line, snowOn, mobile, float(1), mix(float(1), cavity, wall), dress)
  const cavityOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Number(terrainCavityAO.value > 0.5))
  material.aoNode = skipInNormalsPrePass(mix(float(1), sample.w, cavityOn.mul(float(1).sub(wall))), float(1))
  material.colorNode = skipInNormalsPrePass(surface.colour, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(surface.roughness, float(1))
  material.userData.ownNightMinimum = true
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
