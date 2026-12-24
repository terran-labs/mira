import { Mesh, type Object3D, Vector3 } from 'three/webgpu'
import type { CoveredWarm, Game } from '../core/Game'
import { coverPose } from '../core/coveredFleet'
import { recordEntryWarmIssue } from '../core/diagnostics'
import { vehicleShading } from '../core/quality'
import { RAPIER } from '../core/physics'
import type { Terrain } from '../world/Terrain'
import { canonicalVehicleKind, createVehicle, isVehicleSelectable, VEHICLE_KINDS, type VehicleKind } from '../vehicles'
import { Jet } from '../vehicles/Jet'
import { Hovercraft } from '../vehicles/Hovercraft'
import { MiraBuggy } from '../vehicles/MiraBuggy'
import { Cyber } from '../vehicles/cyber/Cyber'
import { Omega } from '../vehicles/omega/Omega'
import { Vehicle, vehicleDetail } from '../vehicles/Vehicle'
import { DETAIL_HYSTERESIS, detailDistances } from '../vehicles/skins/mergeStatic'
import { drawCoveredShowroom } from '../vehicles/skins/showroom'

type Look = { name: string; distance: number; gearDown?: boolean }
const near: Look = { name: 'near', distance: 8 }
// Distances read at warm time from the current level's (mergeStatic.ts `detailDistances`): a
// climb moves them, and a look warmed at the old distance would leave the new one to build in play.
const medium: Look = { name: 'medium', get distance() { const d = detailDistances(); return (d.near + d.far) / 2 } }
const far: Look = { name: 'silhouette', get distance() { return detailDistances().far * (1 + DETAIL_HYSTERESIS) + 10 } }
// Full shape in plain paint: between the paint and full-detail distances (paint steps down
// first). Drawn, not only compiled (Vehicle.prepareLooks), so the passes a level adds (ambient
// occlusion at Cinematic, indirect light at Ultra) have it before a bot drives into that band.
const plain: Look = { name: 'near plain paint', get distance() { const d = detailDistances(); return (d.paint + d.near) / 2 } }
const looks = [near, plain, medium, far]
// Not spread from `medium`: a spread copies its distance once, at load, before any level is set.
const jetLooks: Look[] = [
  near,
  { ...near, name: 'near gear down', gearDown: true },
  plain,
  { name: 'near plain paint gear down', gearDown: true, get distance() { return plain.distance } },
  { name: 'medium gear down', gearDown: true, get distance() { return medium.distance } },
  { name: 'medium gear up', get distance() { return medium.distance } },
  far,
]

// A newly visible bot can be any playable kind. Submit the real close-up of every
// kind before spending the entry budget on another gear pose or a distant model.
const entryFleet = VEHICLE_KINDS.map(({ kind }) => ({ kind, poses: [near] }))
if (VEHICLE_KINDS.some(({ kind }) => kind === 'jet')) entryFleet.push({ kind: 'jet', poses: [jetLooks[1]] })
const fullFleet = [...entryFleet, ...VEHICLE_KINDS.map(({ kind }) => ({
  kind, poses: kind === 'jet' ? jetLooks.slice(2) : looks.slice(1),
}))]

/** The room can request at most sixteen bots. Retain only the observed concurrency. */
const MAX_PARKED_PER_KIND = 16

type Parked = { vehicle: Vehicle; afterFrame: number }

function hasArrivalGhost(object: Object3D): boolean {
  if (object.userData.arrivalGhost === true) return true
  const children = object.children
  for (let i = 0; i < children.length; i++) if (hasArrivalGhost(children[i])) return true
  return false
}

/** Park unused models between actor lifetimes without giving two actors the same vehicle. */
export class BotRenderWarm {
  private readonly parked = new Map<VehicleKind, Parked[]>()
  /**
   * One parked model per kind kept for drawing every look at a quality climb, never lent to a bot:
   * once every kind is on the road the lending pool can be empty, and a climb would draw no look a
   * bot is not showing at that moment. Keep each submitted render graph alive until manager disposal.
   */
  private readonly reserve = new Map<VehicleKind, Vehicle>()
  private readonly checkedOut = new WeakMap<Vehicle, number>()
  private readonly forward = new Vector3()
  private readonly detailPosition = new Vector3()
  private readonly drawPosition = new Vector3()
  private generation = 0
  /** Set while the climb fleet draws: each pose is drawn shrunk and behind the camera. */
  private unseen = false
  private running = false
  /** The warm in flight, for a climb's warm to follow rather than share. */
  private inFlight: Promise<void> | null = null
  private disposed = false

