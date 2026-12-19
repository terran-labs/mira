/**
 * The ground's own shading on meshes that are not the clipmap (#762): rock bricks, and a cave's
 * hill surface and outer rock, so they are the slope's rock, not a look-alike.
 *
 * The clipmap's material is the terrain's one shader graph (material.ts `createTerrainMaterial`)
 * fed by the clipmap's per-vertex inputs (clipmapField.ts `nodes()`). A mesh gets the same graph
 * with the inputs that depend on geometry taken from the mesh instead: no displacement, the mesh's
 * own geometric normal, and the atlas read at each vertex's world x and z (bilinear, the clipmap's
 * unpacking). Granite, cliff geology, snow, fog and lighting are then the same functions on mesh
 * and slope. The atlas is read in the vertex stage, so the fragment stage binds what the
 * clipmap's does.
 *
 * Use the geometric normal, never TSL's normalWorld or normalView: those can be the shaded normal,
 * which the graph builds from this input, and the f16 graph then recursed into itself.
 *
 * `mirrorTerrainMaterial` keeps such a material in step with the clipmap's: every setter called on
 * the pair (sun, sea, look, roads, detail, lava banks) reaches both.
 */
import { Fn, If, cameraViewMatrix, float, mix, normalGeometry, positionLocal, positionWorld, texture, vec2, vec3, vec4 } from 'three/tsl'
import type { ClipmapField } from './clipmapField'
import { AO_LEAST, CAVITY_UNPACK } from './cavity'
import { ROAD_DIST_CAP } from './generate'
import type { GroundNode, TerrainMaterial } from './material'

/** The clipmap's inputs, with the geometry-dependent ones taken from a brick mesh. */
export function meshGroundNodes(field: ClipmapField): ReturnType<ClipmapField['nodes']> {
  const base = field.nodes()
  // The baked cavity light, read from the atlas at this vertex's world x and z (bilinear, the
  // clipmap's unpacking; the tile wraps).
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
  })()
  // The same varyings, by name and type, as the clipmap's (clipmapField.ts). This does not make the
  // pixel program shareable: three numbers nodes across the whole program, vertex stage first, so
  // the two programs' sources differ from their first uniform name (checked offline, #762). It is
  // one more terrain-sized program wherever it is used.
  const normal = vec3(normalGeometry).toVarying('vClipNormal')
  const attrs = vec4(0, aoCavity.x, aoCavity.y, ROAD_DIST_CAP).toVarying('vClipAttrs')
  const extra = 'canopy' in base ? { canopy: float(0).toVarying('vClipCanopy') } : {}
  return {
    ...base,
    ...extra,
    position: positionLocal,
    volcanic: attrs.x,
    ao: attrs.y,
    cavity: attrs.z,
    road: attrs.w,
    // The mesh's own geometric normal (these meshes are placed, never rotated or scaled, so it is
    // the world normal). Never normalWorld or normalView: those can be the shaded normal, which
    // the graph builds from this one, and the f16 graph then recursed into itself.
    normal: normal as unknown as GroundNode,
    viewNormal: cameraViewMatrix.mul(vec4(normal, 0)).xyz as unknown as GroundNode,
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

