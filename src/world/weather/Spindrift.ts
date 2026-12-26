import * as T from 'three/webgpu'
import {
  attribute, cameraPosition, cameraWorldMatrix, mix, positionGeometry, select, sin, smoothstep, uniform,
  uv, varying, vec3, vec4,
} from 'three/tsl'
import { spindrift, worldSeed } from '../../../shared/params'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { fastNoise3 } from '../../core/shaderF16'
import { HeadlightSpot } from '../../vehicles/effects/headlightSpot'
import type { Environment } from '../Environment'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { LOOK_GLACIAL } from '../terrain/glacialFields'
import { rng } from '../terrain/noise'
import { LOOK_ALPINE } from '../terrain/settings'
import { MIRE_LOOK, mireMoodSpec } from './mireMood'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { prevailingWindHeading, prevailingWindStrength } from './wind'

const steps = 14, pitch = 7
const light = { side: 5, crystals: 320 }
const full = { side: 7, crystals: 960 }
const vertices = (steps + 1) * 2
const mod = T.MathUtils.euclideanModulo
const forward = new T.Vector3()
const toPlayer = new T.Vector3()
type Ground = Pick<Terrain, 'heightAt' | 'renderHeightAt' | 'surfaceAt' | 'liquidHeightAt' | 'lookIndex' | 'onRegenerate'>
type Sky = Pick<Environment, 'sunColor' | 'lightDirection' | 'horizonColor'> & { sunDirection?: T.Vector3 }

/** Keep the stretch from the chase camera to the player clear. Ease back to
 * the usual foreground when framing a landscape or looking away from the car. */
export function snowClearance(camera: T.Camera, player?: T.Vector3) {
  if (!player) return 2
  const distance = toPlayer.subVectors(player, camera.position).length()
  if (!(distance > 2 && distance < 18)) return 2
  forward.set(0, 0, -1).applyQuaternion(camera.quaternion)
  const inView = T.MathUtils.smoothstep(forward.dot(toPlayer) / distance, .75, .96)
  return 2 + (Math.min(distance, 10) - 2) * inView * (1 - T.MathUtils.smoothstep(distance, 12, 18))
}

function snowMesh(geometry: T.BufferGeometry, name: string) {
  const material = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
  applyCurve(material)
  const mesh = new T.Mesh(geometry, material)
  mesh.name = name
  mesh.visible = mesh.frustumCulled = false
  registerAcrossWater(mesh, 'above')
  return mesh
}

/** A small rolling grid. Each strip keeps its ground samples until the wind turns
 * or the gust subsides. Only the moving strands and the lift run every frame. */
class Gusts {
  readonly geometry = new T.BufferGeometry()
  private readonly slots = Array.from({ length: full.side ** 2 }, () => ({ x: NaN, z: NaN, cycle: NaN }))
  private readonly points = new T.BufferAttribute(new Float32Array(this.slots.length * vertices * 3), 3)
  // All four strand components are in [0,1]. The saved eight bytes per vertex
  // carry the horizontal normal without growing the vertex buffers.
  private readonly shapes = new T.BufferAttribute(new Uint16Array(this.slots.length * vertices * 4), 4, true)
  private readonly planes = new T.BufferAttribute(new Float32Array(this.slots.length * vertices * 4), 4)

