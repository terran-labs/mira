import { GLACIAL_FIELD, type GlacialFieldPhases } from '../terrain/glacialFields'
import { smoothstep as ease } from '../terrain/noise'

const offset = (v: number) => Math.abs(v - Math.round(v))

/** Mirror the primary fault and fork in glacialSurface. These only appear
 * in the shader, so a height query cannot keep roots or paws off them. */
export function glacialFissure(x: number, z: number, size: number, phases: GlacialFieldPhases) {
  const { tau, flowBend } = GLACIAL_FIELD
  const diagonal = (x + z) * tau / size + phases[0]
  const across = (x - z) * tau / size + phases[1] + flowBend * Math.sin(diagonal)
  const flow = diagonal * 7 + across * 5, shear = diagonal * 16 - across * 8
  const along = flow * 2 + Math.sin(shear)
  const run = ease(-.6, .48, Math.sin(along) + Math.cos(shear * 3) * .37)
  if (run < .12) return false
  const phase = (across * 19 + Math.sin(flow) * 2.9 + Math.cos(shear) * .77) / tau
  const fork = ease(.11, .93, Math.cos(shear + along * 3))
  return offset(phase) <= run * .014 + .002 ||
    (fork <= .88 && offset(phase - fork * fork * .09) <= run * .014 * (1 - fork) * .66 + .002)
}
