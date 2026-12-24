/**
 * Snow on Alpine's granite outcroppings and cliff-wall meshes (#807, track 4). Pure TSL math, no
 * texture: shared by the KTX2 path (`pbrOutcropSurface`) and the procedural path
 * (`createOutcropMaterial`) so both draw the same snow.
 *
 * What it replaces: a flat elevation line times `smoothstep(0.54, 0.84, normal.y)`. On meshes
 * whose facets are a few metres across that threshold follows the triangles exactly, so snow
 * read as white paper cut-outs with straight, facet-aligned edges (beta-3516 frames, 22 Dec 2026).
 *
 * What it draws instead, the way snow sits on Sierra and San Juan granite:
 *  - The line drops on shaded north faces and in the lee of the prevailing wind, and wanders
 *    with a ~20 m field, so it is never a contour.
 *  - How steep a face still holds snow is shifted per pixel by a ~1.5 m field, so an edge cuts
 *    across facets instead of along them.
 *  - Crevices and chimneys (the mesh's baked `aOutcropAo` below about 0.55) that face even
 *    slightly upward catch snow on faces too steep for cover: the white lines in a dark wall.
 *  - Close up (under ~70 m) the margin is granular: a fine field roughens it into frost grains.
 * The colour is shaded by the baked cavity, cooler and darker in crevices, with a faint
 * crystalline variation; lighting does the rest.
 */
import { float, max, mix, smoothstep, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import type { GroundNode } from './material'

/** Prevailing wind's lee as a dot with the normal (matches the outcrop shader's earlier `lee`). */
const LEE = [0.49, -0.87] as const

/**
 * Snow cover 0..1 on a granite mesh. `p` world (seam-shifted) position, `up` the unit normal,
 * `ao` the baked cavity (1 open rib, about 0.25 deep chimney), `snowLine` and `zoneTop` metres,
 * `dist` metres from the camera.
 */
export function rockSnowCover(p: GroundNode, up: GroundNode, ao: GroundNode, snowLine: GroundNode, zoneTop: GroundNode,
  dist: GroundNode): GroundNode {
  const n = vec3(up)
  const pos = vec3(p)
  const north = max(float(0), n.z.negate())
  const lee = n.x.mul(LEE[0]).add(n.z.mul(LEE[1]))
  const wander = fastNoise3(pos.mul(0.045))
  const patch = fastNoise3(pos.mul(0.62).add(vec3(3.1, 0.7, 5.3)))
  const e = float(vec3(p).y).sub(float(snowLine)).div(max(float(120), float(zoneTop)))
    .add(north.mul(0.05)).add(lee.mul(0.035)).add(wander.mul(0.05))
  const band = smoothstep(-0.05, 0.05, e)
  // Facing: gentler acceptance than before, shifted per pixel so edges leave the facets.
  const shift = patch.mul(0.13)
  const hold = smoothstep(float(0.4).add(shift), float(0.68).add(shift), n.y)
  // Crevice catch: cavities facing at least a little upward hold snow on steep walls.
  const crevice = float(1).sub(smoothstep(0.3, 0.58, float(ao))).mul(smoothstep(0.02, 0.3, n.y)).mul(0.9)
  // On faceted meshes the normal jumps at each crease, so any rule on the normal alone cuts the
  // snow along the crease. Two position-driven terms break that line:
  //  - runnels: snow lying in streaks down steep faces (spindrift and sloughs in shallow gullies),
  //    one noise tap stretched twenty times along height, so the white spills over each crease;
  //  - scour: wind strips windows of bare rock out of exposed tops, most on open ribs (high ao).
  const runnelN = fastNoise3(vec3(pos.x.mul(0.3), pos.y.mul(0.014), pos.z.mul(0.3)).add(vec3(1.7, 0, 4.1)))
  const runnel = smoothstep(0.2, 0.55, runnelN.add(patch.mul(0.2))).mul(smoothstep(0.0, 0.3, n.y)).mul(0.85)
  const scour = smoothstep(0.35, 0.7, wander.mul(0.6).add(patch.mul(0.4))).mul(smoothstep(0.7, 0.95, float(ao))).mul(0.55)
  const cover = band.mul(max(max(hold.mul(float(1).sub(scour)), crevice), runnel))
  // Granular margin close up; a softer, steadier edge at range (no shimmer).
  const close = float(1).sub(smoothstep(25, 70, float(dist)))
  const grain = fastNoise3(pos.mul(2.7)).mul(close).mul(0.2)
  return smoothstep(0.4, 0.6, cover.add(grain))
}

/**
 * Snow albedo on rock: bright and faintly warm where open, cooler and a little darker in the
 * cavities that hold it, with a faint crystal variation. `ao` as for `rockSnowCover`.
 */
export function rockSnowColour(p: GroundNode, ao: GroundNode, dist: GroundNode): GroundNode {
  const open = smoothstep(0.25, 0.85, float(ao))
  const close = float(1).sub(smoothstep(20, 60, float(dist)))
  const crystal = fastNoise3(vec3(p).mul(1.9)).mul(close).mul(0.035)
  const lit = vec3(0.93, 0.94, 0.95)
  const hollow = vec3(0.70, 0.78, 0.89)
  return mix(hollow, lit, open).mul(float(1).add(crystal))
}