  constructor(private readonly game: Game, private readonly terrain: Terrain) {}

  worldChanged(): void {
    // ProceduralTerrain regenerates in place. Reserves still read that same live terrain.
    this.generation++
    this.disposeParked()
  }

  private takeParked(kind: VehicleKind): Vehicle | undefined {
    const entries = this.parked.get(kind)
    if (!entries) return
    for (let i = entries.length - 1; i >= 0; i--) {
      const { vehicle, afterFrame } = entries[i]
      if (this.game.frames <= afterFrame) continue
      // Ghosts use the old actor's live meshes and instance matrices until the last fade.
      if (hasArrivalGhost(vehicle.object)) continue
      entries.splice(i, 1)
      return vehicle
    }
  }

  private park(vehicle: Vehicle, afterFrame: number): void {
    const entries = this.parked.get(vehicle.kind) ?? []
    if (entries.length >= MAX_PARKED_PER_KIND) {
      vehicle.dispose()
      return
    }
    entries.push({ vehicle, afterFrame })
    this.parked.set(vehicle.kind, entries)
  }

  acquire(kind: VehicleKind, position: Vector3, heading: number): Vehicle {
    const key = kind === 'buggy-syn3h' ? kind : canonicalVehicleKind(kind)
    const current = !this.disposed && typeof this.game.precompile === 'function'
    const parked = current ? this.takeParked(key) : undefined
    const vehicle = parked ?? createVehicle(this.game, this.terrain, kind, position, heading)
    if (parked) {
      vehicle.teleport(position, heading)
      vehicle.object.position.copy(vehicle.body.translation())
      vehicle.object.quaternion.copy(vehicle.body.rotation())
      // Whatever hid it in its last life (a cull, a concealment) does not carry over.
      vehicle.clearHidden()
      vehicle.setParked(false)
    }
    if (current) this.checkedOut.set(vehicle, this.generation)
    return vehicle
  }

  /** The caller retires actor systems and cancels holds before the next game update. */
  release(vehicle: Vehicle): boolean {
    const generation = this.checkedOut.get(vehicle)
    if (generation === undefined) return false
    this.checkedOut.delete(vehicle)
    if (this.disposed || generation !== this.generation || vehicle.detached || !vehicle.body.isValid()
      || vehicle.kind === 'tank') return false

    try {
      vehicle.setParked(true)
      this.reset(vehicle)
    } catch (error) {
      console.warn('Bot vehicle could not be reset for reuse', error)
      return false
    }
    // Give systems keyed by the former actor a frame to retire. The next checkout also
    // waits for any arrival/departure ghosts to leave the object tree.
    this.park(vehicle, this.game.frames + 1)
    return true
  }

  private reset(vehicle: Vehicle): void {
    vehicle.resetForWorld()
    // A model parked while culled would draw nothing in the next covered warm-up.
    vehicle.clearHidden()
    vehicle.body.setBodyType(RAPIER.RigidBodyType.Dynamic, false)
    vehicle.body.resetForces(false)
    vehicle.body.resetTorques(false)
    // Subclasses clear controller history in teleport. Leave the idle body at its last pose.
    vehicle.teleport(this.detailPosition.copy(vehicle.body.translation()))
    vehicle.wind.set(0, 0, 0)
    vehicle.zorbView = null
    vehicle.wheelsGrounded = 0
    vehicle.wingsOpen = false
    vehicle.landedThisStep = false
    vehicle.landingImpact = 0
    vehicle.groundGuardHits = 0
    vehicle.id = vehicle.name = ''
  }

  /**
   * A quality climb's warm: after any warm in flight (it draws at its own level, the entry's or an
   * earlier climb's), a fresh pass at this one.
   */
  warmAfter(warm: CoveredWarm): Promise<void> {
    const run = (this.inFlight ?? Promise.resolve()).catch(() => {}).then(() => this.warm(warm))
    return run
  }

  warmEntryFleet(warm: CoveredWarm): Promise<void> {
    return (this.inFlight ?? Promise.resolve()).catch(() => {}).then(() => this.warm(warm, entryFleet))
  }

  warm(warm: CoveredWarm, fleet = fullFleet): Promise<void> {
    if (this.running || this.disposed) return this.inFlight ?? Promise.resolve()
    const run = this.warmOnce(warm, fleet).finally(() => { if (this.inFlight === run) this.inFlight = null })
    this.inFlight = run
    return run
  }

