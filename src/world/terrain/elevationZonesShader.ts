/**
 * The ground shader's part of the elevation zones (#762, elevationZones.ts): zone weights for any consumer (the
 * granite shading can read them instead of repeating the bands), where snow and glacial ice lie, and their colour.
 * Live client settings tune only how the ground looks; tree placement reads the fixed bands in elevationZones.ts.
 */
import { Fn, If, float, max, min, mix, mx_noise_float, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import type { GroundNode } from './material'
import { ZONE_ASPECT, ZONE_BANDS, ZONE_SHELTER, ZONE_WIND } from './elevationZones'

const G = { group: 'Terrain' as const, scope: 'client' as const }
/** Snow line on gentle ground, as a share of the summit (ground look only). */
export const zoneSnowLine = defineParam({
  ...G, id: 'zones.snowLine', label: 'Mountain snow line (share of summit)', default: ZONE_BANDS.snow, min: 0.2, max: 1, step: 0.01,
})
/** How soft the snow line is, as a share of the summit. */
export const zoneSnowSoftness = defineParam({
  ...G, id: 'zones.snowSoftness', label: 'Mountain snow line softness', default: 0.07, min: 0.005, max: 0.2, step: 0.005,
})
/** How much lower snow lies on shaded north faces, as a share of the summit. */
export const zoneSnowAspect = defineParam({
  ...G, id: 'zones.snowAspect', label: 'Snow lower on north faces', default: ZONE_ASPECT, min: 0, max: 0.2, step: 0.005,
})
/** Glacial ice line, as a share of the summit. */
export const zoneIceLine = defineParam({
  ...G, id: 'zones.iceLine', label: 'Glacial ice line (share of summit)', default: ZONE_BANDS.ice, min: 0.3, max: 1.2, step: 0.01,
})
/** Snow on the ledges of steep faces: 0 none, 1 every break in the rock above the snow line holds a band. */
export const zoneLedgeSnow = defineParam({
  ...G, id: 'zones.ledgeSnow', label: 'Snow on steep-face ledges', default: 0.75, min: 0, max: 1, step: 0.05,
})
/** Steepest slope (1 - normal.y) that still holds snow fully; above it snow thins to nothing. */
export const zoneSnowHold = defineParam({
  ...G, id: 'zones.snowHold', label: 'Steepest slope that holds snow (1 - up)', default: 0.45, min: 0.05, max: 0.7, step: 0.01,
})
/** Wind scour on exposed ridges and windward faces: 0 none, 1 bare granite on every crest. */
export const zoneWindScour = defineParam({
  ...G, id: 'zones.windScour', label: 'Wind scour on ridges', default: 0.75, min: 0, max: 1, step: 0.05,
})

/**
 * Zone weights for the ground shader, from world position, normal, the summit height, signed cavity (above 0 in a
 * crevice, below 0 on a crest) and the shared broad and mid noise fields (about -1..1).
 * Returns vec4(montane, subalpine, alpine, snowBand): each the share of that band or higher, 0..1, so a consumer
 * can mix in order (valley colour, then montane, subalpine, alpine rock and talus, snow).
 */
export function zoneWeights(p: GroundNode, normal: GroundNode, summit: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode): GroundNode {
  return Fn(() => {
    const up = vec3(normal)
    const north = max(float(0), up.z.negate()).toVar()
    const e = float(p.y).div(max(float(summit), float(1)))
      .add(north.mul(ZONE_ASPECT * 0.6)).sub(max(float(cavity), float(0)).mul(ZONE_SHELTER))
      .add(float(broad).mul(0.035)).add(float(mid).mul(0.012)).toVar()
    const soft = 0.04
    return vec4(
      smoothstep(ZONE_BANDS.montane - soft, ZONE_BANDS.montane + soft, e),
      smoothstep(ZONE_BANDS.subalpine - soft, ZONE_BANDS.subalpine + soft, e),
      smoothstep(ZONE_BANDS.treeLimit - soft, ZONE_BANDS.treeLimit + soft, e),
      smoothstep(ZONE_BANDS.snow - soft, ZONE_BANDS.snow + soft, e),
    )
  })().toVar()
}

/**
 * The granite's joint fields (#762), the same fields sierraStone.ts graniteFace draws its crack lines from: 2D noise
 * on the face's own plane (across by a world axis, down by height), shifted by the world's seeded phase, whose zero
 * contours are joints. x: sheet joints, which run down the fall line; y: cross joints, which run across the face.
 * Kept identical to graniteFace's `sheet` and `cross` so snow and cracks agree; to be replaced by exports from
 * sierraStone.ts when the granite lane's relief pass merges.
 */
export function graniteSheetJoint(p: GroundNode, up: GroundNode, phase: GroundNode): GroundNode {
  return Fn(() => {
    const n = vec3(up)
    const at = vec3(p).add(vec3(phase).mul(61)).toVar()
    const nx = float(n.x).mul(n.x), nz = float(n.z).mul(n.z)
    const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
    // x: sheet joints (they wander down the fall line), y: cross joints (they run across the face), as graniteFace.
    const fields = (across: GroundNode) => vec2(
      mx_noise_float(vec2(float(across).mul(0.04), float(at.y).mul(0.0025)).add(41)),
      mx_noise_float(vec2(float(across).mul(0.006), float(at.y).mul(0.03)).add(87)),
    )
    const f = vec2(0).toVar()
    If(facingX.greaterThan(0), () => { f.addAssign(fields(at.z).mul(facingX)) })
    If(facingX.lessThan(1), () => { f.addAssign(fields(at.x).mul(float(1).sub(facingX))) })
    return f
  })()
}

/**
 * Where snow and ice truly lie, and how. Inputs: world position, normal, the summit height, signed cavity, the
 * shared broad, mid and fine noise fields, and uniforms for the live settings (line, softness, aspect, ice line,
 * hold and scour, each a node).
 * Returns vec4(snow cover 0..1, glacial ice 0..1 within the snow, wind scour 0..1, drift depth 0..1 for tint).
 *
 * - The line rises and falls with the terrain: lower on shaded north faces and in hollows, higher on exposed
 *   windward ground, broken by broad and mid noise.
 * - Snow holds on ledges and gentle slopes and thins to nothing on steep faces.
 * - Wind scours crests (cavity below 0) and windward faces down to granite; drifts build in the lee and in hollows.
 * - Edges are soft and broken by fine noise, never a contour line.
 * - Glacial ice takes high, nearly flat bowls inside the snow.
 */
export function zoneSnow(p: GroundNode, normal: GroundNode, summit: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode,
  line: GroundNode, softness: GroundNode, aspect: GroundNode, iceLine: GroundNode, hold: GroundNode, scourAmount: GroundNode,
  ledges: GroundNode = float(0.75), phase: GroundNode = vec3(0),
): GroundNode {
  return Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const up = vec3(normal)
    const s = max(float(summit), float(1)).toVar()
    const e = float(p.y).div(s).toVar()
    const soft = max(float(softness), float(0.005)).toVar()
    // Below any possible snow: nothing to do (the common case on low ground).
    const lowest = float(line).sub(float(aspect)).sub(0.08).sub(soft.mul(2))
    If(e.greaterThan(lowest), () => {
      const slope = float(1).sub(up.y).toVar()
      const north = max(float(0), up.z.negate()).toVar()
      const cav = float(cavity).toVar()
      const hollow = max(cav, float(0))
      const crest = max(cav.negate(), float(0))
      // Windward: the face the prevailing wind blows onto. Lee: the face it blows away from.
      const windward = max(float(0), up.x.mul(-ZONE_WIND[0]).add(up.z.mul(-ZONE_WIND[1]))).toVar()
      const lee = max(float(0), up.x.mul(ZONE_WIND[0]).add(up.z.mul(ZONE_WIND[1])))
      const scour = min(float(1), crest.mul(1.6).add(windward.mul(smoothstep(0.06, 0.3, slope)).mul(0.7)))
        .mul(float(scourAmount)).mul(smoothstep(0.35, 0.75, float(broad).mul(0.5).add(float(mid).mul(0.3)).add(0.55))).toVar()
      // The line, shifted by aspect, shelter, lee drifting, and noise.
      const shifted = e.add(north.mul(aspect)).add(hollow.mul(0.06)).add(lee.mul(0.025))
        .add(float(broad).mul(0.045)).add(float(mid).mul(0.018)).sub(windward.mul(0.02)).toVar()
      const band = smoothstep(float(line).sub(soft), float(line).add(soft), shifted).toVar()
      // Holding: full on gentle ground and ledges, thinning on steeper faces, none on cliffs. Hollows hold steeper.
      const holdLimit = float(hold).add(hollow.mul(0.12)).toVar()
      const held = float(1).sub(smoothstep(holdLimit.mul(0.7), holdLimit.add(0.12), slope)).toVar()
      // Soft drift edges broken by fine noise; full cover deep inside the band.
      const raw = band.mul(held).sub(scour.mul(0.85)).toVar()
      // Wind-shaped margins: drift lines stretched across the prevailing wind scallop the edge every ten to thirty
      // metres (detail that holds at 500 m), and the edge itself is crisp, not a soft blob.
      const windAlong = float(p.x).mul(ZONE_WIND[0]).add(float(p.z).mul(ZONE_WIND[1]))
      const windAcross = float(p.z).mul(ZONE_WIND[0]).sub(float(p.x).mul(ZONE_WIND[1]))
      const scallop = mx_noise_float(vec2(windAlong.mul(0.055), windAcross.mul(0.014)).add(vec2(float(broad).mul(0.8), 7.3))).toVar()
      const edge = raw.add(scallop.mul(0.16)).add(float(fine).mul(0.05)).add(float(mid).mul(0.05))
      const gentleCover = smoothstep(0.34, 0.44, edge).toVar()
      // Ledges on steep faces: snow lies on the step just above each of the granite's sheet joints (the same joint
      // field graniteFace draws as cracks), on faces too steep for full cover but short of sheer. Inside the snow
      // band only, thinned by scour, and broken into lengths by noise so no band closes into a ring.
      const face = smoothstep(holdLimit.mul(0.7), holdLimit.add(0.08), slope).mul(float(1).sub(smoothstep(0.74, 0.9, slope))).toVar()
      const ledge = float(0).toVar()
      If(face.mul(band).mul(float(ledges)).greaterThan(0.01), () => {
        const joints = vec2(graniteSheetJoint(p, up, phase))
        // Ledges: a band on the step above each cross joint, running across the face.
        const shelf = smoothstep(0.0, 0.05, joints.y).mul(float(1).sub(smoothstep(0.09, 0.2, joints.y)))
        // Gullies: a thinner line of snow lodged in each fall-line joint.
        const gully = float(1).sub(smoothstep(0.0, 0.025, joints.x.abs())).mul(0.45)
        ledge.assign(max(shelf, gully).mul(face).mul(band).mul(float(ledges)).mul(float(1).sub(scour.mul(0.7)))
          .mul(smoothstep(-0.35, 0.25, float(mid))))
      })
      const cover = max(gentleCover, ledge).toVar()
      // Ice: high, shaded, concave ground under the snow's top: cirque floors and bowls (north faces and hollows
      // reach it lower through `shifted`), nearly level, cupped by a positive cavity.
      const ice = smoothstep(float(iceLine).sub(0.04), float(iceLine).add(0.05), shifted)
        .mul(float(1).sub(smoothstep(0.05, 0.2, slope))).mul(smoothstep(0.02, 0.25, hollow.add(float(broad).mul(0.08))))
        .mul(float(0.6).add(north.mul(0.4))).mul(cover).toVar()
      out.assign(vec4(cover as GroundNode, ice as GroundNode, scour.mul(band) as GroundNode, smoothstep(0.3, 1, raw) as GroundNode))
    })
    return out
  })().toVar()
}