  constructor() {
    const indices = []
    for (let i = 0; i < this.slots.length; i++) {
      for (let j = 0; j < steps; j++) {
        const k = i * vertices + 2 * j
        indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3)
      }
    }
    this.geometry.setIndex(indices)
    this.geometry.setAttribute('position', this.points.setUsage(T.StreamDrawUsage))
    this.geometry.setAttribute('strand', this.shapes.setUsage(T.StreamDrawUsage))
    this.geometry.setAttribute('gustPlane', this.planes.setUsage(T.StreamDrawUsage))
  }

  reset() { for (const slot of this.slots) slot.x = NaN }

  update(ground: Ground, alpine: boolean, eye: T.Vector3, side: number, heading: number, seconds: number) {
    const x0 = Math.round(eye.x / pitch) - (side >> 1), z0 = Math.round(eye.z / pitch) - (side >> 1)
    let changed = false
    for (let x = x0; x < x0 + side; x++) for (let z = z0; z < z0 + side; z++) {
      const index = mod(x, side) + side * mod(z, side)
      const slot = this.slots[index]
      const seed = worldSeed.value ^ Math.imul(x, 73856093) ^ Math.imul(z, 19349663)
      const phase = (seed & 65535) / 65536
      const cycle = Math.floor(seconds / 7 + phase)
      if (slot.x === x && slot.z === z && slot.cycle === cycle) continue
      slot.x = x
      slot.z = z
      slot.cycle = cycle
      const random = rng(seed ^ Math.imul(cycle, 83492791))
      const cx = (x + (random() - .5) * .84) * pitch, cz = (z + (random() - .5) * .84) * pitch
      const angle = heading + (random() - .5) * .46
      const dx = Math.cos(angle), dz = Math.sin(angle)
      const length = 9 + random() * 8, height = .48 + random() * .9
      const snowy = !alpine || ground.surfaceAt?.(cx, cz) === 'snow'
      for (let j = 0; j <= steps; j++) {
        const u = j / steps, along = length * (u - .5), bend = .46 * Math.sin(7 * u + phase * 23)
        const px = cx + dx * along - dz * bend, pz = cz + dz * along + dx * bend
        // The cross section is vertical even on a hill. Rotate the tangent of
        // the bent centreline by 90 degrees in XZ to get the sheet normal.
        const slope = .46 * 7 * Math.cos(7 * u + phase * 23) / length
        const scale = 1 / Math.sqrt(1 + slope * slope)
        const nx = -(dz + dx * slope) * scale, nz = (dx - dz * slope) * scale
        const y = ground.renderHeightAt?.(px, pz) ?? ground.heightAt(px, pz)
        const dry = snowy && Number.isFinite(y) && y >= (ground.liquidHeightAt?.(px, pz) ?? -Infinity)
        const k = index * vertices + 2 * j
        for (let edge = 0; edge < 2; edge++) {
          const rise = dry ? edge * height * (u * .36 + .64) : 0
          this.points.setXYZ(k + edge, px, Number.isFinite(y) ? y + rise : 0, pz)
          this.shapes.setXYZW(k + edge, u, edge, phase, dry ? Math.min(height, 1) : 0)
          this.planes.setXYZW(k + edge, cx, cz, nx, nz)
        }
      }
      changed = true
    }
    if (changed) this.planes.needsUpdate = this.points.needsUpdate = this.shapes.needsUpdate = true
    this.geometry.setDrawRange(0, side * side * steps * 6)
  }
}

/** The same sky and nearby lights for both batches. Interpolate their light
 * across the sheets so only the thread detail needs per-pixel arithmetic. */
class SnowLight {
  readonly hearth = uniform(new T.Vector4())
  readonly lamp = uniform(new T.Vector4())
  readonly axis = uniform(new T.Vector4())
  readonly sky = uniform(new T.Vector3())
  readonly sun = uniform(new T.Vector3())
  readonly direction = uniform(new T.Vector3())
  private camp?: T.Object3D
  private spot?: HeadlightSpot
  private readonly origin = new T.Vector3()
  private readonly aim = new T.Vector3()

  update(scene: T.Scene, sky: Sky) {
    if (this.camp?.parent !== scene) this.camp = scene.children.find(o => o.name === 'Yeti camp')
    const camp = this.camp
    this.hearth.value.w = 0
    if (camp?.visible) {
      const p = camp.position
      this.hearth.value.set(p.x, p.y + .75, p.z, 1)
    }
    if (this.spot?.parent?.parent !== scene) {
      this.spot = scene.children.find(o => o.children[0] instanceof HeadlightSpot)?.children[0] as HeadlightSpot | undefined
    }
    const spot = this.spot
    this.lamp.value.w = 0
    if (spot && spot.intensity > 0) {
      const p = this.origin.setFromMatrixPosition(spot.matrixWorld)
      const d = this.aim.setFromMatrixPosition(spot.target.matrixWorld).sub(p).normalize()
      this.axis.value.set(d.x, d.y, d.z, Math.cos(spot.angle))
      this.lamp.value.set(p.x, p.y, p.z, Math.min(1, spot.intensity / 100))
    }
    this.sky.value.setFromColor(sky.horizonColor).multiplyScalar(.48).addScalar(.004)
    this.sun.value.setFromColor(sky.sunColor)
    this.direction.value.copy(sky.lightDirection)
  }

