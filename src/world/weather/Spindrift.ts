import { softenParticle } from '../../fx/softDepth'
import * as T from 'three/webgpu'
import {
  attribute, cameraPosition, cameraWorldMatrix, positionGeometry, sin, smoothstep, uniform,
  uv, varying, vec3, vec4,
} from 'three/tsl'
import { seaDrift, spindrift, worldSeed } from '../../../shared/params'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { fastNoise3 } from '../../core/shaderF16'
import { HeadlightSpot } from '../../vehicles/effects/headlightSpot'
import type { Environment } from '../Environment'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { nightAmount } from '../sky/skyMath'
import { LOOK_GLACIAL } from '../terrain/glacialFields'
import { rng } from '../terrain/noise'
import { LOOK_ALPINE } from '../terrain/settings'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { prevailingWindHeading, prevailingWindStrength } from './wind'

const steps = 14, flatPitch = 7
const light = { side: 5, crystals: 320 }
const full = { side: 7, crystals: 960 }
const vertices = (steps + 1) * 2
// Rise over run of the ground along a strip: whole up to 45 degrees, gone at 60. A strip stands upright, so
// up a wall it is seen nearly edge on and draws a line like a wire (#1491).
const lies = Math.tan(45 * Math.PI / 180), hangs = Math.tan(60 * Math.PI / 180)
const mod = T.MathUtils.euclideanModulo
const forward = new T.Vector3()
const toPlayer = new T.Vector3()
type Ground = Pick<Terrain, 'heightAt' | 'renderHeightAt' | 'surfaceAt' | 'liquidHeightAt' | 'lookIndex' | 'onRegenerate' | 'regeneratedByReshape' | 'iceSurfaceLevel'>
/** Low winding drift over a frozen sea (#1505): slots further apart, lanes along the wind, and gust fronts that run down them.
 * The shader draws the same number of threads on every piece from end to end, so a strip is laid as short veils, not as one
 * long ribbon. Lengths, widths, `spread`, `rise` of the high edge and `clear` in metres. `thin` is the least share of its
 * weight a veil may have, and `hole` the least a place along it may have. `noon` is how much stronger the drift is under a
 * high sun, when it is white on white. What a veil costs is the pixels it covers, seen or not, so phones lay fewer of them
 * and leave out their tips, before `from` and after `to` along them, and the share `trim` of their width at either side:
 * the shader draws next to nothing there. When the wind has turned by `veer` radians the lanes turn too, one after another
 * within `slow` seconds: all at once would leave the ice bare. */
const snake = {
  pitch: 10, phonePitch: 8, lane: 5, front: 63, bend: 1.5, turns: .24, veils: 3, hurry: 2.6, length: 10, width: 2.8, spread: 2,
  rise: .4, thin: .6, hole: .4, clear: 6, strength: 2.2, noon: 1.9,
  phoneVeils: 2, phoneWidth: 2.8, phoneStrength: 3.6, from: .05, to: .93, trim: .05, veer: .2, slow: 28,
}
const swell = [.6, .9, 1, .95, .7], veil = swell.length

/** Metres between slots. Phones have fewer strips, so their low drift stands closer together. */
function spacing(side: number, snakes: boolean) {
  return snakes ? side === full.side ? snake.pitch : snake.phonePitch : flatPitch
}

/** The ground a strip lies on. A frozen sea's ice is a surface of its own above the drawn bed. */
function surface(ground: Ground, x: number, z: number) {
  const drawn = ground.renderHeightAt?.(x, z) ?? ground.heightAt(x, z)
  return seaDrift.value > 0 && drawn < (ground.iceSurfaceLevel ?? -Infinity) ? Math.max(drawn, ground.heightAt(x, z)) : drawn
}

/** Whether the frozen sea lies here, not an inland lake or an open lead. */
function onSea(ground: Ground, x: number, z: number) {
  return ground.surfaceAt?.(x, z) === 'ice' && (ground.renderHeightAt?.(x, z) ?? ground.heightAt(x, z)) < (ground.iceSurfaceLevel ?? -Infinity)
}
type Sky = Pick<Environment, 'sunColor' | 'lightDirection' | 'horizonColor'> & { sunDirection?: T.Vector3 }

/** Whether loose snow lies here to blow. Alpine's meadows and rock have none, nor has Glacial's bare slate (#1441).
 * With `crossing`, also where it only blows across: a track or a road through the snow. */
