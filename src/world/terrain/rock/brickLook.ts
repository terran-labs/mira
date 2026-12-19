/**
 * Rock bricks shaded as the ground they stand in (#762, S3b; the narrow first step of S1).
 *
 * The clipmap's material is the terrain's one shader graph (material.ts `createTerrainMaterial`)
 * fed by the clipmap's per-vertex inputs (clipmapField.ts `nodes()`): the displaced lattice, its
 * normal, and the atlas's volcanic mask, baked cavity light and road distance. Bricks get the same
 * graph with the inputs that depend on geometry taken from the brick mesh instead: no displacement,
 * the mesh's own normal, and the atlas read at each brick vertex's world x and z (bilinear, the
 * same unpacking as the clipmap). Granite, cliff geology, snow, fog and lighting are then computed
 * by the very same functions on brick and slope, so the rock is the slope's rock.
 *
 * Textures: the atlas is read in the vertex stage, as the clipmap reads it, so the fragment stage
 * binds exactly what the clipmap's fragment stage binds (Alpine at Ultra: 16 of 16).
 *
 * `mirrorTerrainMaterial` keeps the brick material in step with the clipmap's: every setter called
 * on the pair (sun, sea, look, roads, detail, lava banks...) reaches both.
 */
import { Fn, If, cameraViewMatrix, float, mix, normalGeometry, positionLocal, positionWorld, texture, vec2, vec4 } from 'three/tsl'
import type { ClipmapField } from '../clipmapField'
import { AO_LEAST, CAVITY_UNPACK } from '../cavity'
import { ROAD_DIST_CAP } from '../generate'
import type { GroundNode, TerrainMaterial } from '../material'

/** The clipmap's inputs, with the geometry-dependent ones taken from a brick mesh. */
export function brickTerrainNodes(field: ClipmapField): ReturnType<ClipmapField['nodes']> {
  const base = field.nodes()
  // Atlas texel coordinates of this vertex, as `nativeHeight` finds them; the tile wraps.
  const aoCavity = Fn(() => {
    const out = vec2(1, 0).toVar()
    If(field.cavity.greaterThan(0.5), () => {
      const at = positionWorld.xz.mul(field.invCell).add(field.halfPeriod).sub(0.5).toVar()
      const ij = at.floor().toVar(), f = at.fract().toVar()
      const read = (dx: number, dz: number) => {
        const uv = ij.add(vec2(dx, dz)).add(0.5).mul(field.invPeriod).fract()
        const y = texture(field.atlas, uv).level(float(0)).y
        const code = y.floor().toVar()
        const hi = code.mul(1 / CAVITY_UNPACK.levels).floor().toVar()
        return vec2(code.sub(hi.mul(CAVITY_UNPACK.levels)).mul(CAVITY_UNPACK.aoStep).add(AO_LEAST), hi.mul(CAVITY_UNPACK.cavityStep).sub(1))
      }
      const lo = mix(read(0, 0), read(1, 0), f.x)
      const hi = mix(read(0, 1), read(1, 1), f.x)
      out.assign(mix(lo, hi, f.y))
    })
    return out
  })().toVarying('vBrickAoCavity')
  return {
    ...base,
    position: positionLocal,
    volcanic: float(0),
    ao: aoCavity.x,
    cavity: aoCavity.y,
    road: float(ROAD_DIST_CAP),
    // The mesh's own geometric normal (bricks are placed, never rotated or scaled, so it is the
    // world normal), and its view-space turn, as the clipmap passes its normal. Not normalWorld or
    // normalView: those can be the material's shaded normal, which is built from this one, and the
    // ground graph's slope then fed back into itself (a WGSL recursion on the f16 path, #762).
    normal: normalGeometry as unknown as GroundNode,
    viewNormal: cameraViewMatrix.mul(vec4(normalGeometry, 0)).xyz as unknown as GroundNode,
    hasMicro: () => false,
    onMicroEnable: () => () => {},
  } as unknown as ReturnType<ClipmapField['nodes']>
}

/**
 * The clipmap's material with the bricks' riding along: reads come from `primary`; every method
 * call reaches both, so the pair is set up by the same calls the terrain already makes.
 */
export function mirrorTerrainMaterial(primary: TerrainMaterial, follower: TerrainMaterial): TerrainMaterial {
  return new Proxy(primary, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      const other = (follower as unknown as Record<PropertyKey, unknown>)[prop]
      // Node builders return graph nodes for a caller's own shader: those stay the primary's.
      if (typeof prop === 'string' && /^(ground|drawCoveredMinimal|on[A-Z])/.test(prop)) return value.bind(target)
      return (...args: unknown[]) => {
        const out = (value as (...a: unknown[]) => unknown).apply(target, args)
        if (typeof other === 'function') (other as (...a: unknown[]) => unknown).apply(follower, args)
        return out
      }
    },
  })
}