  at(p: T.Node<'vec3'>, ray = p.sub(cameraPosition).normalize()) {
    const fire = p.sub(this.hearth.xyz)
    const warmth = this.hearth.w.mul(1.6).div(fire.dot(fire).mul(.22).add(1))
    const beam = p.sub(this.lamp.xyz)
    const cone = beam.dot(this.axis.xyz).div(beam.length().max(.01))
    const headlight = smoothstep(this.axis.w, 1, cone).mul(this.lamp.w).div(beam.dot(beam).mul(.015).add(1))
    const forward = ray.dot(this.direction).clamp()
    return varying(this.sky.mul(vec3(.72, .92, 1.26))
      .add(this.sun.mul(forward.pow(4).mul(.57).add(.22)))
      .add(vec3(1, .49, .14).mul(warmth)).add(vec3(1, .98, .87).mul(headlight)))
  }
}

export class Spindrift implements System {
  private readonly gusts = new Gusts()
  readonly ribbons = snowMesh(this.gusts.geometry, 'Spindrift')
  readonly motes = snowMesh(new T.InstancedBufferGeometry(), 'Ice crystals')
  private readonly lighting = new SnowLight()
  private readonly clock = uniform(0)
  private readonly flow = uniform(0)
  private readonly range = uniform(new T.Vector2(2, 1))
  private readonly strength = uniform(0)
  private readonly drift = uniform(new T.Vector3())
  private readonly floor = uniform(0)
  private readonly unlisten?: () => void
  private readonly snow = uniform(0)
  private readonly sporeMode = uniform(0)
  private readonly sporeGlow = uniform(1)
  private disposed = false

  constructor(private readonly game: Pick<Game, 'scene' | 'camera'>, private readonly ground: Ground, private readonly sky: Sky) {
    this.buildRibbons()
    this.buildMotes()
    this.unlisten = ground.onRegenerate?.(() => this.gusts.reset())
    game.scene.add(this.ribbons, this.motes)
  }

  private buildRibbons() {
    const m = this.ribbons.material
    m.side = T.DoubleSide
    m.forceSinglePass = true
    const shape = attribute('strand', 'vec4')
    const u = shape.x, v = shape.y, phase = shape.z
    const age = this.clock.div(7).add(phase).fract()
    const gust = smoothstep(0, .18, age).mul(smoothstep(.64, 1, age).oneMinus())
    const wave = sin(u.mul(10).add(phase.mul(23)).sub(this.flow.mul(.86)))
    const lift = wave.add(1).mul(.085).add(.1)
    const p = positionGeometry.add(vec3(0, lift, 0))
    m.positionNode = p
    const delta = p.sub(cameraPosition), ray = delta.normalize()
    m.colorNode = this.lighting.at(p, ray)
    const plane = attribute('gustPlane', 'vec4')
    const cell = plane.xy.sub(cameraPosition.xz)
    const d2 = delta.dot(delta)
    // Reuse the lighting ray and the near ramp for both sides of the sheet.
    // Squared distances avoid both length operations on the old vertex path.
    const facing = ray.xz.dot(plane.zw).abs().sub(.15).mul(3)
    const near = d2.sub(this.range.x).mul(1 / 32)
    const far = cell.dot(cell).max(d2).mul(this.range.y)
    const fade = smoothstep(0, 1, near.min(facing)).mul(smoothstep(.49, 1, far).oneMinus())
    const a = varying(vec4(u, v, phase, fade.mul(gust).mul(shape.w)))
    const x = a.x.mul(13).add(a.z.mul(81)).sub(this.flow)
    const y = a.y.mul(2).sub(1)
    const bend = fastNoise3(vec3(x.mul(.42), y, a.z.mul(13)))
    const strand = fastNoise3(vec3(x.mul(.58), y.mul(4).add(bend.mul(2.8)), a.z.mul(37)))
    const fine = sin(y.mul(31).add(bend.mul(11)).add(x.mul(1.4)))
    const edge = y.mul(y).oneMinus().clamp().pow(2)
      .mul(smoothstep(0, .27, a.x)).mul(smoothstep(.58, 1, a.x).oneMinus())
    m.opacityNode = edge.mul(a.w).mul(smoothstep(-.42, .65, strand))
      .mul(fine.mul(.16).add(.84)).mul(this.strength)
  }

