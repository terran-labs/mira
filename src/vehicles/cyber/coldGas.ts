import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraWorldMatrix, exp, float, mix, modelWorldMatrixInverse,
  positionGeometry, positionWorld, smoothstep, vec3, vec4 } from 'three/tsl'
import { retire } from '../../core/retire'
import { createSoftDepthTexture, softParticleDepthFactor } from '../../fx/softDepth'
import { registerAcrossWater, unregisterAcrossWater } from '../../world/water/acrossSurface'
import { surfaceOffsetNode } from '../../world/water/sideOfSurface'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { hotExposureNode } from '../skins/hotExposure'
import { applyInlineRideFade } from '../effects/rideVisibility'
import { fireNoise } from '../effects/sprites'
import { thrusterOpacity, type JetPlume, type PlumeWater } from '../jetgen/JetPlume'
import type { ThrusterOut } from '../chassis/ThrusterPack'
import { cyberVapor } from './params'
import { CYBER_THRUSTER_SPEC as spec } from './shape'

export type Jets = Pick<ThrusterOut, 'pitch' | 'roll' | 'yaw' | 'boost' | 'belly' | 'retro'>
export const bumperPorts = [...spec.yaw, ...spec.retro]
const mouths = [...spec.rear, ...spec.lift, ...bumperPorts]
const lift = spec.rear.length, bumper = lift + spec.lift.length
const slices = 18
const capacity = cyberVapor.def.max!
const unit = (x: number) => Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0
const smooth = (x: number) => x * x * (3 - 2 * x)

/** Integrate valve travel separately from pressure. Reversing mid-stroke stays continuous. */
export class Valve {
  travel = 0
  pressure = 0
  opening = false
  firing = false
  puff = false
  credit = 0

  step(command: number, dt: number): void {
    const goal = unit(command)
    this.firing = goal > 0
    this.opening = goal > this.travel
    this.puff = this.opening && this.travel === 0
    if (!(dt > 0 && Number.isFinite(dt))) {
      this.travel = this.credit = 0
      this.puff = false
    } else {
      this.travel = this.opening ? Math.min(goal, this.travel + dt / .08) : Math.max(goal, this.travel - dt / .13)
    }
    this.pressure = smooth(this.travel)
    if (!goal) this.credit = 0
  }
}

function gasMaterial() {
  const m = new T.MeshBasicNodeMaterial({ name: 'cyber-condensation', transparent: true, depthWrite: false })
  const ball = attribute('gasBall', 'vec4') // body-space centre and radius
  const state = attribute('gasState', 'vec4') // column density, throat light, noise phase, eddy strength
  const view = modelWorldMatrixInverse.mul(cameraWorldMatrix)
  m.positionNode = ball.xyz.add(view.mul(vec4(positionGeometry.xy.mul(ball.w), 0, 0)).xyz)
  const q = positionGeometry.xy.toVarying()
  const depthTex = createSoftDepthTexture()
  // Each slice represents a spherical Gaussian. N dot V of its visible hemisphere
  // is sqrt(1-r²), so the squared facing term feathers even a view straight up the jet.
  m.opacityNode = Fn(() => {
    const alpha = float(0).toVar()
    const r2 = q.dot(q).toVar()
    If(r2.lessThan(1), () => {
      const facing2 = float(1).sub(r2)
      const edge = facing2.mul(exp(r2.mul(-3.2)))
      const curl = fireNoise(q.mul(2.3).add(state.z))
      const density = edge.mul(state.x).mul(curl.sub(.5).mul(state.w).add(1))
      // The whole batch belongs to air. Submerged exits retain JetPlume and its bubbles.
      const air = smoothstep(0, .09, surfaceOffsetNode(positionWorld).y)
      const soft = softParticleDepthFactor(ball.w.mul(.85), {
        depthTex, minRange: .055, nearStart: .15, nearEnd: .65,
      })
      alpha.assign(density.mul(soft).mul(air).clamp())
    })
    return alpha
  })()
  m.colorNode = mix(vec3(.58, .83, .95), vec3(3.5, 4.2, 4.6), state.y).mul(hotExposureNode())
  // The output hook supplies shared atmospheric scatter for straight alpha exactly once.
  return applyInlineRideFade(fadeGlowWithWater(m, 'alpha'), 'alpha')
}
let material: ReturnType<typeof gasMaterial> | undefined

