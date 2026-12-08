/**
 * The one material every rock built by the cave foundation wears (issue #288): cavern walls,
 * roofs, pillars and portal collars, and spring cave hoods welded into their slope.
 *
 * Its whole job is the join. A vertex's `cavernSkin` says how much it is still the hill: at 1
 * the colour is the terrain's own ground colour at that spot, with no relief of its own, so
 * where the rock runs into the ground the two are the same surface to the eye; toward 0 it
 * becomes rock, with the reef's stone (bedding, grain, crevices, relief). `cavernLight` darkens
 * with depth and `cavernGlow` lights a lava spring's vault.
 *
 * One instance per world, shared by the systems that use it, so it is one node graph and one
 * set of pipelines however many caves there are.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, Fn, If, mix, normalGeometry, positionWorld, renderGroup, sin, uniform, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { stoneLook } from '../BenthicReef'
import type { TerrainMaterial } from '../material'

export interface CaveRock {
  material: THREE.MeshStandardNodeMaterial
  /** Strength of a lava spring's inner glow (`world.springCaveGlow`). */
  lavaGlow: { value: number }
  /** Seconds, for the glow's slow flicker. */
  clock: { value: number }
  dispose(): void
}

export function createCaveRock(look: TerrainMaterial): CaveRock {
  // Set once a frame for every cave (SpringCaves.update) and read by every rock mesh: one write a
  // pass in the render group, not one for each mesh sharing the material.
  const lavaGlow = uniform(1).setGroup(renderGroup), clock = uniform(0).setGroup(renderGroup)
  const p = positionWorld
  // Pack skin, light, glow, and volcanic into one vec4 attribute to save 3 vertex inputs and 3 varyings.
  const cavernData = attribute('cavernData', 'vec4')
  const skin = cavernData.x
  const light = cavernData.y
  const glow = cavernData.z
  const volcanic = cavernData.w
  // The reef's stone at the size of a cave wall. Relief and bedding fade out toward the join,
  // where the rock becomes the hill and takes the ground's own colour.
  const stone = stoneLook(p, { scale: 0.45, relief: 1.25, silt: 0.15 })
  const inside = float(1).sub(skin).toVar()
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  material.name = 'cave-rock'
  // Call the shared groundColour WGSL helper (one function body instead of two inline copies) while
  // guarding cavern interiors (skin=0) and outer skirts (inside=0) to skip unused evaluations.
  // Evaluate stone.gain at top level (stone.normal already requires stone's height unconditionally
  // for 2x2 quad derivatives) so Three.js r187 emits stoneLook strictly once across color,
  // roughness, and normal instead of re-emitting it inside each If/ElseIf branch.
  material.colorNode = Fn(() => {
    const ny = normalGeometry.y.toVar()
    const stoneGain = stone.gain.toVar()
    const groundCol = vec3(0).toVar()
    If(inside.lessThan(0.999), () => {
      groundCol.assign(look.groundColourShared(p, ny, volcanic, false))
    })
    const rockCol = vec3(0).toVar()
    If(inside.greaterThan(0.001), () => {
      rockCol.assign(look.groundColourShared(p, ny, volcanic.max(0.55), true).mul(mix(vec3(1), stoneGain, inside)))
    })
    const blended = inside.greaterThanEqual(0.999).select(rockCol, inside.lessThanEqual(0.001).select(groundCol, mix(groundCol, rockCol, inside)))
    return blended.mul(light)
  })()
  material.roughnessNode = mix(float(0.92), stone.roughness, inside)
  material.normalNode = stone.normal(inside)
  material.emissiveNode = Fn(() => {
    const out = vec3(0).toVar()
    const g = glow.mul(lavaGlow).toVar()
    If(g.greaterThan(0.001), () => {
      out.assign(vec3(1.25, 0.28, 0.03).mul(g).mul(sin(clock.mul(1.5).add(p.x.mul(0.22)).add(p.z.mul(0.19))).mul(0.12).add(0.94)))
    })
    return out
  })()
  applyCurve(material)
  return { material, lavaGlow, clock, dispose: () => material.dispose() }
}

/** A geometry for the cave rock material from plain arrays. */
export function caveRockGeometry(name: string, a: {
  positions: Float32Array; normals: Float32Array; volcanic: Float32Array
  skin: Float32Array; light: Float32Array; glow: Float32Array; indices: Uint32Array
}): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.name = name
  const { skin, light, glow, volcanic } = a
  const count = skin.length
  const cavernData = new Float32Array(count * 4)
  for (let i = 0, o = 0; i < count; i++, o += 4) {
    cavernData[o] = skin[i]
    cavernData[o + 1] = light[i]
    cavernData[o + 2] = glow[i]
    cavernData[o + 3] = volcanic[i]
  }
  g.setAttribute('position', new THREE.BufferAttribute(a.positions, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(a.normals, 3))
  g.setAttribute('cavernData', new THREE.BufferAttribute(cavernData, 4))
  g.setIndex(new THREE.BufferAttribute(a.indices, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}
