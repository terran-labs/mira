import { Fn, If, cross, dot, mat4, normalLocal, normalize, positionLocal, positionPrevious, referenceAttribute, vec3, vec4 } from 'three/tsl'
import { GROTTO_SUNK } from './grottoShapes'
import { batchCurvePivot } from '../curve'

// TSL's mat4 reference binds four vertex inputs. The ordinary instance and planet curve
// already use those buffers; read just the upright column for the physical tip direction.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const matrix = referenceAttribute('instanceMatrix', 'mat4')
const upColumn = Fn((_: unknown[], builder: N) => {
  const columns = matrix.setup(builder) as N
  return columns.nodes ? columns.nodes[1].xyz : columns.mul(vec4(0, 1, 0, 0)).xyz
})()
const up = vec3(0, 1, 0)
const restRoot = batchCurvePivot('instance', mat4()) as N
const restRootLocal = restRoot

/** Rodrigues' rotation carrying vertical into a unit tangent. Negative axis undoes it. */
function swing(v: N, axis: N, tangentY: N): N {
  const turn = cross(axis, v).toVar()
  return v.add(turn).add(cross(axis, turn).div(tangentY.add(1)))
}

/** Three has applied yaw, scale and full spring tilt to positionLocal and normalLocal here. */
export function mushroomBendNode(bio: N, enabled: N): N {
  return Fn((_: unknown[], builder: N) => {
    const p = positionLocal.toVar()
    If(enabled.greaterThan(0), () => {
      const column = vec3(upColumn).toVar()
      If(dot(column.xz, column.xz).greaterThan(0.0000000001), () => {
        const height = column.length().mul(bio.z).toVar()
        const tip = normalize(column).toVar()
        const delta = tip.sub(up).toVar()
        // The last stalk ring and the entire cap move rigidly together at the neck tangent.
        If(bio.x.greaterThan(.64), () => {
          p.subAssign(delta.mul(height.mul(.5)))
        }).Else(() => {
          // Every vertex on a ring shares its rest centre height, even on a slanted stalk.
          const ringFraction = bio.x.div(.65).sqrt()
          const t = ringFraction.mul(bio.z.add(GROTTO_SUNK)).sub(GROTTO_SUNK).div(bio.z).clamp(0, 1).toVar()
          const y = height.mul(t).toVar()
          const tangent = normalize(up.add(delta.mul(t))).toVar()
          const undo = cross(tip, up).toVar(), bend = cross(up, tangent).toVar()
          const section = swing(p.sub(restRoot), undo, tip.y).sub(up.mul(y)).toVar()
          // C(t) = h * (t·up + ½ t²·(tip - up)); see sampleMushroomBend.
          const centre = up.mul(y).add(delta.mul(y.mul(t).mul(.5)))
          p.assign(restRoot.add(centre).add(swing(section, bend, tangent.y)))
          normalLocal.assign(swing(swing(normalLocal, undo, tip.y), bend, tangent.y))
        })
        // For a still bent stem this is exactly the previous curved vertex. CurvedVelocity
        // rejects moving deformed vertices, for which the preceding spring shape is unknown.
        if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
      })
    })
    return p
  })()
}

/**
 * The same curve for any plant drawn with its spring's tilt in its instance matrix (issue 710,
 * plantChain.ts): call inside a vertex Fn with `p` a var holding positionLocal. `t` is the share
 * of the plant's height the vertex stands at in its rest shape (0 the root, 1 the top) and
 * `unitHeight` the unscaled shape's height, so `t * unitHeight * scale` is its rest height. The
 * vertex's section is swung, not sheared, onto the curve `sampleMushroomBend` describes and the
 * colliders follow: a plant bent this way keeps its thickness everywhere. The normal turns with it
 * unless `bendNormal` is false. `frame` gives the bend's tip direction (scaled by the instance's
 * height scale) and root from nodes the material already has, and whether the instance is drawn
 * with its tilt; without it this reads the tilt from the instance matrix itself, as mushrooms are
 * drawn. Upright, it changes nothing.
 */
export function curveOntoSpring(p: N, t: N, unitHeight: N, bendNormal = true, frame?: { column: N; root: N; tilted?: boolean }): void {
  const restRoot = frame ? frame.root : restRootLocal
  const tilted = frame?.tilted ?? true
  const column = vec3(frame ? frame.column : upColumn).toVar()
  If(dot(column.xz, column.xz).greaterThan(0.0000000001), () => {
    const height = column.length().mul(unitHeight).toVar()
    const tip = normalize(column).toVar()
    const delta = tip.sub(up).toVar()
    const y = height.mul(t).toVar()
    const tangent = normalize(up.add(delta.mul(t))).toVar()
    const undo = cross(tip, up).toVar(), bend = cross(up, tangent).toVar()
    // An instance drawn with its tilt (`tilted`) is first swung back upright; one drawn upright is not.
    const rel = p.sub(restRoot)
    const section = (tilted ? swing(rel, undo, tip.y) : rel).sub(up.mul(y)).toVar()
    // C(t) = h * (t·up + ½ t²·(tip - up)); see sampleMushroomBend.
    const centre = up.mul(y).add(delta.mul(y.mul(t).mul(.5)))
    p.assign(restRoot.add(centre).add(swing(section, bend, tangent.y)))
    if (bendNormal) normalLocal.assign(swing(tilted ? swing(normalLocal, undo, tip.y) : normalLocal, bend, tangent.y))
  })
}
