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
import { attribute, float, Fn, If, mix, normalGeometry, positionWorld, renderGroup, select, sin, uniform, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { stoneLook } from '../BenthicReef'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import type { TerrainMaterial } from '../material'
import { caveBounce } from './caveBounce'

export interface CaveRock {
  material: THREE.MeshStandardNodeMaterial
  /** 0 at night to 1 by day, from the sun's height (ProceduralTerrain, as the ground's). */
  daylight: { value: number }
  /** Strength of a lava spring's inner glow (`world.springCaveGlow`). */
  lavaGlow: { value: number }
  /** Seconds, for the glow's slow flicker. */
  clock: { value: number }
  dispose(): void
}

export interface CaveRockOptions {
  /** True for natural stone/ice arches so they share `cave-rock`'s GPURenderPipeline (~105 KB saved on land worlds). */
  isArch?: boolean
}

export function createCaveRock(look: TerrainMaterial, opts: CaveRockOptions = {}): CaveRock {
  const isArch = !!opts.isArch
  // Set once a frame for every cave (SpringCaves.update) and read by every rock mesh: one write a
  // pass in the render group, not one for each mesh sharing the material.
  const lavaGlow = uniform(1).setGroup(renderGroup), clock = uniform(0).setGroup(renderGroup)
  // Interreflected daylight (#602, light.caveBounce): its strength by day, set once a frame for every cave.
  const daylight = uniform(1).setGroup(renderGroup)
  const bounce = uniform(caveBounce.value).setGroup(renderGroup)
  bounce.onRenderUpdate(() => caveBounce.value)
  const stoneU = uniform(new THREE.Vector4(
    isArch ? 0.6 : 0.45,
    isArch ? 1.3 : 1.25,
    1,
    isArch ? 0.35 : 0.15,
  )).setGroup(renderGroup)
  const modeU = uniform(new THREE.Vector2(isArch ? 1 : 0, 0.85)).setGroup(renderGroup)
  const archOn = modeU.x.greaterThan(0.5)
  const p = positionWorld
  // Pack per-vertex rock attributes into one vec4:
  //   cave: (skin, light, glow, volcanic)
  //   arch: (iceLook, ao, 0, volcanic)
  const cavernData = attribute('cavernData', 'vec4')
  const a0 = cavernData.x
  const light = cavernData.y
  const glow = cavernData.z
  // w packs the volcanic mask (0 to 1) with the cavity fill's level in its even whole numbers
  // (packCavernW): arches and spring caves store the mask alone, so their bounce reads 0.
  const fillLevel = cavernData.w.mul(0.5).floor()
  const volcanic = cavernData.w.sub(fillLevel.mul(2))
  const stone = stoneLook(p, { scale: stoneU.x, relief: stoneU.y, bedding: stoneU.z, silt: stoneU.w })
  const inside = select(archOn, float(1).sub(a0.mul(0.67)), float(1).sub(a0)).toVar()
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  material.name = 'cave-rock'
  useAdaptiveRoughEnvironment(material, 0.84)
  // Evaluate stone.gain at top level (stone.normal already requires stone's height unconditionally
  // for 2x2 quad derivatives) so Three.js r187 emits stoneLook strictly once across color,
  // roughness, and normal instead of re-emitting it inside each If/ElseIf branch.
  // Share one groundColourPair pass (with slow/big macro noise in vertex varyings and one
  // emitted post-blend tail) across cave interiors, collar blends, and natural arches.
  material.colorNode = skipInNormalsPrePass(Fn(() => {
    const ny = normalGeometry.y.toVar()
    const stoneGain = stone.gain.toVar()
    const rockVol = select(archOn, volcanic, volcanic.max(0.55))
    const outCol = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
    const wantRock = archOn.or(inside.greaterThan(0.001))
    const wantGround = archOn.not().and(inside.lessThan(0.999))
    const { rockBase, groundCol } = look.groundColourPair(p, ny, rockVol, volcanic, wantRock, wantGround)
    If(archOn, () => {
      outCol.assign(rockBase.mul(stoneGain))
      If(a0.greaterThan(0.001), () => {
        const tinted = vec3(rockBase).toVar()
        const iceW = a0.mul(modeU.y).toVar()
        If(iceW.greaterThan(0.001), () => {
          const iceTint = mix(vec3(0.54, 0.78, 0.94), rockBase, float(0.35).add(ny.max(0).mul(0.65)))
          tinted.assign(mix(rockBase, iceTint, iceW))
        })
        outCol.assign(tinted.mul(mix(vec3(1), stoneGain, inside)))
      })
      outCol.mulAssign(light)
    }).Else(() => {
      const rockCol = rockBase.mul(mix(vec3(1), stoneGain, inside))
      const blended = inside.greaterThanEqual(0.999).select(rockCol, inside.lessThanEqual(0.001).select(groundCol, mix(groundCol, rockCol, inside)))
      outCol.assign(blended.mul(light))
    })
    return outCol
  })(), vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(select(archOn, mix(float(0.42), stone.roughness, inside), mix(float(0.92), stone.roughness, inside)), float(1))
  material.normalNode = stone.normal(inside)
  material.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const out = vec3(0).toVar()
    const g = glow.mul(lavaGlow).toVar()
    const mag = g.abs().toVar()
    If(mag.greaterThan(0.001), () => {
      // Positive glow: warm magma cavern bounce; negative glow: cool bioluminescent water spring bounce (#519).
      const pulse = sin(clock.mul(1.5).add(p.x.mul(0.22)).add(p.z.mul(0.19))).mul(0.12).add(0.94)
      const tint = select(g.greaterThan(0), vec3(1.25, 0.28, 0.03), vec3(0.16, 0.88, 1.05))
      out.assign(tint.mul(mag).mul(pulse))
    })
    return out
  })(), vec3(0))
  // Daylight let in through a cavern's mouth bounces round the cavity until it lights the deep rock
  // about evenly (an integrating sphere). The baked `light` above darkens rock with depth as if
  // nothing bounced; this gives the deep rock back that bounce as daylight indirect light, rising
  // with the same depth (cavernVolume.ts, fill) and none round the portal, which the sky reaches.
  // Nothing at night, nothing where no cavern baked a level, and 1 (no change) with
  // light.caveBounce at 0. One multiply-add per fragment on the indirect term: no pass.
  material.aoNode = skipInNormalsPrePass(float(1).add(fillLevel.mul(1 / FILL_LEVELS).mul(bounce).mul(daylight)), float(1))
  applyCurve(material)
  return { material, lavaGlow, clock, daylight, dispose: () => material.dispose() }
}