/** Detached condensation occupies world space until upload, even as the chassis turns. */
export class ColdGas {
  readonly valves = mouths.map(() => new Valve())
  readonly pool = Array.from({ length: capacity }, () => ({
    position: new T.Vector3(), velocity: new T.Vector3(), age: 0, seed: 0, strength: 0,
  }))
  count = 0
  private clock = 0
  private serial = 0
  private validPose = false
  private readonly previous = new T.Vector3()
  private readonly velocity = new T.Vector3()
  private readonly point = new T.Vector3()
  private readonly direction = new T.Vector3()
  private readonly inverse = new T.Matrix4()
  private readonly geometry = new T.InstancedBufferGeometry()
  private readonly records = new T.InstancedInterleavedBuffer(
    new Float32Array((mouths.length * slices + capacity) * 8), 8,
  ).setUsage(T.StreamDrawUsage)
  private readonly range = { start: 0, count: 0 }
  private readonly balls = new T.InterleavedBufferAttribute(this.records, 4, 0)
  private readonly states = new T.InterleavedBufferAttribute(this.records, 4, 4)
  readonly mesh = new T.Mesh(this.geometry, material ??= gasMaterial())

  constructor() {
    const g = this.geometry
    g.setAttribute('position', new T.Float32BufferAttribute([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0], 3))
    g.setIndex([0,1,2, 0,2,3])
    g.computeVertexNormals()
    g.setAttribute('gasBall', this.balls)
    g.setAttribute('gasState', this.states)
    g.boundingSphere = new T.Sphere(new T.Vector3(), 24)
    g.instanceCount = 0
    this.mesh.name = 'cyber-cold-gas'
    this.mesh.visible = false
    this.mesh.renderOrder = 2
    registerAcrossWater(this.mesh, 'above')
  }

  private emit(i: number, strength: number, limit: number): void {
    if (this.count >= limit) return
    const w = this.pool[this.count++], port = mouths[i]
    const m = this.mesh.matrixWorld
    w.seed = (++this.serial * 2.399963) % (2 * Math.PI)
    w.age = 0
    w.strength = strength
    this.direction.set(-port.dir[0], -port.dir[1], -port.dir[2]).transformDirection(m)
    w.position.set(port.x, port.y, port.z).applyMatrix4(m).addScaledVector(this.direction, .08)
    w.velocity.copy(this.velocity).addScaledVector(this.direction, 7 + 3 * strength)
    w.velocity.x += Math.cos(w.seed) * .6
    w.velocity.z += Math.sin(w.seed) * .6
  }

  private drift(dt: number): void {
    const drag = Math.exp(-3.4 * dt)
    for (let i = this.count - 1; i >= 0; i--) {
      const w = this.pool[i]
      w.age += dt
      const t = w.age / .54
      if (t >= 1) {
        this.pool[i] = this.pool[--this.count]
        this.pool[this.count] = w
        continue
      }
      w.position.addScaledVector(w.velocity, (1 - drag) / 3.4)
      w.velocity.multiplyScalar(drag)
      w.velocity.y += dt * 1.7
      const phase = w.seed + t * 3
      const p = this.point.copy(w.position)
      p.x += Math.cos(phase) * .12 * t
      p.y += Math.sin(phase) * .10 * t
      p.applyMatrix4(this.inverse)
      const k = this.geometry.instanceCount++
      const fade = smooth(Math.min(1, t * 6)) * (1 - smooth(t))
      this.balls.setXYZW(k, p.x, p.y, p.z, .15 + t * .61)
      this.states.setXYZW(k, w.strength * .115 * fade, 0, phase, 1.45)
    }
  }

  private column(i: number, dry: number, dt: number, limit: number): void {
    const valve = this.valves[i], power = valve.pressure
    if (!power || dry <= 0) return
    const port = mouths[i], d = port.dir
    const flash = valve.opening ? 4 * power * (1 - power) : 0
    const phase = this.clock * 86 + i * 2.4
    const speed = Math.min(1, this.velocity.length() / 50)
    const reach = (i < lift ? 1.67 : 1.4) * power * (1 + .21 * speed + .028 * Math.sin(phase))
    const radius = 'r' in port ? port.r : .065
    const intensity = dry * power * (1 + .46 * flash + .055 * Math.sin(phase * .73))
    // Overlapping slices, close together at the throat. The first three pressure
    // maxima stay in place while the lower density fan flutters through them.
    for (let j = slices - 1; j >= 0; j--) {
      const t = j / slices, u = t * (.53 + .47 * t)
      const f = Math.sin(phase - 19 * u)
      const shock = (1 + Math.cos(32 * u + .24 * f)) * .5 * Math.max(0, 1 - u * 1.85)
      const r = radius * (1.65 + 3.6 * u + .34 * flash - .25 * shock) * (.72 + .28 * power)
      const axial = .025 + reach * u
      const k = this.geometry.instanceCount++
      this.balls.setXYZW(k, port.x - d[0] * axial + .023 * u * f,
        port.y - d[1] * axial + .018 * u * Math.cos(phase * .6 - u * 13), port.z - d[2] * axial, r)
      const density = Math.exp(-3.4 * u * u) * (1 - u) * (.25 + .23 * shock)
      this.states.setXYZW(k, density * intensity * thrusterOpacity.value / .4,
        (.45 + shock + flash) * Math.exp(-5 * u), i + u * 4 - this.clock * 5, .16 + u)
    }
    if (!limit || !valve.firing) return
    if (valve.puff) this.emit(i, dry, limit)
    valve.credit += dt * power * limit * .28
    if (valve.credit >= 1) {
      valve.credit %= 1
      this.emit(i, power * dry, limit)
    }
  }