  private buildMotes() {
    const g = this.motes.geometry as T.InstancedBufferGeometry
    g.instanceCount = 1
    const quad = new T.PlaneGeometry(2, 2)
    g.setIndex(quad.index)
    g.setAttribute('position', quad.attributes.position)
    g.setAttribute('uv', quad.attributes.uv)
    const random = rng(0x1291)
    g.setAttribute('flake', new T.InstancedBufferAttribute(Float32Array.from({ length: full.crystals * 4 }, random), 4))
    const m = this.motes.material
    const seed = attribute('flake', 'vec4')
    const span = mix(vec3(26, 13, 26), vec3(38, 22, 38), this.sporeMode)
    // World-fixed volume. The last two metres on every face fade before recycling.
    const flutter = sin(this.clock.mul(mix(1.6, 0.85, this.sporeMode)).add(seed.x.mul(70)))
    const sway = mix(0.27, 0.72, this.sporeMode)
    const local = seed.xyz.add(this.drift.sub(cameraPosition).add(vec3(flutter.mul(sway), 0, flutter.mul(sway.mul(0.7)))).div(span))
      .add(.5).fract().sub(.5)
    const delta = local.mul(span), centre = cameraPosition.add(delta)
    const distance = delta.length()
    const farStart = mix(9, 13, this.sporeMode)
    const farEnd = mix(13, 19, this.sporeMode)
    const fade = smoothstep(1.8, 3.8, distance).mul(smoothstep(farStart, farEnd, distance).oneMinus())
      .mul(smoothstep(.32, .49, local.y.abs()).oneMinus()).mul(smoothstep(0, .4, centre.y.sub(this.floor)))
    const snowSize = seed.w.pow(3).mul(.018).add(.009).add(distance.mul(.0007))
    const sporeSize = seed.w.pow(2).mul(.046).add(.022).add(distance.mul(.0016))
    const size = mix(snowSize, sporeSize, this.sporeMode)
    const offset = cameraWorldMatrix.mul(vec4(positionGeometry.xy.mul(size), 0, 0)).xyz
    m.positionNode = centre.add(offset)
    const pulse = sin(this.clock.mul(1.5).add(seed.y.mul(52))).mul(.38).add(.62)
    const sporeHue = select(seed.w.greaterThan(.68), vec3(.76, 1.0, .30), vec3(.16, 1.0, .74))
    const sporeCol = sporeHue.mul(pulse).mul(this.sporeGlow)
    m.colorNode = mix(this.lighting.at(centre).mul(2.6), sporeCol, this.sporeMode)
    const spot = uv().sub(.5).mul(2)
    m.opacityNode = spot.dot(spot).oneMinus().clamp().pow(mix(2.0, 1.65, this.sporeMode)).mul(this.snow)
      .mul(varying(fade.mul(flutter.mul(.16).add(.62)).mul(seed.w.mul(.6).add(.4))))
  }

  private eligible() {
    const look = this.ground.lookIndex?.()
    if (this.disposed) return false
    if (look === MIRE_LOOK) return true
    return spindrift.value > 0 && (look === LOOK_GLACIAL || look === LOOK_ALPINE)
  }