  private async warmOnce(warm: CoveredWarm, fleet: typeof fullFleet): Promise<void> {
    this.running = true
    const generation = this.generation
    const current = () => !this.disposed && generation === this.generation
    try {
      for (const { kind, poses } of fleet) {
        // Warm only kinds selectable in this session: Cyber and Omega for every player while the
        // truck setting is enabled (#450); admin-only Rey only for authenticated creators (#151).
        if (!isVehicleSelectable(kind)) continue
        const key = (look: Look) => `bot:${kind}:${look.name}`
        if (this.reserve.has(kind) && poses.every(look => warm.prepared?.(key(look)))) continue
        if (!current()) break
        let vehicle = this.reserve.get(kind)
        if (!vehicle) {
          if (!warm.stage) await warm.yieldFrame(`Bot ${kind} setup`)
          if (!current()) break
          vehicle = this.takeParked(kind) ?? createVehicle(this.game, this.terrain, kind, this.game.camera.position)
          vehicle.isLocal = false
          vehicle.setParked(true)
          this.reserve.set(kind, vehicle)
        }
        try {
          if ((vehicle instanceof MiraBuggy || vehicle instanceof Cyber) && !vehicle.bodyReady) {
            const body = vehicle.waitForCoveredBody()
            const ready = await (warm.wait ? warm.wait(body) : body)
            if (!current()) break
            if (!ready) continue
          } else if (vehicle.mountsUnseen && !vehicle.bodyReady) {
            // The warm draw must be of the body the bot will wear, not its stand-in (#1025).
            // A failed load keeps the stand-in, which is then what plays and what is drawn here.
            const body = vehicle.waitForCoveredBody()
            await (warm.wait ? warm.wait(body) : body)
            if (!current()) break
          }
          // When vehicleShading >= 1, distant bots stay on their already-compiled showroom tier,
          // so the plain-paint pose duplicates the near pose and is skipped (#151).
          const skipPlain = vehicleShading.value >= 1
          for (const look of poses) {
            if (skipPlain && (look === plain || look.name === 'near plain paint gear down')) continue
            const lookKey = key(look)
            if (warm.prepared?.(lookKey)) continue
            // Staging only records a pose callback into a map; sweep() yields per draw group.
            if (!warm.stage) {
              await warm.yieldFrame(`Bot ${kind} ${look.name}`)
              if (!current()) break
            }
            try {
              const model = vehicle
              coverPose(warm, lookKey, model, draw => {
                if (!current()) return
                try { this.draw(model, look, { ...warm, draw }, lookKey) }
                finally { if (warm.stage && current()) this.reset(model) }
              })
            } catch (error) {
              recordEntryWarmIssue('Bot warm draw failed')
              console.warn('Covered bot draw failed', kind, look.name, error)
            }
          }
        } finally {
          if (!this.disposed) this.reset(vehicle)
        }
        if (!current()) break
      }
    } finally {
      this.running = false
    }
  }