/** Snow and ice colour: bright in sun, blue in its own shade, deeper blue where drifts are deep; ice glassy blue. */
export function zoneSnowColour(snow: GroundNode, normal: GroundNode, sunDir: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  return Fn(() => {
    const s = vec4(snow)
    const lit = smoothstep(-0.15, 0.55, vec3(normal).dot(vec3(sunDir))).toVar()
    const sunSnow = mix(vec3(0.93, 0.94, 0.95), vec3(0.98, 0.98, 0.97), smoothstep(-0.4, 0.6, float(fine)))
    const shadeSnow = vec3(0.70, 0.79, 0.91)
    // Sun cups: shallow hollows in sunlit snow, a faint dimple pattern up close.
    const cups = smoothstep(0.2, 0.75, float(fine)).mul(lit).mul(0.07)
    const snowCol = mix(shadeSnow, sunSnow, lit).mul(float(1).sub(s.w.mul(0.05))).mul(float(1).sub(cups)).toVar()
    const ice = mix(vec3(0.50, 0.68, 0.80), vec3(0.66, 0.80, 0.88), smoothstep(-0.5, 0.5, float(mid)))
    return mix(snowCol, ice, s.y)
  })()
}

/** How strongly the band colours lie over gentle ground (0 leaves the land colour as it is). */
export const zoneTint = defineParam({
  ...G, id: 'zones.tint', label: 'Mountain band colours on gentle ground', default: 0.8, min: 0, max: 1, step: 0.05,
})

