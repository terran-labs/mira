import { BufferAttribute, BufferGeometry, Mesh, StreamDrawUsage, Vector3, type Quaternion } from 'three/webgpu'
import { vehicleGroundShade, params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import type { Game, System } from '../core/Game'
import { flashSwitches } from '../core/flashSwitches'
import { presetCell } from '../core/quality'
import { activeVehicles, type WaterWheel, type WheelEffect } from '../vehicles/Vehicle'
import type { TerrainData } from './terrain/generate'
import type { GroundPatch } from './terrain/groundPatch'
import { clearsWater } from './terrain/rockWater'
import { waterWaveHeight } from './water/params'
import { LAVA } from './water/liquidWaves'
import { seaLevel } from './seaLevel'
import { footShade } from './footShade'
import type { Terrain } from './Terrain'
import { skyAccessHere } from './terrain/caves/skyAccessNodes'
import { PAD_DECK_RADIUS, PAD_RIM_HEIGHT } from './terrain/roadConstants'
import { registerAcrossWater, unregisterAcrossWater } from './water/acrossSurface'

/** A traffic renderer can supply the same footprint as a live Vehicle. */
export interface ShadeSource {
  object: { position: Vector3; quaternion: Quaternion; visible: boolean }
  standingPlan(): { beam: number; nose: number; tail: number; top: number }
  restHeight(): number
  getWheelEffects?(): readonly WheelEffect[]
  getWaterWheels?(): readonly WaterWheel[]
  zorb?: { radius: number; offset: Vector3 }
  isLocal?: boolean
}

const SPOKES = 12
const RADII = [.30, .56, .79, 1]
const DARK = [.94, .66, .24, 0]
const VERTICES = 1 + SPOKES * RADII.length
const INDICES = SPOKES * 3 * (2 * RADII.length - 1)
const LIMIT = 32
const FAN = 8
const SPOTS = LIMIT * 6
const BODY_END = LIMIT * VERTICES
const FAN_END = BODY_END + SPOTS * (FAN + 1)
const fanCos = Array.from({ length: FAN }, (_, i) => Math.cos(i * Math.PI * 2 / FAN))
const fanSin = fanCos.map((_, i) => Math.sin(i * Math.PI * 2 / FAN))
const cos = Array.from({ length: SPOKES }, (_, i) => Math.cos(i * Math.PI * 2 / SPOKES))
const sin = cos.map((_, i) => Math.sin(i * Math.PI * 2 / SPOKES))

function smooth(x: number) {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

function patches() {
  const g = new BufferGeometry()
  // Fill bodies backwards and contact fans forwards from the same boundary.
  // Any mix is one contiguous upload and draw, with an immutable index buffer.
  const p = new BufferAttribute(new Float32Array(FAN_END * 3), 3).setUsage(StreamDrawUsage)
  const c = new BufferAttribute(new Float32Array(FAN_END * 4), 4).setUsage(StreamDrawUsage)
  const index = new Uint16Array(INDICES * LIMIT + SPOTS * FAN * 3)
  let n = 0
  for (let i = 0; i < p.count; i++) c.setXYZW(i, .018, .012, .008, 0)
  for (let j = 0; j < LIMIT; j++) {
    const center = j * VERTICES
    for (let r = 0; r < RADII.length; r++) {
      const start = center + 1 + r * SPOKES
      for (let s = 0; s < SPOKES; s++) {
        const a = start + s, b = start + (s + 1) % SPOKES
        index[n++] = r ? a - SPOKES : center
        index[n++] = b
        index[n++] = a
        if (r) {
          index[n++] = a - SPOKES
          index[n++] = b - SPOKES
          index[n++] = b
        }
      }
    }
  }
  for (let center = BODY_END; center < FAN_END; center += FAN + 1) {
    for (let i = 0; i < FAN; i++) {
      index[n++] = center
      index[n++] = center + 1 + (i + 1) % FAN
      index[n++] = center + 1 + i
    }
  }
  g.setIndex(new BufferAttribute(index, 1))
  g.setAttribute('position', p)
  g.setAttribute('color', c)
  return { g, p, c }
}

// Contact points belong to the physics step. Project their plane to the drawn centre so
// the patch stays on ramps and bridges, even when the land is several metres below.
class Receiver {
  x = NaN
  z = NaN
  y = 0
  slopeX = 0
  slopeZ = 0
  rim = new Float32Array(SPOKES)
  frame = -1
  contact = false
  hasRim = false
  wet = false

  // Keep only dry ground samples. The tyres, suspension and deck plane are live.
  private readonly probes = new Float64Array(SPOKES / 2 * 3)
  dryUntil = 0
  private version?: number
  private sea = NaN

  // Cache a clearance test, never a moving water height. A turn or a low
  // sun can take the rim out of this circle before the centre leaves it.
  private clearX = NaN
  private clearZ = NaN
  private clearVersion?: number
  private clearRadius = 0
  private clear = false

  awayFromPools(data: TerrainData, version: number, x: number, z: number, reach: number) {
    if (this.clearVersion === version && reach <= this.clearRadius &&
      (x - this.clearX) ** 2 + (z - this.clearZ) ** 2 <= (this.clearRadius - reach) ** 2) return this.clear
    this.clearX = x; this.clearZ = z
    this.clearVersion = version
    const radius = this.clearRadius = reach + 8
    this.clear = false
    if (Math.max(Math.abs(x), Math.abs(z)) + radius >= data.size / 2 || !clearsWater(data, x, z, radius)) return false
    // The rock test covers rivers, pools and lakes. Also exclude the
    // spring outlets and the wider mineral fans under cave roofs.
    for (const c of data.caves ?? []) {
      if (!(c.poolRadius > 0)) continue
      if ((x - c.poolX) ** 2 + (z - c.poolZ) ** 2 <= (radius + c.poolRadius + 1.25) ** 2) return false
      if (c.outletHalfWidth) {
        const limit = radius + Math.max(c.poolCenterBack, c.depthFront + 1) + c.outletHalfWidth + 1.5
        if ((x - c.x) ** 2 + (z - c.z) ** 2 <= limit * limit) return false
      }
    }
    for (const c of data.caverns ?? []) {
      for (let i = -2; i < (c.pools?.length ?? 0); i++) {
        const p = i === -2 ? c.magmaPool : i === -1 ? c.mineralPool : c.pools![i]
        if (p && (x - p.x) ** 2 + (z - p.z) ** 2 <= (radius + 2 * p.radius) ** 2) return false
      }
    }
    this.clear = true
    return true
  }

  edge(s: number) { return this.probes[s / 2 * 3 + 2] }

  reuse(frame: number, land: Terrain, x: number, z: number, rx: Float32Array, rz: Float32Array) {
    if (frame >= this.dryUntil || this.version !== land.version || this.sea !== seaLevel()) return false
    // Bound movement from the original samples, including steering and sun travel.
    for (let s = 0, i = 0; s < SPOKES; s += 2, i += 3) {
      if (Math.abs(x + rx[s] - this.probes[i]) > .001 || Math.abs(z + rz[s] - this.probes[i + 1]) > .001) return false
    }
    return true
  }

  remember(s: number, x: number, z: number, y: number) {
    const i = s / 2 * 3
    this.probes[i] = x; this.probes[i + 1] = z; this.probes[i + 2] = y
  }

  cache(land: Terrain, expires: number) {
    this.version = land.version
    this.sea = seaLevel()
    this.dryUntil = expires
  }

  fit(wheels: readonly WheelEffect[] | undefined, x: number, z: number, size: number) {
    let count = 0, px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0
    if (wheels) for (let i = 0; i < wheels.length; i++) {
      const { grounded, point, normal } = wheels[i]
      if (!grounded || normal.y < .45 || !Number.isFinite(point.x + point.y + point.z + normal.x + normal.y + normal.z)) continue
      px += size ? wrapDelta(x, point.x, size) : point.x - x
      pz += size ? wrapDelta(z, point.z, size) : point.z - z
      py += point.y
      nx += normal.x; ny += normal.y; nz += normal.z
      count++
    }
    if (count < 2) return false
    this.slopeX = -nx / ny
    this.slopeZ = -nz / ny
    this.y = (py - this.slopeX * px - this.slopeZ * pz) / count
    return true
  }
}

/** One curved, depth-tested sheet for every visible footprint on the phone. */
export class VehicleShade implements System {
  private readonly batch = patches()
  readonly mesh = new Mesh(this.batch.g, footShade(true))
  private receivers = new WeakMap<ShadeSource, Receiver>()
  private pad?: Vector3
  private unlisten?: () => void
  private used = 0
  private spots = 0
  private readonly anchor = new Vector3()
  private frame = 0
  private strength = 0
  private focal = 0
  private now = 0
  private readonly rx = new Float32Array(SPOKES)
  private readonly rz = new Float32Array(SPOKES)

  constructor(private game: Game, private land: Terrain & { readonly data?: TerrainData }, private sun: Vector3) {
    const m = this.mesh
    m.name = 'Vehicle ground shade'
    m.visible = false
    m.frustumCulled = false
    registerAcrossWater(m, 'above')
    game.scene.add(m)
    const reset = () => {
      this.receivers = new WeakMap()
      this.step = 0
      this.pad = land.data?.riftStart ? undefined : land.materializationPoint?.().position.clone()
      if (this.pad) this.pad.y = land.heightAt(this.pad.x, this.pad.z)
    }
    reset()
    this.unlisten = land.onRegenerate?.(reset)
  }

  *precompileMeshes() {
    this.batch.g.setDrawRange(0, INDICES)
    yield this.mesh
  }

  precompileQualityMeshes() { return this.precompileMeshes() }

  // Inside the fixed part of the finest clipmap ring each cell is two
  // triangles on a stationary lattice. Cache their vertices, never a moving
  // wheel or rim height. A collision just replaces a slot.
  private readonly patch: GroundPatch = { spacing: 0, relief: 0, morph: 0 }
  private readonly grid = new Float64Array(16 * 16 * 3)
  private gridVersion = -1
  private step = 0

  private fixedGrid(x: number, z: number, reach: number, cell: number, version: number) {
    if (!this.land.updateGroundPatch) return false
    const patch = this.patch
    this.land.updateGroundPatch(x, z, reach, patch)
    if (!(patch.spacing > 0 && patch.spacing === patch.finest && patch.spacing < cell) || patch.relief) return false
    if (this.step !== patch.spacing || this.gridVersion !== version) {
      this.grid.fill(NaN)
      this.step = patch.spacing
      this.gridVersion = version
    }
    return true
  }

  private vertex(i: number, j: number) {
    const a = this.grid, k = ((i & 15) + (j & 15) * 16) * 3
    if (a[k] !== i || a[k + 1] !== j) {
      a[k] = i; a[k + 1] = j
      a[k + 2] = this.height(i * this.step, j * this.step)
    }
    return a[k + 2]
  }

  private triangle(x: number, z: number) {
    const gx = x / this.step, gz = z / this.step
    const i = Math.floor(gx), j = Math.floor(gz)
    const u = gx - i, v = gz - j
    const b = this.vertex(i + 1, j), c = this.vertex(i, j + 1)
    if (u + v <= 1) {
      const a = this.vertex(i, j)
      return a + (b - a) * u + (c - a) * v
    }
    const d = this.vertex(i + 1, j + 1)
    return d + (c - d) * (1 - u) + (b - d) * (1 - v)
  }

  private height(x: number, z: number) {
    const land = this.land
    const y = land.renderHeightAt ? land.renderHeightAt(x, z) : land.heightAt(x, z)
    return land.floeTopAt ? Math.max(y, land.floeTopAt(x, z)) : y
  }

  // Linear interpolation inside the spoke triangle containing a tyre centre.
  // The fan supplies only the remaining opacity after the body blends.
  private bodyAt(u: number, v: number) {
    for (let i = 0, j = SPOKES - 1; i < SPOKES; j = i++) {
      const a = u * this.rz[i] - v * this.rx[i]
      const b = this.rx[j] * v - this.rz[j] * u
      if (a < 0 || b < 0) continue
      const t = (a + b) / (this.rx[j] * this.rz[i] - this.rx[i] * this.rz[j])
      let last = 0, strength = 1
      for (let r = 0; r < RADII.length; r++) {
        if (t <= RADII[r]) return strength + (DARK[r] - strength) * (t - last) / (RADII[r] - last)
        last = RADII[r]; strength = DARK[r]
      }
      break
    }
    return 0
  }

  private spot(x: number, y: number, z: number, fx: number, fz: number, sx: number, sz: number,
    width: number, length: number, alpha: number) {
    if (!(alpha > .002) || this.spots >= SPOTS) return
    const { p, c } = this.batch, start = BODY_END + (FAN + 1) * this.spots++
    p.setXYZ(start, x, y, z)
    c.setW(start, alpha)
    const xyz = p.array
    let j = (start + 1) * 3
    for (let i = 0; i < FAN; i++) {
      const along = .5 * length * fanCos[i], across = .5 * width * fanSin[i]
      const u = along * fx - across * fz, v = along * fz + across * fx
      xyz[j++] = x + u
      xyz[j++] = y + sx * u + sz * v
      xyz[j++] = z + v
    }
  }

  private lay(source: ShadeSource) {
    const o = source.object
    if (!o.visible || this.used >= LIMIT) return
    const ball = source.zorb?.radius ? source.zorb : undefined
    const pos = ball ? this.anchor.copy(ball.offset).applyQuaternion(o.quaternion).add(o.position) : o.position
    const eye = this.game.camera.position, size = this.land.wrapSize ?? 0
    const dx = size ? wrapDelta(eye.x, pos.x, size) : pos.x - eye.x
    const dz = size ? wrapDelta(eye.z, pos.z, size) : pos.z - eye.z
    const d2 = dx * dx + dz * dz + (pos.y - eye.y) ** 2
    if (!(d2 < 3600)) return
    const plan = source.standingPlan(), d = Math.sqrt(d2)
    const length = ball?.radius ?? (plan.nose + plan.tail) * .5, width = ball?.radius ?? plan.beam
    const pixels = this.focal * 2 * Math.max(width, length) / Math.max(d, .1)
    if (!(width > 0 && length > 0 && pixels > 20)) return
    const q = o.quaternion
    let fx = -2 * (q.x * q.z + q.w * q.y), fz = 2 * (q.x * q.x + q.y * q.y) - 1
    if (ball) { fx = 0; fz = -1 }
    const inv = 1 / Math.sqrt(fx * fx + fz * fz)
    if (!Number.isFinite(inv)) return
    fx *= inv; fz *= inv
    const shift = ball ? 0 : (plan.nose - plan.tail) * .5
    const x = eye.x + dx + fx * shift, z = eye.z + dz + fz * shift
    let floor = this.receivers.get(source)
    if (!floor) this.receivers.set(source, floor = new Receiver())
    const effects = ball ? undefined : source.getWheelEffects?.()
    const contact = floor.fit(effects, x, z, size)
    // Reuse the last sample for two frames in remote flight. Refresh at
    // takeoff so a bridge deck isn't carried out into the air.
    const refresh = contact || floor.contact || source.isLocal || this.frame - floor.frame >= 3 ||
      floor.frame < 0 || (floor.x - x) ** 2 + (floor.z - z) ** 2 > 1
    floor.contact = contact
    if (refresh) {
      floor.frame = this.frame; floor.x = x; floor.z = z
      floor.hasRim = false
      if (!contact) {
        floor.dryUntil = 0
        const surface = this.height(x, z)
        floor.y = surface > pos.y ? this.land.supportBelow?.(x, pos.y, z) ?? surface : surface
        floor.slopeX = floor.slopeZ = 0
      }
    }
    const y = floor.y, lift = contact ? 0 : pos.y - (ball?.radius ?? source.restHeight()) - y
    if (!(lift > -1 && lift < 3)) return
    const sky = skyAccessHere(x, y + .12, z, this.now)
    const fade = 1 - smooth(Math.max(0, lift) / 3)
    // A tall, narrow stance like Rey's blocks less sky than a chassis.
    // Soften the contact fans with the body and spread its outer edge.
    const upright = ball ? 0 : smooth(plan.top / Math.max(width, length) - 1.5)
    const dark = this.strength * (1 - upright / 3) * fade * smooth((sky - .25) / .7) * smooth((60 - d) / 12) * smooth((pixels - 20) / 12)
    if (!(dark > .002)) return
    const spread = 1 + .14 * upright + .55 * (1 - fade)
    const long = length * 1.40 * spread, wide = width * 1.48 * spread
    const sun = this.sun, height = Math.min(length, plan.top + source.restHeight())
    const cast = Math.min(1.55 * length, height * .52 / Math.max(.16, sun.y))
    // Stretch only the down-sun half, keeping the darkest point under the chassis.
    const along = -(fx * sun.x + fz * sun.z) * cast
    const across = (fz * sun.x - fx * sun.z) * cast
    for (let s = 0; s < SPOKES; s++) {
      const extra = Math.max(0, along * cos[s] + across * sin[s])
      this.rx[s] = fx * long * cos[s] - fz * wide * sin[s] - sun.x * extra
      this.rz[s] = fz * long * cos[s] + fx * wide * sin[s] - sun.z * extra
    }
    let crown = 0
    if (!floor.hasRim) {
      floor.hasRim = true
      const { data, version } = this.land
      const ice = this.land.iceSurfaceLevel ?? -Infinity
      // Even the lowest point on the wheel plane, including a possible
      // 42 cm drop at the rim, must clear the highest possible sea crest.
      const reach = Math.max(long, wide) + cast
      const aboveWater = contact && data?.lava && version !== undefined && !Number.isFinite(ice) &&
        y - .42 - reach * (Math.abs(floor.slopeX) + Math.abs(floor.slopeZ)) >
          seaLevel() + .5 * Math.max(waterWaveHeight.value, LAVA.height) &&
        floor.awayFromPools(data, version, x, z, reach)
      const fixed = aboveWater && this.fixedGrid(x, z, reach, data.cell, version)
      const center = aboveWater ? -Infinity : this.land.liquidCrestAt?.(x, z) ?? -Infinity
      floor.wet = y <= center
      if (floor.wet) { floor.dryUntil = 0; return }
      // The drawn terrain under the fixed ice is the seabed. At ice level
      // use the wheel plane, still checking the rim for open water.
      const onIce = contact && Math.abs(y - ice) < .01
      let dry = !fixed && contact && center === -Infinity && this.land.version !== undefined && !Number.isFinite(ice)
      const reuse = dry && floor.reuse(this.frame, this.land, x, z, this.rx, this.rz)
      if (!reuse) floor.dryUntil = 0
      for (let s = 0; s < SPOKES; s += 2) {
        const u = this.rx[s], v = this.rz[s]
        const plane = y + u * floor.slopeX + v * floor.slopeZ
        const edge = onIce ? plane : reuse ? floor.edge(s) :
          fixed ? this.triangle(x + u, z + v) : this.height(x + u, z + v)
        // Reject a drop off a deck or a steep bank. A long dusk cast can
        // follow a gradual rise, but must not climb a wall in front.
        const reach = Math.max(Math.abs(u), Math.abs(v))
        let bend = edge - plane
        if (contact ? bend < -.42 || bend > .42 + .10 * reach : Math.abs(bend) > reach) bend = 0
        floor.rim[s] = contact ? Math.max(0, bend) : bend
        crown = Math.max(crown, Math.abs(bend))
        if (!reuse && !fixed) {
          const crest = aboveWater ? -Infinity : this.land.liquidCrestAt?.(x + u, z + v) ?? -Infinity
          if (plane + bend <= crest) floor.wet = true
          if (crest !== -Infinity) dry = false
          if (dry) floor.remember(s, x + u, z + v, edge)
        }
      }
      if (!reuse && dry) floor.cache(this.land, this.frame + 8)
      // The sun stretches only half the footprint. Interpolate deviations
      // from the contact plane, then project each actual spoke onto it.
      for (let s = 1; s < SPOKES; s += 2)
        floor.rim[s] = (floor.rim[s - 1] + floor.rim[(s + 1) % SPOKES]) * .5
      for (let s = 0; s < SPOKES; s++)
        floor.rim[s] += floor.slopeX * this.rx[s] + floor.slopeZ * this.rz[s]
    }
    if (floor.wet) return
    const { p, c } = this.batch, start = (LIMIT - ++this.used) * VERTICES
    let base = y + .028
    // The flat collider runs under the pad bevel. Sampling the bevel only at
    // the rim of the patch leaves a bright cut where a wheel straddles it.
    const pad = this.pad
    if (pad && Math.abs(y - pad.y) < .10) {
      const u = size ? wrapDelta(pad.x, x, size) : x - pad.x
      const v = size ? wrapDelta(pad.z, z, size) : z - pad.z
      const reach = PAD_DECK_RADIUS + Math.max(long, wide) + cast
      if (u * u + v * v <= reach * reach) base = Math.max(base, pad.y + PAD_RIM_HEIGHT + .012)
    }
    // A convex patch rises above the wheel plane between contacts. Use
    // the six rim offsets to lift just the body, leaving the tyres planted.
    const sheet = contact ? base + Math.min(.13, crown) : base
    p.setXYZ(start, x, sheet, z)
    const body = ball ? dark * .65 : dark
    c.setW(start, body)
    const xyz = p.array, rgba = c.array
    let j = 3 * (start + 1), k = 4 * (start + 1) + 3
    for (let r = 0; r < RADII.length; r++) {
      const t = RADII[r], alpha = body * DARK[r]
      for (let s = 0; s < SPOKES; s++) {
        xyz[j++] = x + t * this.rx[s]
        xyz[j++] = sheet + t * floor.rim[s]
        xyz[j++] = z + t * this.rz[s]
        rgba[k] = alpha
        k += 4
      }
    }
    const near = smooth((40 - d) / 6)
    if (!near) return
    if (ball) {
      const diameter = ball.radius * .68
      this.spot(x, base, z, fx, fz, 0, 0, diameter, diameter,
        near * (1 - smooth(lift / .15)) * (dark - body) / (1 - body))
      return
    }
    const wheels = source.getWaterWheels?.()
    if (!wheels) return
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i], hit = effects?.[i]
      const hub = this.anchor.set(w.x, w.y, w.z).applyQuaternion(q)
      const u = hub.x - fx * shift, v = hub.z - fz * shift
      const wx = x + u, wz = z + v
      let ground: number, sx = floor.slopeX, sz = floor.slopeZ
      if (hit?.grounded && hit.normal.y > .45) {
        sx = -hit.normal.x / hit.normal.y
        sz = -hit.normal.z / hit.normal.y
        ground = hit.point.y
        if (sx) ground += sx * (size ? wrapDelta(hit.point.x, wx, size) : wx - hit.point.x)
        if (sz) ground += sz * (size ? wrapDelta(hit.point.z, wz, size) : wz - hit.point.z)
      } else {
        ground = this.height(wx, wz)
      }
      const gap = pos.y + hub.y - w.radius - ground
      if (!(gap < .15 && gap > -.35 && w.width > 0)) continue
      const under = body * this.bodyAt(u, v)
      const alpha = near * (1 - smooth(gap / .15)) * (dark - under) / Math.max(.001, 1 - under)
      this.spot(wx, ground + (base - y), wz, fx, fz, sx, sz, w.width, w.length ?? 1.6 * w.width, alpha)
    }
  }

  renderUpdate() {
    const { game, mesh } = this
    mesh.visible = false
    this.strength = vehicleGroundShade.value * smooth(this.sun.y / .18)
    if (!(this.strength > 0) || flashSwitches.vehicleShade0 ||
      params.get('gfx.shadowQuality')?.value || params.get('post.contact')?.value ||
      !presetCell('vehicle.groundShade', game.quality.governor.level, 'mobile')) return
    this.focal = game.renderer.domElement.height * game.camera.projectionMatrix.elements[5] * .5
    this.frame++
    this.now = performance.now()
    this.used = this.spots = 0
    for (const v of activeVehicles) {
      if (v.object.parent === game.scene && !v.object.userData.materializing) this.lay(v)
    }
    const traffic = this.land.vehicleShadeSources?.()
    if (traffic) for (let i = 0; i < traffic.length; i++) this.lay(traffic[i])
    if (!this.used) return
    const start = (LIMIT - this.used) * VERTICES
    const count = this.used * VERTICES + this.spots * (FAN + 1)
    const { p, c } = this.batch
    p.clearUpdateRanges()
    c.clearUpdateRanges()
    p.addUpdateRange(start * 3, count * 3)
    c.addUpdateRange(start * 4, count * 4)
    p.needsUpdate = c.needsUpdate = true
    this.batch.g.setDrawRange((LIMIT - this.used) * INDICES, this.used * INDICES + this.spots * 3 * FAN)
    mesh.visible = true
  }

  dispose() {
    this.unlisten?.()
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.batch.g.dispose()
    this.mesh.material.dispose()
  }
}
