import type { Node } from 'three/webgpu'
import { Fn, If, attribute, float, max, mix, mx_noise_float, positionLocal, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { SPACE_BASE_FINISH, SPACE_BASE_PARTS } from './meshBuilder'

type N = any // TSL's arithmetic nodes are dynamically typed.

/**
 * A base's colour, surface (roughness, metalness, emissiveBoost, pulseAmount) and finish, looked up once a
 * vertex from the packed `aPaint` (meshBuilder.ts), so a pixel costs what it did when each vertex carried all three.
 */
export function spaceBasePaint() {
  const paint = attribute('aPaint', 'vec4')
  const part = paint.w.mul(255).add(0.5).floor().toVar()
  const [first, ...rest] = SPACE_BASE_PARTS
  const surface = rest.reduce<N>((other, p, i) => part.equal(i + 1).select(vec4(...p.surface), other), vec4(...first.surface))
  const finish = rest.reduce<N>((other, p, i) => p.finish ? part.equal(i + 1).select(float(p.finish), other) : other, part.equal(0).select(float(first.finish), float(SPACE_BASE_FINISH.plain)))
  return { color: paint.xyz.mul(paint.xyz).toVarying('vBaseColor'), surface: surface.toVarying('vBaseSurface'), finish: finish.toVarying('vBaseFinish') }
}

// Texture coordinates are metres in the base frame, so adjoining meshes and LODs
// sample the same field and vehicle motion never moves the grain across the deck.
export const spaceBaseFinish = Fn(([finishOf]: [Node<'float'>]) => {
  const role = finishOf.toVar()
  const p = positionLocal.toVar()
  const span = max(p.dFdx().length(), p.dFdy().length()).toVar()
  const finish = vec2(0).toVar()
  const resolved = (scale: number) => float(1).sub(smoothstep(0.18, 0.48, span.mul(scale)))

  If(role.greaterThan(0.5), () => {
    // Broad weathering carries the visible variation from orbit. Hardware gets a
    // fainter patina so the same field does not turn the railings into concrete.
    const concrete = role.equal(SPACE_BASE_FINISH.concrete)
    const asphalt = role.equal(SPACE_BASE_FINISH.asphalt)
    const shell = role.equal(SPACE_BASE_FINISH.shell)
    const trim = role.equal(SPACE_BASE_FINISH.trim)
    // Runoff weathers upright cladding in elongated patches. The same noise on
    // a deck stays isotropic, independent of triangle edges and road direction.
    const weatherCoord = p.mul(mix(vec3(0.115), vec3(0.25, 0.055, 0.25), shell.select(1, 0)))
    const weather = mx_noise_float(weatherCoord).mul(resolved(0.25)).toVar()
    finish.assign(vec2(weather.mul(trim.select(0.08, 0.25)), weather.mul(0.16)))

    const mid = resolved(1.7)
    If(mid.greaterThan(0), () => {
      const mottling = mx_noise_float(p.mul(1.7).add(19)).mul(mid)
      finish.addAssign(vec2(mottling.mul(trim.select(0.055, 0.15)), mottling.mul(0.09)))
    })

    If(concrete.or(asphalt), () => {
      // Pale aggregate stands out against dark binder. Fade the whole response
      // with distance so a shrinking patch of road keeps its average brightness.
      const close = resolved(19)
      If(close.greaterThan(0), () => {
        const chips = mx_noise_float(p.mul(19).add(43)).mul(close).toVar()
        finish.addAssign(vec2(chips.mul(asphalt.select(0.56, 0.32)), chips.mul(asphalt.select(-0.14, 0.18))))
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