  private draw(vehicle: Vehicle, look: Look, warm: CoveredWarm, lookKey?: string): void {
    const camera = this.game.camera
    const pos = vehicle.object.position, sc = vehicle.object.scale
    const px = pos.x, py = pos.y, pz = pos.z, sx = sc.x, sy = sc.y, sz = sc.z
    camera.getWorldDirection(this.forward)
    this.detailPosition.copy(camera.position).addScaledVector(this.forward, look.distance)
    camera.getWorldPosition(this.drawPosition).addScaledVector(this.forward, 12)
    // Select the live distance-driven variant, then rasterize it at full scale in front
    // of the camera. No simulation step moves this unregistered, disabled vehicle.
    Vehicle.prototype.teleport.call(vehicle, this.detailPosition, 0)
    const holdNear = vehicleDetail.holdNear
    const hiddenWings: Mesh[] = []
    const unculled: Object3D[] = []
    try {
      if (look.gearDown) {
        // The real jet controller extends its visual gear even on a kinematic proxy.
        // Its dynamic force and collider changes are skipped on that branch.
        const bodyType = vehicle.body.bodyType()
        vehicle.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, false)
        try { vehicle.fixedUpdate(1) }
        finally { vehicle.body.setBodyType(bodyType, false) }
      }
      // Near showroom materials must see the real scene environment. Choose distant
      // plain variants off-scene so the showroom does not queue redundant draw proxies.
      if (look.distance === near.distance) this.game.scene.add(vehicle.object)
      vehicleDetail.holdNear = false
      try {
        vehicle.update(0, 1)
        // Jet.update can create a new gear pose after Vehicle.update has run the
        // detail callbacks. Let that pose select its actual remote materials
        // before the canopy enters the colour and shadow passes.
        if (vehicle instanceof Jet && look.distance === medium.distance) vehicle.update(0, 1)
      } finally { vehicleDetail.holdNear = holdNear }

      if (!vehicle.object.parent) this.game.scene.add(vehicle.object)
      vehicle.object.position.copy(this.drawPosition)
      if (this.unseen) {
        // No veil covers a climb: clip every triangle (a micrometre, a kilometre behind the
        // camera) while the colour and shadow pipelines still build. Culling would skip it.
        vehicle.object.position.copy(camera.position).addScaledVector(this.forward, -1000)
        vehicle.object.scale.setScalar(1e-6)
        vehicle.object.traverse(object => { if (object.frustumCulled) { object.frustumCulled = false; unculled.push(object) } })
      }
      if (look === near && vehicle instanceof MiraBuggy) {
        vehicle.object.traverse(object => {
          if (object instanceof Mesh && object.geometry.hasAttribute('wingPlan') && !object.visible) {
            object.visible = true
            hiddenWings.push(object)
          }
        })
      }
      const draw = () => warm.draw(vehicle.kind, vehicle.object, lookKey)
      if (look.distance === near.distance) {
        const record = () => drawCoveredShowroom(vehicle.object, this.game.scene, camera, draw)
        if (vehicle instanceof Hovercraft) vehicle.drawCoveredSub(record)
        else if (vehicle instanceof Omega) vehicle.drawCoveredRunningGear(record)
        else drawCoveredShowroom(vehicle.object, this.game.scene, camera, () => {
          if (look === near && vehicle instanceof MiraBuggy) vehicle.drawCoveredStandIn(() => vehicle.drawCoveredMotorSparks(draw))
          else if (look === near && vehicle instanceof Cyber) vehicle.drawCoveredParts(draw)
          else draw()
        })
      } else if (vehicle instanceof Hovercraft) vehicle.drawCoveredSub(draw)
      else if (vehicle instanceof Omega) vehicle.drawCoveredRunningGear(draw)
      else draw()
    } finally {
      for (const mesh of hiddenWings) mesh.visible = false
      for (const object of unculled) object.frustumCulled = true
      vehicle.object.scale.set(sx, sy, sz)
      vehicle.object.removeFromParent()
      vehicle.object.position.set(px, py, pz)
      if (look.gearDown) vehicle.resetForWorld()
    }
  }

  /** Include the distant plain models when the destination target needs their pipelines too. */
  drawReliefFleet(allLooks: boolean, submit: (roots: readonly Object3D[]) => void): void {
    // Each kind's reserve, else a parked model of it.
    const actors = VEHICLE_KINDS.map(({ kind }) => this.reserve.get(kind) ?? this.parked.get(kind)?.[0]?.vehicle).filter((v): v is Vehicle => !!v)
    if (!actors.length) { submit([]); return }
    const roots = actors.map(vehicle => vehicle.object)
    const jetRoots = actors.filter(vehicle => vehicle instanceof Jet).map(vehicle => vehicle.object)
    const drawPose = (index: number, pose: Look, jetOnly: boolean): void => {
      if (index === actors.length) { submit(jetOnly ? jetRoots : roots); return }
      const vehicle = actors[index]
      const next = () => drawPose(index + 1, pose, jetOnly)
      if (jetOnly && !(vehicle instanceof Jet)) next()
      else this.draw(vehicle, pose, { draw: next, yieldFrame: async () => {} })
    }
    try {
      drawPose(0, near, false)
      if (actors.some(v => v instanceof Jet)) drawPose(0, jetLooks[1], true)
      if (allLooks) {
        if (vehicleShading.value < 1) {
          drawPose(0, plain, false)
          drawPose(0, jetLooks[3], true)
        }
        drawPose(0, medium, false)
        drawPose(0, jetLooks[4], true)
        drawPose(0, far, false)
      }
    } finally { for (const vehicle of actors) this.reset(vehicle) }
  }

  /**
   * After a climb outside play: every distance look of the parked models at the new level, so a
   * bot that later drives into another look (the merged mid-distance model casting its first
   * shadow at Medium) builds nothing in play. Drawn unseen, since no veil covers a climb.
   */
  drawClimbFleet(submit: () => void): void {
    this.unseen = true
    try { this.drawReliefFleet(true, submit) } finally { this.unseen = false }
  }

  dispose(): void {
    this.disposed = true
    this.disposeParked()
    for (const vehicle of this.reserve.values()) vehicle.dispose()
    this.reserve.clear()
  }

  private disposeParked(): void {
    for (const entries of this.parked.values()) for (const { vehicle } of entries) vehicle.dispose()
    this.parked.clear()
  }
}
