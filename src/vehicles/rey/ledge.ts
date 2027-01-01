import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import { GROUP_TERRAIN, GROUP_VEHICLE, GROUP_WALKER, groups, RAPIER, WALKER_WALL_GROUPS } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import type { RayCaster } from '../rayCast'
import { activeVehicles } from '../Vehicle'
import type { Rey } from './Rey'
import { Parkour, parkourFor } from './parkour'
import { REY_REST_HEIGHT } from './params'

const { smoothstep, clamp } = MathUtils
const fixed = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.ONLY_FIXED
const solids = groups(GROUP_VEHICLE | GROUP_WALKER, GROUP_TERRAIN | GROUP_VEHICLE)
const down = { x: 0, y: -1, z: 0 }
const up = { x: 0, y: 1, z: 0 }
const room = new RAPIER.Cuboid(.36, .99, .89)

// The jump buys one reach. Walking into a wall, falling off a deck or
// arriving in a saved pose must never supply a free climb.
export class LedgeCatch {
  readonly lip = new Vector3()
  readonly forward = new Vector3()
  readonly impulse = new Vector3()
  private readonly probe = new Vector3()
  private readonly yaw = new Quaternion()
  private armed = 0
  private owner?: Rey
  readonly parkour: Parkour
  private duration = .9
  private startHeight = 0
  active = false
  nearWall = false
  time = 0

  constructor(private readonly world: RAPIER.World, private readonly terrain: Terrain, private readonly ray: RayCaster) {
    this.parkour = new Parkour(world, ray)
  }

  reset() {
    this.parkour.reset()
    this.armed = this.time = 0
    this.active = this.nearWall = false
  }

  private dry(x: number, y: number, z: number) {
    const t = this.terrain
    if (t.liquidKindAt?.(x, z)) return false
    // A world can report the sea plane even under a dry mountain.
    const water = t.liquidHeightAt?.(x, z, y) ?? -Infinity
    return water === -Infinity || water < y && water <= t.heightAt(x, z)
  }

  jump(p: RAPIER.Vector) {
    this.armed = this.dry(p.x, p.y - .5, p.z) ? 1.6 : 0
    if (this.armed) this.parkour.takeoff()
  }

  private find(body: RAPIER.RigidBody, p: RAPIER.Vector, fx: number, fz: number) {
    const q = this.probe.set(p.x + fx * .62, p.y + .92, p.z + fz * .62)
    const top = this.ray.cast(this.world, q, down, .83, true, fixed, WALKER_WALL_GROUPS, body)
    if (!top || top.normal.y < .88) return false
    const y = q.y - top.timeOfImpact
    if (y - p.y > .78) return false
    // A short ray just below the top also finds thin decks. A ramp
    // without an exposed face is never a handhold.
    const wall = this.ray.cast(this.world, q.set(p.x, y - .085, p.z), this.forward.set(fx, 0, fz),
      .56, true, fixed, WALKER_WALL_GROUPS, body)
    if (!wall || wall.timeOfImpact < .31 || Math.abs(wall.normal.y) > .48 ||
      wall.normal.x * fx + wall.normal.z * fz > -.82) return false
    this.lip.set(p.x + fx * wall.timeOfImpact, y, p.z + fz * wall.timeOfImpact)
    this.forward.set(-wall.normal.x, 0, -wall.normal.z).normalize()
    this.yaw.setFromAxisAngle(down, Math.atan2(this.forward.x, -this.forward.z))
    return true
  }

  // Recheck both palms, both boots and the full swept space above
  // the lip. A closing door or disappearing deck must release the catch.
  private clear(body: RAPIER.RigidBody, p: RAPIER.Vector) {
    const { forward: f, lip, probe: q } = this
    if (!this.dry(p.x, p.y, p.z)) return false
    if (this.ray.cast(this.world, p, up, lip.y + 2 - p.y, true, fixed, WALKER_WALL_GROUPS, body)) return false
    for (let i = 0; i < 5; i++) {
      const reach = i < 2 ? .065 : .58
      const across = i < 2 ? (2 * i - 1) * .23 : (i - 3) * .16
      q.set(lip.x + f.x * reach - f.z * across, lip.y + .14, lip.z + f.z * reach + f.x * across)
      if (!this.dry(q.x, lip.y, q.z)) return false
      const top = this.ray.cast(this.world, q, down, .22, true, fixed, WALKER_WALL_GROUPS, body)
      if (!top || top.normal.y < .88 || Math.abs(top.timeOfImpact - .14) > .052) return false
      if (i < 2) {
        const palm = i === 0 ? this.parkour.leftPalm : this.parkour.rightPalm
        palm.copy(q).addScaledVector(down, top.timeOfImpact)
      }
    }
    q.copy(lip).addScaledVector(f, .095)
    q.y += 1.055
    return !this.world.intersectionWithShape(q, this.yaw, room, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, solids, undefined, body)
  }

