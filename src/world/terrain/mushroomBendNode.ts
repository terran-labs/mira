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