/** Levels the cavity fill is stored at in cavernData.w. */
export const FILL_LEVELS = 31
/**
 * cavernData.w: the volcanic mask (0 to 1) plus twice the cavity fill's level, a whole number
 * from 0 to FILL_LEVELS, so floor(w / 2) is the level and w - 2 level the mask, exact in a float.
 */
export function packCavernW(volcanic: number, fill = 0): number {
  const mask = volcanic < 0 ? 0 : volcanic > 1 ? 1 : volcanic
  const level = Math.round((fill > 0 ? (fill < 1 ? fill : 1) : 0) * FILL_LEVELS)
  return mask + 2 * level
}

/** A geometry for the cave rock material from plain arrays. `fill` is the cavity fill, 0 where absent. */
export function caveRockGeometry(name: string, a: {
  positions: Float32Array; normals: Float32Array; volcanic: Float32Array
  skin: Float32Array; light: Float32Array; glow: Float32Array; indices: Uint32Array; fill?: Float32Array
}): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.name = name
  const { skin, light, glow, volcanic, fill } = a
  const count = skin.length
  const cavernData = new Float32Array(count * 4)
  for (let i = 0, o = 0; i < count; i++, o += 4) {
    cavernData[o] = skin[i]
    cavernData[o + 1] = light[i]
    cavernData[o + 2] = glow[i]
    cavernData[o + 3] = packCavernW(volcanic[i], fill ? fill[i] : 0)
  }
  g.setAttribute('position', new THREE.BufferAttribute(a.positions, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(a.normals, 3))
  g.setAttribute('cavernData', new THREE.BufferAttribute(cavernData, 4))
  g.setIndex(new THREE.BufferAttribute(a.indices, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}