  step(dt: number, body: RAPIER.RigidBody, p: RAPIER.Vector, v: RAPIER.Vector, fx: number, fz: number,
    gravity: number, mass: number, cancel: boolean, grounded: boolean, pressed = false) {
    this.nearWall = false
    if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + dt + fx + fz + gravity + mass) ||
      dt <= 0 || dt > .1 || mass <= 0 || gravity <= 0) {
      this.reset()
      return false
    }
    // The legacy hook carries a body, not a controller. Resolve it once, by
    // identity (handles are only unique within one Rapier world).
    if (this.owner?.body !== body) {
      for (const vehicle of activeVehicles) {
        if (vehicle.body !== body || vehicle.kind !== 'rey') continue
        this.owner = vehicle as Rey
        parkourFor.set(vehicle, this.parkour)
        break
      }
    }
    const rey = this.owner, move = this.parkour
    if (rey?.isLocal && !rey.object.userData.autopilot) {
      if (rey.isHoverboarding || rey.gliderDeployed || rey.rig.object.parent !== rey.object ||
        (cancel && !this.dry(p.x, p.y, p.z))) {
        this.reset()
        return false
      }
      if (move.step(rey, dt, p, v, fx, fz, gravity, mass, grounded, cancel, this.forward, this.impulse, pressed)) {
        if (move.jumped) {
          rey.jumps++
          this.jump(p)
        } else this.armed = 0
        return true
      }
      if (this.active && move.pressed && rey.input.y >= -.25) {
        const f = this.forward
        this.reset()
        this.impulse.copy(f).multiplyScalar(-5).sub(v)
        this.impulse.y = 7 - v.y
        this.impulse.clampLength(0, 14).multiplyScalar(mass)
        rey.jumps++
        return true
      }
    }
    if (cancel || pressed || (rey && rey.input.y < -.25)) {
      // A press in the air stays buffered until the next landing.
      if (this.active) this.reset()
      this.armed = 0
      return false
    }
    if (!this.active && !this.armed) return false
    if (!this.active) {
      this.armed = Math.max(0, this.armed - dt)
      if (grounded && v.y <= 0) this.armed = 0
      if (!this.armed || grounded || v.y < -6) return false
      if (!this.find(body, p, fx, fz)) {
        // Fold the forward arm on approach. This ray has no authority to
        // start a climb, even when a wall is directly in front of the face.
        this.nearWall = !!this.ray.cast(this.world, this.probe.set(p.x, p.y + .28, p.z),
          this.forward.set(fx, 0, fz), .64, true, fixed, WALKER_WALL_GROUPS, body)
        return false
      }
    }
    if (!this.clear(body, p)) {
      if (this.active) this.reset()
      return false
    }
    if (!this.active) {
      this.startHeight = p.y - this.lip.y
      this.duration = this.startHeight > -.42 ? .42 : .90
      if (rey) rey.airJumpReady = true
      move.reset()
      move.state = 'ledge'
      this.active = true
    }
    this.armed = 0
    // Keep the rig's authored 1.63 second palm and foot timeline. Lateral
    // input holds the hang only while both new handholds still have support.
    const across = rey ? clamp(rey.input.x + rey.input.w, -1, 1) : 0
    const hang = this.time >= .14 && this.time < .31
    if (hang && Math.abs(across) > .2) {
      const dx = -this.forward.z * across * dt, dz = this.forward.x * across * dt
      this.lip.x += dx
      this.lip.z += dz
      if (!this.clear(body, p)) {
        this.lip.x -= dx
        this.lip.z -= dz
        this.clear(body, p)
      }
    } else if (!hang || !rey || rey.input.z >= -.25) this.time += dt * 1.63 / this.duration
    move.elapsed = this.time
    const { time: t, forward: f, lip } = this
    // Load the arms before the pull. Lift the capsule outside the face
    // first. Only after the heels clear do the hands pull the hips across.
    const rise = smoothstep(t, .31, 1.04)
    const over = smoothstep(t, .98, 1.56)
    const offset = -.387 + .967 * over
    const height = this.startHeight - .06 * smoothstep(t, .08, .29) + (REY_REST_HEIGHT + .13 - this.startHeight) * rise - .07 * over
    const dx = lip.x + f.x * offset - p.x, dz = lip.z + f.z * offset - p.z
    const dy = lip.y + height - p.y
    if (t >= 1.63 || Math.hypot(dx, dz) > .44 || Math.abs(dy) > .61) {
      this.reset()
      return false
    }
    // Drive velocity with a bounded impulse. Collisions, external forces
    // and the regular interpolated camera target all stay in the loop.
    const gain = Math.min(44, 1 / dt)
    this.impulse.set(clamp(dx * gain, -10, 10) - v.x, clamp(dy * gain, -10, 10) + gravity * dt - v.y,
      clamp(dz * gain, -10, 10) - v.z).clampLength(0, 750 * dt).multiplyScalar(mass)
    return true
  }
}