  update(dt: number) {
    const eye = this.game.camera.position
    const look = this.ground.lookIndex?.()
    const isMire = look === MIRE_LOOK
    const mireSpores = isMire ? mireMoodSpec(look)?.spores : null
    if (isMire) {
      this.sporeMode.value = 1
      this.ribbons.visible = false
      const active = !this.disposed && Boolean(mireSpores?.enabled) && Number.isFinite(eye.x + eye.y + eye.z)
      const height = active ? this.ground.heightAt(eye.x, eye.z) : NaN
      const water = active ? this.ground.liquidHeightAt?.(eye.x, eye.z) ?? -Infinity : -Infinity
      const above = eye.y - height
      const inZone = active && above > -1 && above < 90 && eye.y > water
      this.snow.value = inZone ? Math.min(1, this.snow.value + dt * 2.5) : Math.max(0, this.snow.value - dt * 2.5)
      this.motes.visible = active && this.snow.value > 0 && eye.y > water
      if (!this.motes.visible) return
      const heading = prevailingWindHeading(), wind = prevailingWindStrength()
      this.clock.value += dt
      const speed = dt * (0.35 + wind * 0.65)
      const shift = this.drift.value
      shift.set(mod(shift.x + speed * Math.cos(heading), 38), mod(shift.y + dt * .24, 22), mod(shift.z + speed * Math.sin(heading), 38))
      this.floor.value = Math.max(water, eye.y - 14)
      const sunY = this.sky.sunDirection?.y ?? this.sky.lightDirection.y
      const dayShare = T.MathUtils.smoothstep(sunY, -0.06, 0.34)
      this.sporeGlow.value = 5.4 - 4.45 * dayShare
      const g = this.motes.geometry as T.InstancedBufferGeometry
      g.instanceCount = spindrift.value >= 2 ? mireSpores!.countDesktop : mireSpores!.countPhone
      return
    }
    this.sporeMode.value = 0
    const alpine = look === LOOK_ALPINE
    const enabled = this.eligible() && Number.isFinite(eye.x + eye.y + eye.z)
    const height = enabled ? this.ground.heightAt(eye.x, eye.z) : NaN
    const water = enabled ? this.ground.liquidHeightAt?.(eye.x, eye.z) ?? -Infinity : -Infinity
    const above = eye.y - height
    const onSnow = enabled && above > -1 && above < 40 && eye.y > water &&
      (!alpine || this.ground.surfaceAt?.(eye.x, eye.z) === 'snow')
    this.snow.value = onSnow ? Math.min(1, this.snow.value + dt * 2) : Math.max(0, this.snow.value - dt * 2)
    this.ribbons.visible = this.motes.visible = enabled && this.snow.value > 0 && eye.y > water
    if (!this.motes.visible) return

    const budget = spindrift.value >= 2 ? full : light
    const heading = prevailingWindHeading(), wind = prevailingWindStrength()
    this.clock.value += dt
    this.flow.value += dt * (1 + wind * 4)
    const speed = dt * wind * 2
    const shift = this.drift.value
    shift.set(mod(shift.x + speed * Math.cos(heading), 26), mod(shift.y - dt * .32, 13), mod(shift.z + speed * Math.sin(heading), 26))
    this.floor.value = Math.max(water, eye.y - 8)
    this.lighting.update(this.game.scene, this.sky)
    const radius = (budget.side >> 1) * pitch
    const clearance = snowClearance(this.game.camera, this.game.scene.userData.playerVehicleCache?.active?.object.position)
    this.range.value.set(clearance * clearance, 1 / (radius * radius))
    this.strength.value = Math.min(1, wind * 5) * (budget === light ? .18 : .28) * this.snow.value
    this.ribbons.visible = this.strength.value > 0 && above < radius
    if (this.ribbons.visible) this.gusts.update(this.ground, alpine, eye, budget.side, heading, this.clock.value)
    const g = this.motes.geometry as T.InstancedBufferGeometry
    g.instanceCount = budget.crystals
  }

  prepareWorldCapture() { this.update(0) }
  *precompileMeshes() {
    if (this.eligible()) {
      if (this.ground.lookIndex?.() !== MIRE_LOOK) yield this.ribbons
      yield this.motes
    }
  }
  precompileQualityMeshes() { return this.precompileMeshes() }

  dispose() {
    this.disposed = true
    this.unlisten?.()
    for (const mesh of [this.ribbons, this.motes]) {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.material.dispose()
      retire(mesh)
    }
  }
}
