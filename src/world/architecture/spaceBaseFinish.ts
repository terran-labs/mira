import { Fn, If, attribute, float, max, mix, mx_noise_float, positionLocal, smoothstep, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { SPACE_BASE_FINISH } from './meshBuilder'

// Texture coordinates are metres in the base frame, so adjoining meshes and LODs
// sample the same field and vehicle motion never moves the grain across the deck.
export const spaceBaseFinish = Fn(() => {
  const role = attribute('aFinish', 'float').toVar()
  const p = positionLocal.toVar()
  const span = max(p.dFdx().length(), p.dFdy().length()).toVar()
  const finish = vec2(0).toVar()
  const resolved = (scale: number) => float(1).sub(smoothstep(0.18, 0.48, span.mul(scale)))

  If(role.greaterThan(0.5), () => {
    // Broad weathering carries the visible variation from orbit. Hardware gets a
    // fainter patina so the same field does not turn the railings into concrete.
    const concrete = role.equal(SPACE_BASE_FINISH.concrete)
    const shell = role.equal(SPACE_BASE_FINISH.shell)
    const trim = role.equal(SPACE_BASE_FINISH.trim)
    // Runoff weathers upright cladding in elongated patches. The same noise on
    // a deck stays isotropic, independent of triangle edges and road direction.
    const weatherCoord = p.mul(mix(vec3(0.115), vec3(0.25, 0.055, 0.25), shell.select(1, 0)))
    const weather = fastNoise3(weatherCoord).mul(resolved(0.25)).toVar()
    finish.assign(vec2(weather.mul(trim.select(0.055, 0.16)), weather.mul(0.09)))

    const mid = resolved(1.7)
    If(mid.greaterThan(0), () => {
      const mottling = mx_noise_float(p.mul(1.7).add(19)).mul(mid)
      finish.addAssign(vec2(mottling.mul(trim.select(0.035, 0.095)), mottling.mul(0.055)))
    })

    If(concrete, () => {
      // Cement matrix and exposed chips at centimetre scale. Filter the contribution
      // to zero before it can scintillate on a moving phone or in a distant orbit.
      const close = resolved(32)
      If(close.greaterThan(0), () => {
        // Keep high-frequency coordinates in f32 so large decks retain centimetre detail.
        const chips = mx_noise_float(p.mul(32).add(43)).mul(close)
        finish.addAssign(vec2(chips.mul(0.24), chips.mul(0.13)))
      })
    })
  })

  // Narrow pour joints in the base construction grid. Evaluate derivatives in
  // uniform control flow and on continuous coordinates, before wrapping the grid.
  const grid = p.xz.div(vec2(8, 6)).toVar()
  const gridSpan = grid.dFdx().abs().add(grid.dFdy().abs()).toVar()
  const halfJoint = vec2(0.010 / 8, 0.010 / 6)
  const offset = grid.add(0.5).fract().sub(0.5).abs()
  const joints = vec2(1).sub(smoothstep(halfJoint, halfJoint.add(gridSpan).add(0.0002), offset))
    .mul(halfJoint.div(gridSpan.max(halfJoint)))
  const joint = max(joints.x, joints.y).mul(role.equal(SPACE_BASE_FINISH.concrete).select(1, 0))
  return finish.add(vec2(joint.mul(-0.23), joint.mul(0.08)))
})
