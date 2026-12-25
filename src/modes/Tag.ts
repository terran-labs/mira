/**
 * Tag display: a marker floating over whoever is "it", and the original's bounds reset for
 * the local vehicle (VehicleMe.js 70-77). The rules themselves run on the room server.
 */
import { reportRescue } from '../core/rescueLog'
import * as THREE from 'three/webgpu'
import type { Game, System } from '../core/Game'
import { retire } from '../core/retire'
import type { Vehicle } from '../vehicles/Vehicle'
import type { Terrain } from '../world/Terrain'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'

export class TagMarker implements System {
  /** The vehicle that is "it", or null. */
  target: Vehicle | null = null
  /**
   * The local vehicle. Its own marker is hidden: from the chase camera a point above your own
   * car lands on whoever is ahead of you, which reads as them being "it". The HUD says it instead.
   */
  local: Vehicle | null = null
  private readonly marker = new THREE.Group()
  private t = 0
  private disposed = false

  constructor(private readonly game: Game) {
    const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 1.6, 0.15) })
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.7), glow)
    gem.scale.set(1, 1.6, 1)
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.3, 0.08, 12, 32),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 2, 0.3), transparent: true, opacity: 0.8 }),
    )
    ring.rotation.x = Math.PI / 2
    // A thin beam down to the vehicle makes "it" findable across the map.
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, 30, 12, 1, true),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.5, 0.2), transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }),
    )
    beam.position.y = 15
    this.marker.add(gem, ring, beam)
    this.marker.visible = false
    registerAcrossWater(this.marker, 'origin')
    game.scene.add(this.marker)
  }

  update(dt: number): void {
    if (this.disposed) return
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.t += safeDt
    const v = this.target
    const show = Boolean(v) && v !== this.local && !v!.detached
    if (!show) {
      if (this.marker.visible) this.marker.visible = false
      return
    }
    const vp = v!.object.position
    if (!Number.isFinite(vp.x) || !Number.isFinite(vp.y) || !Number.isFinite(vp.z)) {
      if (this.marker.visible) this.marker.visible = false
      return
    }
    if (!this.marker.visible) this.marker.visible = true
    this.marker.position.set(vp.x, vp.y + 3.2 + Math.sin(this.t * 3) * 0.25, vp.z)
    this.marker.rotation.y = this.t * 2
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    unregisterAcrossWater(this.marker)
    this.game.scene.remove(this.marker)
    for (const child of this.marker.children) {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose()
        if (Array.isArray(child.material)) for (const m of child.material) m.dispose()
        else child.material.dispose()
      }
    }
    retire(this.marker)
  }
}

const _halvedVel = { x: 0, y: 0, z: 0 }

/** Puts the local vehicle back if it falls off the world, and tames runaway speed. */
export class BoundsGuard implements System {
  /** Spawn slot to return to. */
  slot = 0
  onReset: () => void = () => {}
  private readonly maxCoord: number

  constructor(private readonly player: Vehicle, private readonly terrain: Terrain) {
    // A wrapping world has no edge to leave by: only falling through it counts.
    this.maxCoord = terrain.wrapSize ? Infinity : (terrain.size * 0.5 + 200) * 4
  }

  postPhysics(): void {
    if (this.player.detached) return
    const b = this.player.body
    if (!b || (typeof b.isValid === 'function' && !b.isValid())) return
    const p = b.translation()
    const nonFinitePos = !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)
    const maxCoord = this.maxCoord
    const outside = !nonFinitePos && maxCoord !== Infinity && (p.x > maxCoord || p.x < -maxCoord || p.z > maxCoord || p.z < -maxCoord)
    if (nonFinitePos || p.y < -300 || outside) {
      const s = this.terrain.spawnPoint(this.slot)
      this.player.teleport(s.position, s.heading)
      // On every other screen too it is there at once, and pushes nobody on the way (#1201).
      this.player.teleportSeq++
      // A broken state, never a consequence of driving: logged as a bug (src/core/rescueLog.ts).
      reportRescue(nonFinitePos ? 'nonfinite' : outside ? 'outside' : 'fell')
      this.onReset()
      return
    }
    const v = b.linvel()
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) {
      _halvedVel.x = 0; _halvedVel.y = 0; _halvedVel.z = 0
      b.setLinvel(_halvedVel, true)
    } else if (v.x * v.x + v.y * v.y + v.z * v.z > 250000) {
      _halvedVel.x = v.x * 0.5; _halvedVel.y = v.y * 0.5; _halvedVel.z = v.z * 0.5
      b.setLinvel(_halvedVel, true)
    }
    if (typeof b.angvel === 'function') {
      const w = b.angvel()
      if (!Number.isFinite(w.x) || !Number.isFinite(w.y) || !Number.isFinite(w.z)) {
        _halvedVel.x = 0; _halvedVel.y = 0; _halvedVel.z = 0
        b.setAngvel(_halvedVel, true)
      }
    }
  }
}
