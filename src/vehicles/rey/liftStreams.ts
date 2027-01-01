import * as T from 'three/webgpu'
import { float, smoothstep, uv } from 'three/tsl'
import { softParticleDepthFactor } from '../../fx/softDepth'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { attachWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'

const COUNT = 12, STEPS = 10, LIFE = 1.45
const dust = new T.Color('#ffcc84'), ice = new T.Color('#9eeaff')

/** The weather system marks thermals at a distance. Inside rising air,
 * trace the local flow in world space so Rey can fly past each curl.
 * Thermal strands spiral, ridge strands lean up the windward face. */
export function liftStreams() {
  const geometry = new T.BufferGeometry()
  const count = 2 * (STEPS + 1) * COUNT
  const positions = new T.BufferAttribute(new Float32Array(3 * count), 3).setUsage(T.DynamicDrawUsage)
  const colors = new T.BufferAttribute(new Float32Array(4 * count), 4).setUsage(T.DynamicDrawUsage)
  const coords = new T.BufferAttribute(new Float32Array(2 * count), 2)
  const indices: number[] = []
  for (let k = 0; k < count; k += 2) {
    const j = k / 2 % (STEPS + 1)
    coords.setXY(k, 0, j / STEPS)
    coords.setXY(k + 1, 1, j / STEPS)
    if (j) indices.push(k - 2, k - 1, k, k, k - 1, k + 1)
  }
  geometry.setAttribute('position', positions)
  geometry.setAttribute('color', colors)
  geometry.setAttribute('uv', coords)
  geometry.setIndex(indices)
  const mat = new T.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: T.DoubleSide, vertexColors: true,
  })
  mat.name = 'rey-lift-streams'
  mat.forceSinglePass = true
  mat.userData.cloudedTransparency = true
  const edge = uv().x.mul(2).sub(1).abs()
  mat.opacityNode = float(1).sub(smoothstep(.05, 1, edge)).mul(softParticleDepthFactor(float(.65)))
  fadeGlowWithWater(mat, 'alpha')
  weighWaterHalf(mat)
  const mesh = new T.Mesh(geometry, mat)
  mesh.name = mat.name
  mesh.visible = false
  mesh.frustumCulled = false
  const detach = attachWaterHalf(mesh, new T.Mesh(geometry, mat), 0)
  const trails = Array.from({ length: COUNT }, () => ({
    start: new T.Vector3(), age: LIFE, phase: 0, hot: 0, strength: 0, dx: 0, dz: 0,
  }))
  let elapsed = 0, next = 0
  function update(dt: number, rider: T.Object3D, wind: T.Vector3, thermal: number, ridge: number) {
    const lift = thermal + ridge
    const active = lift > .1 && Number.isFinite(lift + wind.x + wind.z)
    if (!mesh.visible && !active) return
    const p = rider.position
    mesh.quaternion.copy(rider.quaternion).invert()
    elapsed += Math.min(.1, Math.max(0, dt))
    if (active && elapsed >= LIFE / COUNT) {
      elapsed = 0
      const trail = trails[next % COUNT]
      const angle = next++ * 2.39996
      const flow = Math.max(.1, Math.hypot(wind.x, wind.z))
      trail.age = 0
      trail.start.set(p.x + 4 * Math.cos(angle), p.y - 4, p.z + 4 * Math.sin(angle))
      trail.phase = angle
      trail.hot = thermal / lift
      trail.strength = Math.min(1, lift / 3)
      trail.dx = wind.x / flow * (1 - trail.hot)
      trail.dz = wind.z / flow * (1 - trail.hot)
    }
    let k = 0
    for (const t of trails) {
      t.age += dt
      if (t.age >= LIFE || t.start.distanceToSquared(p) > 32 ** 2) continue
      const age = t.age / LIFE
      const alpha = .78 * t.strength * Math.sin(Math.PI * age)
      const color = t.hot > .5 ? dust : ice
      for (let j = 0; j <= STEPS; j++) {
        const u = j / STEPS, h = age * 7 + u * 2.8
        const angle = t.phase + h * (.38 + t.hot * .55)
        const cs = Math.cos(angle), sn = Math.sin(angle)
        const radius = .22 + .56 * t.hot
        const x = t.start.x - p.x + cs * radius + h * t.dx * .5
        const y = t.start.y - p.y + h
        const z = t.start.z - p.z + sn * radius + h * t.dz * .5
        const taper = Math.sin(Math.PI * u), width = taper * .084
        positions.setXYZ(k, x - cs * width, y, z - sn * width)
        positions.setXYZ(k + 1, x + cs * width, y, z + sn * width)
        colors.setXYZW(k++, color.r, color.g, color.b, alpha * taper)
        colors.setXYZW(k++, color.r, color.g, color.b, alpha * taper)
      }
    }
    mesh.visible = k > 0
    geometry.setDrawRange(0, k / (2 * (STEPS + 1)) * STEPS * 6)
    if (k) positions.needsUpdate = colors.needsUpdate = true
  }
  return { mesh, update, dispose() {
    detach()
    mesh.removeFromParent()
    geometry.dispose()
    mat.dispose()
  } }
}