  update(jets: Jets | null, dt: number, water: PlumeWater | undefined, main: JetPlume, sides: JetPlume[]): void {
    const step = dt > 0 && Number.isFinite(dt) ? Math.min(.15, dt) : 0
    const pitch = jets?.pitch ?? 0, roll = jets?.roll ?? 0, belly = jets?.belly ?? 0
    const base = Math.max(belly, Math.max(Math.abs(pitch), Math.abs(roll)) * .78)
    let active = false, maxLift = 0
    for (let i = 0; i < mouths.length; i++) {
      const port = mouths[i], v = this.valves[i]
      let target = jets?.boost ?? 0
      if (i >= bumper) target = port.dir[0] ? (jets?.yaw ?? 0) * Math.sign(port.dir[0] * port.z) : jets?.retro ?? 0
      else if (i >= lift) {
        const push = (Math.sign(-port.z) * pitch + Math.sign(port.x) * roll) * (belly ? .75 : 1)
        target = base * (1 + push)
      }
      v.step(target, step)
      if (i >= lift && i < bumper) maxLift = Math.max(maxLift, v.pressure)
      if (v.pressure) active = true
    }
    const boost = this.valves[0].pressure
    const ratio = maxLift > 0 ? 1 / maxLift : 0
    const v = this.valves
    main.setPortPush(v[lift].pressure * ratio - 1, v[lift+1].pressure * ratio - 1,
      v[lift+2].pressure * ratio - 1, v[lift+3].pressure * ratio - 1, true)
    main.setLevels(boost * 1.85, boost * 1.6, maxLift * 1.65, maxLift * 1.65, .95, .95)
    const wasWet = main.mesh.visible
    main.mesh.visible = boost > 0 || maxLift > 0
    if (wasWet || main.mesh.visible) main.setWater(water, step)
    for (let i = 0; i < sides.length; i++) {
      const jet = sides[i], power = v[i + bumper].pressure
      if (!power && !jet.mesh.visible) continue
      jet.mesh.visible = power > 0
      jet.setLevels(power * 1.4, power * 1.85, 0, 0)
      jet.setWater(water, step)
    }
    const limit = Math.min(capacity, Math.max(0, Math.floor(cyberVapor.value)))
    this.count = step ? Math.min(this.count, limit) : 0
    this.geometry.instanceCount = 0
    this.mesh.visible = false
    if (!active && !this.count) {
      // Keep a sample for the ignition puff even after a long coast.
      this.validPose = step > 0
      if (this.validPose) this.mesh.getWorldPosition(this.previous)
      return
    }
    this.clock = (this.clock + step) % (Math.PI * 200)
    this.mesh.updateWorldMatrix(true, false)
    const m = this.mesh.matrixWorld
    this.point.setFromMatrixPosition(m)
    this.velocity.subVectors(this.point, this.previous).multiplyScalar(this.validPose ? 1 / step : 0)
    if (this.velocity.lengthSq() > 160 * 160) { this.count = 0; this.velocity.setScalar(0) }
    this.previous.copy(this.point)
    this.validPose = true
    this.inverse.copy(m).invert()
    this.drift(step)
    for (let i = 0; i < mouths.length; i++) {
      this.column(i, i < bumper ? main.dryShare(i) : sides[i - bumper].dryShare(0), step, limit)
    }
    this.mesh.visible = this.geometry.instanceCount > 0
    if (this.mesh.visible) {
      // One contiguous upload. Three empties the range list after each submission.
      this.range.count = this.geometry.instanceCount * this.records.stride
      this.records.clearUpdateRanges()
      this.records.updateRanges.push(this.range)
      this.records.needsUpdate = true
    }
  }

  dispose(): void {
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.geometry.dispose()
    retire(this.mesh)
  }
}