function loose(ground: Ground, alpine: boolean, x: number, z: number, crossing = false) {
  const kind = ground.surfaceAt?.(x, z)
  if (crossing && (kind === 'track' || kind === 'road')) return true
  return alpine ? kind === 'snow' : kind === undefined || kind === 'snow' || kind === 'ice'
}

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
  private readonly slots = Array.from({ length: full.side ** 2 }, () => ({ x: NaN, z: NaN, cycle: NaN, start: NaN, heading: NaN, part: 0 }))
  private readonly points = new T.BufferAttribute(new Float32Array(this.slots.length * vertices * 3), 3)
  // All four strand components are in [0,1]. The saved eight bytes per vertex
  // carry the horizontal normal without growing the vertex buffers.
  private readonly shapes = new T.BufferAttribute(new Uint16Array(this.slots.length * vertices * 4), 4, true)
  private readonly planes = new T.BufferAttribute(new Float32Array(this.slots.length * vertices * 4), 4)
  /** The ground under the strip being laid: x, height and z of each point. */
  private readonly line = new Float64Array((steps + 1) * 3)
  /** The way the lanes of low drift run or are turning to, and since when. It follows the wind in steps. */
  private heading = NaN
  private turned = -Infinity

  constructor() {
    const indices = []
    for (let i = 0; i < this.slots.length; i++) {
      for (let j = 0; j < steps; j++) {
        const k = i * vertices + 2 * j
        indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3)
      }
    }
    // The same strips again as veils, without the faces between one veil and the next. Those would draw nothing and cost
    // as much as the rest.
    for (let i = 0; i < this.slots.length; i++) {
      for (let j = 0; j < steps; j++) {
        const k = i * vertices + 2 * j
        if (j % veil < veil - 1) indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3)
      }
    }
    this.geometry.setIndex(indices)
    this.geometry.setAttribute('position', this.points.setUsage(T.StreamDrawUsage))
    this.geometry.setAttribute('strand', this.shapes.setUsage(T.StreamDrawUsage))
    this.geometry.setAttribute('gustPlane', this.planes.setUsage(T.StreamDrawUsage))
  }

  reset() {
    for (const slot of this.slots) slot.x = NaN
    this.heading = NaN
    this.turned = -Infinity
  }

  /** How steeply the ground climbs or falls between two neighbouring points of the strip, as rise over run. */
  private climb(a: number, b: number) {
    const l = this.line
    return Math.abs(l[b + 1] - l[a + 1]) / Math.hypot(l[b] - l[a], l[b + 2] - l[a + 2])
  }

  /** One strip of low drift, laid as short thin veils that cross and part again. Strips of a lane share one winding line
   * for a whole gust, so they join into a train. */
  private snake(ground: Ground, alpine: boolean, index: number, x: number, z: number, side: number, seconds: number) {
    const slot = this.slots[index], here = slot.x === x && slot.z === z
    // A strip keeps to the timing it was laid with, so that a turn of the wind changes none in the middle of its gust.
    if (here && Math.floor(seconds / 7 + slot.start) === slot.cycle) return false
    const phone = side !== full.side, pitch = spacing(side, true), veils = phone ? snake.phoneVeils : snake.veils
    const from = phone ? snake.from : 0, to = phone ? snake.to : 1, trim = phone ? snake.trim : 0
    // Each lane turns at a moment of its own, and until then its strips are laid as before.
    const h = here && seconds < this.turned + slot.part * snake.slow ? slot.heading : this.heading, dx = Math.cos(h), dz = Math.sin(h)
    const s0 = (x * dx + z * dz) * pitch, lane = Math.round((z * dx - x * dz) * pitch / snake.lane)
    const part = rng(worldSeed.value ^ Math.imul(lane, 73856093))(), start = part - s0 / snake.front
    const phase = mod(start, 1), cycle = Math.floor(seconds / 7 + start)
    // On a lane that has turned since, the gust that runs now is already half way: this place stays bare until the next one.
    const late = here && slot.heading !== h
    slot.x = x
    slot.z = z
    slot.cycle = cycle
    slot.start = start
    slot.heading = h
    slot.part = part
    const train = rng(worldSeed.value ^ Math.imul(lane, 19349663) ^ Math.imul(cycle, 83492791))
    const across = lane * snake.lane + (train() - .5) * 4, bend = train() * 6.28, twist = train() * 6.28, force = Math.min(1, .45 + train())
    const own = rng(worldSeed.value ^ Math.imul(x, 73856093) ^ Math.imul(z, 19349663) ^ Math.imul(cycle, 83492791))
    const middle = s0 + (own() - .5) * 7, reach = 18 + own() * 10, line = this.line
    const winding = (s: number) => across + snake.bend * Math.sin(s * snake.turns + bend) + .25 * Math.sin(s * .483 + twist)
    const cx = middle * dx - winding(middle) * dz, cz = middle * dz + winding(middle) * dx, snowy = !late && loose(ground, alpine, cx, cz)
    for (let n = 0; n < veils; n++) {
      const centre = middle + reach * ((n + .5) / veils - .5 + (own() - .5) * .2), length = snake.length * (.7 + own() * .6)
      const width = (phone ? snake.phoneWidth : snake.width) * (.6 + own() * .8), height = .1 + own() * snake.rise
      const aside = (own() - .5) * 2 * snake.spread, lean = (own() - .5) * .16, thick = force * T.MathUtils.lerp(snake.thin, 1, own())
      const at = (s: number) => winding(s) + aside + lean * (s - centre)
      // Thin places along the veil, and nothing at its ends.
      const place = () => T.MathUtils.lerp(snake.hole, 1, own()), body = [0, place(), place(), place(), 0]
      // A slightly different moment and pattern for each. It stays inside the second in which a gust draws nothing.
      const moment = mod(phase + (n - 1) * .012, 1)
      for (let edge = 0; edge < 2; edge++) {
        for (let j = 0; j < veil; j++) {
          const s = centre + length * (T.MathUtils.lerp(from, to, j / (veil - 1)) - .5), t = at(s) + (edge - .5) * (1 - 2 * trim) * width * swell[j]
          const px = line[3 * j] = s * dx - t * dz, pz = line[3 * j + 2] = s * dz + t * dx
          line[3 * j + 1] = surface(ground, px, pz)
        }
        for (let j = 0; j < veil; j++) {
          const u = T.MathUtils.lerp(from, to, j / (veil - 1)), i = 3 * j, px = line[i], y = line[i + 1], pz = line[i + 2], s = centre + length * (u - .5)
          const steep = Math.max(j > 0 ? this.climb(i - 3, i) : 0, j < veil - 1 ? this.climb(i, i + 3) : 0)
          const rest = 1 - T.MathUtils.smoothstep(steep, lies, hangs)
          const dry = snowy && rest > 0 && y >= (ground.liquidHeightAt?.(px, pz) ?? -Infinity) && loose(ground, alpine, px, pz, true)
          const k = index * vertices + 2 * (n * veil + j) + edge
          const slope = snake.bend * snake.turns * Math.cos(s * snake.turns + bend) + .25 * .483 * Math.cos(s * .483 + twist) + lean
          // The shader lifts every strip by 0.1 to 0.27 m; take the least of it back, so that the low edge lies on the ice.
          this.points.setXYZ(k, px, Number.isFinite(y) ? y - .1 + (dry ? edge * height : 0) : 0, pz)
          this.shapes.setXYZW(k, u, edge ? 1 - trim : trim, moment, dry ? thick * body[j] * rest : 0)
          // It fades by the distance of its slot, so it is clear at the moment the grid lays it or takes it away. It lies nearly
          // flat and may be seen from almost any side: the long normal lets the fade for a sheet seen edge on begin only within
          // a few degrees.
          this.planes.setXYZW(k, x * pitch, z * pitch, -(dz + dx * slope) * 6, (dx - dz * slope) * 6)
        }
      }
    }
    // The points of a veil that is not laid lie in one place, where they draw nothing.
    for (let k = index * vertices + 2 * veils * veil; k < (index + 1) * vertices; k++) {
      this.points.setXYZ(k, cx, 0, cz)
      this.shapes.setXYZW(k, 0, 0, 0, 0)
    }
    return true
  }

  update(ground: Ground, alpine: boolean, eye: T.Vector3, side: number, heading: number, seconds: number, snakes = false) {
    const pitch = spacing(side, snakes)
    const x0 = Math.round(eye.x / pitch) - (side >> 1), z0 = Math.round(eye.z / pitch) - (side >> 1)
    let changed = false
    if (snakes && !(Math.abs(heading - this.heading) < snake.veer) && seconds >= this.turned + snake.slow) {
      if (Number.isFinite(this.heading)) this.turned = seconds
      this.heading = Math.round(heading * 16) / 16
    }
    for (let x = x0; x < x0 + side; x++) for (let z = z0; z < z0 + side; z++) {
      const index = mod(x, side) + side * mod(z, side)
      const slot = this.slots[index]
      if (snakes) {
        changed = this.snake(ground, alpine, index, x, z, side, seconds) || changed
        continue
      }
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
      const snowy = loose(ground, alpine, cx, cz), line = this.line
      for (let j = 0; j <= steps; j++) {
        const u = j / steps, along = length * (u - .5), bend = .46 * Math.sin(7 * u + phase * 23)
        const px = line[3 * j] = cx + dx * along - dz * bend, pz = line[3 * j + 2] = cz + dz * along + dx * bend
        line[3 * j + 1] = surface(ground, px, pz)
      }
      for (let j = 0; j <= steps; j++) {
        const u = j / steps, i = 3 * j, px = line[i], y = line[i + 1], pz = line[i + 2]
        // The cross section is vertical even on a hill. Rotate the tangent of
        // the bent centreline by 90 degrees in XZ to get the sheet normal.
        const slope = .46 * 7 * Math.cos(7 * u + phase * 23) / length
        const scale = 1 / Math.sqrt(1 + slope * slope)
        const nx = -(dz + dx * slope) * scale, nz = (dx - dz * slope) * scale
        // The steeper of the two steps beside the point, so that a steep step fades at both of its ends.
        const steep = Math.max(j > 0 ? this.climb(i - 3, i) : 0, j < steps ? this.climb(i, i + 3) : 0)
        const rest = 1 - T.MathUtils.smoothstep(steep, lies, hangs)
        const dry = snowy && rest > 0 && y >= (ground.liquidHeightAt?.(px, pz) ?? -Infinity) && loose(ground, alpine, px, pz, true)
        const k = index * vertices + 2 * j
        for (let edge = 0; edge < 2; edge++) {
          const rise = dry ? edge * height * (u * .36 + .64) : 0
          this.points.setXYZ(k + edge, px, Number.isFinite(y) ? y + rise : 0, pz)
          this.shapes.setXYZW(k + edge, u, edge, phase, dry ? Math.min(height, 1) * rest : 0)
          this.planes.setXYZW(k + edge, cx, cz, nx, nz)
        }
      }
      changed = true
    }
    if (changed) this.planes.needsUpdate = this.points.needsUpdate = this.shapes.needsUpdate = true
    if (snakes) this.geometry.setDrawRange(this.slots.length * steps * 6, side * side * snake.veils * (veil - 1) * 6)
    else this.geometry.setDrawRange(0, side * side * steps * 6)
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
  private readonly twilight = uniform(0)
  /** Whether low drift is laid now, and how far the change to it or back has faded in. */
  private snakes = false
  private turn = 1

  private disposed = false

  constructor(private readonly game: Pick<Game, 'scene' | 'camera'>, private readonly ground: Ground, private readonly sky: Sky) {
    this.buildRibbons()
    this.buildMotes()
    this.unlisten = ground.onRegenerate?.(() => { if (!ground.regeneratedByReshape?.()) this.gusts.reset() })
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
    softenParticle(m, .22)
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
    const span = vec3(26, 13, 26)
    // World-fixed volume. The last two metres on every face fade before recycling.
    const flutter = sin(this.clock.mul(1.6).add(seed.x.mul(70)))
    const local = seed.xyz.add(this.drift.sub(cameraPosition).add(vec3(flutter.mul(.27), 0, flutter.mul(.189))).div(span))
      .add(.5).fract().sub(.5)
    const delta = local.mul(span), centre = cameraPosition.add(delta)
    const distance = delta.length()
    const fade = smoothstep(1.8, 3.8, distance).mul(smoothstep(9, 13, distance).oneMinus())
      .mul(smoothstep(.32, .49, local.y.abs()).oneMinus()).mul(smoothstep(0, .4, centre.y.sub(this.floor)))
    // A few larger, loose tufts rock across the prevailing wind with the
    // crystals. Keep the same radial feather and let the wider tufts thin out.
    const tuft = smoothstep(.78, 1, seed.w).mul(this.twilight)
    const size = seed.w.pow(3).mul(.018).add(.009).add(distance.mul(.0007))
      .mul(tuft.mul(flutter.mul(.24).add(.85)).add(1))
    const offset = cameraWorldMatrix.mul(vec4(positionGeometry.xy.mul(size), 0, 0)).xyz
    m.positionNode = centre.add(offset)
    // Use the same wrapped hearth and sky as the strips. Let the cool fill
    // read away from the fire, and soften the change to amber at its edge.
    const fire = centre.sub(this.lighting.hearth.xyz)
    const warm = smoothstep(4, 81, fire.dot(fire)).oneMinus().mul(this.lighting.hearth.w)
    const tint = vec3(.018, .032, .064).add(vec3(.34, .13, .025).mul(warm))
    m.colorNode = this.lighting.at(centre).mul(2.6).add(varying(tint.mul(this.twilight)))
    const spot = uv().sub(.5).mul(2)
    m.opacityNode = spot.dot(spot).oneMinus().clamp().pow(2).mul(this.snow)
      .mul(varying(fade.mul(flutter.mul(.16).add(.62)).mul(seed.w.mul(.6).add(.4)).mul(tuft.mul(.46).oneMinus())))
    softenParticle(m, .055)
  }

  private eligible() {
    const look = this.ground.lookIndex?.()
    if (this.disposed) return false
    return spindrift.value > 0 && (look === LOOK_GLACIAL || look === LOOK_ALPINE)
  }

  /** Crystals hang over a Glacial track as they do over the snow beside it; only bare rock has none. */
  private airborne(alpine: boolean, eye: T.Vector3) {
    return loose(this.ground, alpine, eye.x, eye.z, !alpine)
  }

  /** Whether the frozen sea lies around the eye. It takes less of it to keep the drift than to begin it, so that a drive
   * along the shore does not change it over and over. */
  private overSea(eye: T.Vector3) {
    let sea = 0
    for (let k = 0; k < 8; k++) if (onSea(this.ground, eye.x + 14 * Math.cos(k * Math.PI / 4), eye.z + 14 * Math.sin(k * Math.PI / 4))) sea++
    return sea > (this.snakes ? 2 : 5)
  }

  update(dt: number) {
    const eye = this.game.camera.position
    const look = this.ground.lookIndex?.()
    const alpine = look === LOOK_ALPINE
    const enabled = this.eligible() && Number.isFinite(eye.x + eye.y + eye.z)
    const height = enabled ? this.ground.heightAt(eye.x, eye.z) : NaN
    const water = enabled ? this.ground.liquidHeightAt?.(eye.x, eye.z) ?? -Infinity : -Infinity
    const above = eye.y - height
    const onSnow = enabled && above > -1 && above < 40 && eye.y > water &&
      this.airborne(alpine, eye)
    this.snow.value = onSnow ? Math.min(1, this.snow.value + dt * 2) : Math.max(0, this.snow.value - dt * 2)
    this.ribbons.visible = this.motes.visible = enabled && this.snow.value > 0 && eye.y > water
    if (!this.motes.visible) return

    const budget = spindrift.value >= 2 ? full : light
    const heading = prevailingWindHeading(), wind = prevailingWindStrength()
    this.clock.value += dt
    // A veil is shorter than a strip and carries the same pattern, so the pattern has to run faster over it.
    this.flow.value += dt * (1 + wind * 4) * (this.snakes ? snake.hurry : 1)
    const speed = dt * wind * 2
    const shift = this.drift.value
    shift.set(mod(shift.x + speed * Math.cos(heading), 26), mod(shift.y - dt * .32, 13), mod(shift.z + speed * Math.sin(heading), 26))
    this.floor.value = Math.max(water, eye.y - 8)
    this.lighting.update(this.game.scene, this.sky)
    this.twilight.value = alpine ? 0 : nightAmount(this.sky.sunDirection?.y ?? 1)
    const wanted = seaDrift.value > 0 && !alpine && this.overSea(eye)
    this.turn = wanted === this.snakes ? Math.min(1, this.turn + dt * 2) : Math.max(0, this.turn - dt * 2)
    if (wanted !== this.snakes && this.turn === 0) {
      this.snakes = wanted
      this.gusts.reset()
    }
    const radius = this.snakes ? budget.side / 2 * spacing(budget.side, true) : (budget.side >> 1) * flatPitch
    // Low drift hides nothing between the camera and the car, so it may run close by. Nearer still, a strip shows its corners.
    const clearance = this.snakes ? snake.clear : snowClearance(this.game.camera, this.game.scene.userData.playerVehicleCache?.active?.object.position)
    this.range.value.set(clearance * clearance, 1 / (radius * radius))
    const high = T.MathUtils.smoothstep(this.sky.sunDirection?.y ?? 0, .3, .75)
    const low = (budget === light ? snake.phoneStrength : snake.strength) * T.MathUtils.lerp(1, snake.noon, high)
    this.strength.value = Math.min(1, wind * 5) * (budget === light ? .18 : .28) * this.snow.value * this.turn * (this.snakes ? low : 1)
    this.ribbons.visible = this.strength.value > 0 && above < radius
    if (this.ribbons.visible) this.gusts.update(this.ground, alpine, eye, budget.side, heading, this.clock.value, this.snakes)
    const g = this.motes.geometry as T.InstancedBufferGeometry
    g.instanceCount = budget.crystals
  }

  prepareWorldCapture() { this.update(0) }
  *precompileMeshes() {
    if (this.eligible()) {
      yield this.ribbons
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
