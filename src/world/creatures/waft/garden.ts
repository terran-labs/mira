import { AdditiveBlending, Mesh, MeshBasicNodeMaterial, Vector3 } from 'three/webgpu'
import { uniform, vertexColor } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { applyCurve, markStaticCurveTree } from '../../curve'
import { worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { shadeGeometry } from '../groundShade'
import type { WorldFaunaContext } from '../worldFauna'
import { createBody } from './body'
import { planGarden } from './route'
import type { Bell } from './shape'

/** One resident of an existing stand. The botanical layout and physics
 * belong to Grottos. Only the working pair is exempt from thinning. */
export function createGardener(ctx: WorldFaunaContext, bell: Bell = 'husk') {
  const { data, game, sampler, garden } = ctx
  if (!garden) return { update() {}, dispose() {} }
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const body = createBody(data.seed, [mobile ? 'phone' : 'near', 'middle', 'far'], bell)
  const { root, task, inner, mantle } = body
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const water = ctx.grove?.waterAt ?? ctx.liquidHeightAt
  let sites = garden.layout()
  const plan = () => planGarden(data.seed, data.settings.look, sites, ground, water)
  let route = plan()
  garden.tend(route?.plants ?? [])

  // The pool follows the slope. No shadow map or point light. It fades
  // with the same pulse as the hands and spreads across the moss.
  const geometry = shadeGeometry(r => (1 - r * r) ** 2)
  const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -2 })
  const strength = uniform(0)
  mat.colorNode = body.light
  mat.opacityNode = vertexColor().a.mul(strength)
  applyCurve(mat)
  const pool = new Mesh(geometry, mat)
  pool.name = 'Waft ground light'
  pool.frustumCulled = false
  registerAcrossWater(pool, 'above')
  markStaticCurveTree(root)
  scene.add(root, pool)
  const point = new Vector3()
  let last = NaN, lastLight = 0, level = -1
  const warm = () => [inner, mantle, pool]
  const warming = { precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {} }
  game.add(warming, 'Waft warm-up')

  function update(seconds: number) {
    if (sites !== garden!.layout()) {
      sites = garden!.layout()
      route = plan()
      garden!.tend(route?.plants ?? [])
      last = NaN
    }
    const eye = camera.position
    const range = faunaRange.value
    const near = route && range > 0 && Math.hypot(nearestImage(route.site.x, eye.x, data.size) - eye.x,
      nearestImage(route.site.z, eye.z, data.size) - eye.z) < 130 * range
    inner.visible = mantle.visible = pool.visible = !!near
    if (!route || !near) {
      garden!.lantern(0, 0, 0, 0)
      return
    }
    if (!Number.isFinite(last) || (!game.isPaused && last !== seconds)) {
      last = seconds
      const t = dayNow()
      const now = route.at(t, worldVehicles(), data.size)
      point.copy(now.position)
      task.cap.copy(now.cap)
      task.dome = now.dome
      task.yaw = now.yaw
      task.look = now.look
      task.turn = now.turn
      task.tending = now.tending
      root.rotation.y = now.yaw
      const distance = Math.hypot(nearestImage(point.x, eye.x, data.size) - eye.x, point.y - eye.y,
        nearestImage(point.z, eye.z, data.size) - eye.z)
      level = distance < (faunaDetail.value ? 22 : 10) * range ? 0 : distance < 55 * range ? 1 : 2
      lastLight = body.pose(t, level)
      const y = ground(point.x, point.z)
      pool.position.y = y + .035
      pool.scale.set(2.75, 1, 2.75)
      pool.rotation.z = Math.atan((ground(point.x + 1, point.z) - ground(point.x - 1, point.z)) * .5)
      pool.rotation.x = -Math.atan((ground(point.x, point.z + 1) - ground(point.x, point.z - 1)) * .5)
      strength.value = Math.min(.21, 1.6 / Math.max(1, (point.y - y) ** 2))
    }
    root.position.set(nearestImage(point.x, eye.x, data.size), point.y, nearestImage(point.z, eye.z, data.size))
    root.userData.level = level
    pool.position.x = root.position.x
    pool.position.z = root.position.z
    garden!.lantern(root.position.x, point.y, root.position.z, lastLight)
  }
  function dispose() {
    garden!.tend([])
    garden!.lantern(0, 0, 0, 0)
    unregisterAcrossWater(pool)
    game.remove(warming)
    pool.removeFromParent()
    retire(root, pool)
    geometry.dispose()
    mat.dispose()
    body.dispose()
  }
  update(0)
  return { update, dispose, root, get route() { return route } }
}
