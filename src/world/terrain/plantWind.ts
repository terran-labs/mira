/** Ambient wind for rooted vegetation. Reuse the curve pivot and existing leaf weights. */
import { Vector2, Vector4 } from 'three/webgpu'
import type { Node } from 'three/webgpu'
import { Fn, float, modelPosition, positionGeometry, positionLocal, positionPrevious, renderGroup, uniform, vec3 } from 'three/tsl'
import { batchCurvePivot } from '../curve'
import { onCaptureClock } from '../../core/clock'
import { prevailingWindGustiness, prevailingWindHeading, prevailingWindStrength } from '../weather/wind'

type Scalar = Node<'float'>
const TURN = Math.PI * 2

export function createPlantWind() {
  const direction = uniform(new Vector2(1, 0)).setGroup(renderGroup)
  const amplitude = uniform(0).setGroup(renderGroup)
  const clock = uniform(0).setGroup(renderGroup)
  // Two travelling waves, their spatial frequency and the gust slider. Advect their phases
  // instead of rotating a wave about the map origin as the heading changes.
  const waves = uniform(new Vector4(0, 0, 0, 0)).setGroup(renderGroup)

  function step(dt: number, size: number) {
    if (!(dt > 0 && Number.isFinite(dt))) return
    const strength = prevailingWindStrength(), heading = prevailingWindHeading()
    amplitude.value = Number.isFinite(heading) ? Math.sqrt(strength) * 1.5 : 0
    if (!amplitude.value) return
    const dir = direction.value.set(Math.cos(heading), Math.sin(heading))
    const phase = waves.value
    const travel = dt * (.9 + 1.4 * strength)
    phase.x = (phase.x + dir.x * travel) % TURN
    phase.y = (phase.y + dir.y * travel) % TURN
    // Whole periods per tile keep both the gust and the faster leaf motion continuous on wrap.
    phase.z = size > 0 && Number.isFinite(size) ? TURN * Math.max(1, Math.round(size * .08 / TURN)) / size : .08
    phase.w = Math.min(1, prevailingWindGustiness())
    clock.value = (clock.value + dt * (.8 + .5 * strength)) % (10 * TURN)
  }

  function front(x: Scalar, z: Scalar) {
    const a = x.mul(waves.z).sub(waves.x).sin()
    const b = z.mul(waves.z).sub(waves.y).sin()
    return a.mul(direction.x.abs()).add(b.mul(direction.y.abs())).mul(waves.w)
  }

  /** Metres along the world axes. The trunk follows a slow bend, with faster motion at leaf tips. */
  function offset(x: Scalar, z: Scalar, height: Scalar, soft: Scalar, give?: Scalar, detail: Scalar = float(0)) {
    const up = height.sub(.08).max(0)
    const limb = up.mul(.025).min(.36).mul(up.mul(.6).min(1))
    const tip = up.mul(1.5).min(1).mul(soft.clamp(0, 1))
    const reach = give ? give.mul(up.mul(10).min(1)) : limb.add(tip.mul(.065))
    const phase = x.mul(2).add(z.mul(3)).mul(waves.z)
    const bend = front(x, z).mul(.56).add(phase.sub(clock.mul(1.3)).sin().mul(.37)).add(.47)
    const down = reach.mul(amplitude).mul(bend)
    const cross = reach.mul(amplitude).mul(phase.add(clock.mul(.9)).sin()).mul(.24)
    const flutter = phase.mul(4).add(height).add(detail).add(clock.mul(5.3)).sin().mul(tip).mul(amplitude).mul(.022)
    return {
      x: down.mul(direction.x).sub(cross.mul(direction.y)),
      y: flutter.sub(down.abs().mul(.12)),
      z: down.mul(direction.y).add(cross.mul(direction.x)),
    }
  }
  return { step, offset, front, direction, amplitude, waves, clock }
}

export const plantWind = createPlantWind()
onCaptureClock(on => {
  if (!on) return
  plantWind.clock.value = plantWind.waves.value.x = plantWind.waves.value.y = 0
})

/** Apply after spring or vehicle bending, before world curvature. Each stage adds only its own history delta. */
export function windPosition(placed: Node<'vec3'> = positionLocal, soft: Scalar = float(.45), height: Scalar = positionGeometry.y) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return Fn((_: unknown[], builder: any) => {
    // Use the existing curve pivot for the trunk wave. The leaf phase also samples
    // local geometry so neighbouring fronds on the same palm can move apart.
    const at = builder.object?.isInstancedMesh ? batchCurvePivot('instance') : modelPosition
    const d = plantWind.offset(at.x, at.z, height, soft, undefined, positionGeometry.x.add(positionGeometry.z.mul(.7)))
    const delta = vec3(d.x, d.y, d.z).toVar()
    const p = placed.add(delta).toVar()
    if (builder.needsPreviousData()) positionPrevious.addAssign(delta)
    return p
  })()
}

/** Shear a distant picture through its root. Both lower corners may lie below the
 * ground, so an affine shift (including negative heights) keeps the foot fixed. */
export function windPicture(world: Node<'vec3'>, base: Node<'vec3'>, top: Scalar) {
  const h = top.max(.1)
  const d = plantWind.offset(base.x, base.z, h, float(0))
  return world.add(vec3(d.x, 0, d.z).mul(world.y.sub(base.y).div(h)))
}