/**
 * The colour of gentle ground by band, from zoneWeights: shaded forest floor in the valley and montane forest,
 * dry parkland grass and heather in the subalpine, grey-brown talus and lichen above the tree limit. Broken by the
 * mid and fine noise so a band is a mosaic, never a flat stripe. Rock faces and snow are other layers.
 */
export function zoneGroundColour(weights: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  return Fn(() => {
    const w = vec4(weights)
    const m = smoothstep(-0.5, 0.5, float(mid)).toVar()
    const f = smoothstep(-0.6, 0.6, float(fine)).toVar()
    const valley = mix(vec3(0.075, 0.105, 0.055), vec3(0.11, 0.135, 0.07), m)
    const montane = mix(vec3(0.09, 0.115, 0.065), vec3(0.15, 0.16, 0.09), m)
    // Subalpine parkland: dry grass, low heath (red-brown) and bare soil in a mosaic.
    // Broad, low-contrast patches (the mid field, softly), so it never reads as stripes or blotches up close.
    const subalpine = mix(mix(vec3(0.21, 0.20, 0.11), vec3(0.20, 0.15, 0.10), smoothstep(0.2, 0.9, m).mul(0.6)), vec3(0.24, 0.20, 0.14), smoothstep(0.45, 1.0, m.mul(0.7).add(f.mul(0.3))).mul(0.5))
    const talus = mix(vec3(0.24, 0.23, 0.21), vec3(0.34, 0.33, 0.30), m.mul(0.6).add(f.mul(0.4)))
    const col = mix(valley, montane, w.x).toVar()
    col.assign(mix(col, subalpine, w.y))
    col.assign(mix(col, talus, w.z))
    return col
  })()
}

/**
 * Talus and scree (#762): broken rock on mid-steep slopes (about 25 to 40 degrees), strongest in hollows at the foot
 * of walls and in the alpine and subalpine bands, so the grey-green between forest and rock breaks into readable
 * bands. Returns vec4(colour, amount). Slope and position only, so it follows any landform.
 */
export function zoneTalus(weights: GroundNode, normal: GroundNode, cavity: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  return Fn(() => {
    const w = vec4(weights)
    const slope = float(1).sub(vec3(normal).y)
    const scree = smoothstep(0.12, 0.22, slope).mul(float(1).sub(smoothstep(0.42, 0.56, slope)))
    const foot = float(0.55).add(smoothstep(0.0, 0.3, max(float(cavity), float(0))).mul(0.45))
    const amount = scree.mul(foot).mul(max(w.y.mul(0.55), w.z)).toVar()
    const chips = smoothstep(-0.5, 0.6, float(fine))
    const col = mix(vec3(0.22, 0.21, 0.19), vec3(0.38, 0.36, 0.33), chips.mul(0.7).add(smoothstep(-0.4, 0.5, float(mid)).mul(0.3)))
    return vec4(col, amount)
  })()
}

