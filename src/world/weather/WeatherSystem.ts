import { localizedThermals, thermalClimb, worldGravity } from '../../../shared/params'
/**
 * Weather system: sets the wind on the vehicles this client simulates.
 *
 * It is handed the vehicles it owns (the local player and the bots this client hosts), the
 * same way the terrain's seam follower is. Remote copies are never passed in: their owner
 * already applied the wind, and the same field on every client keeps them in agreement.
 *
 * `Vehicle.wind` is an acceleration that Vehicle.fixedUpdate adds as a force at the end of
 * its step. This system runs before the vehicles in the frame, so it reads the position and
 * velocity the last physics step left.
 */
import type { System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { thermals, thermalLift } from './params'
import { addThermalWind, hasThermalAt, thermalAcceleration, thermalColumns } from './thermals'
import { exposureOf, windAcceleration } from './drag'
import { type Vec3Like, type WindFrame, currentWindFrame, setWindTerrain, weatherTime, windAt } from './wind'

/** What the system needs of a vehicle. `Vehicle` satisfies it. */
export interface WindVehicle {
  kind: string
  mass?: number
  thermalAirspeed?: number
  wingsOpen: boolean
  zorbed: boolean
  zorb: { radius: number; windExposure?: number }
  lavaDepth: number
  stuck: boolean
  wind: { set(x: number, y: number, z: number): unknown }
  body: {
    isKinematic(): boolean
    mass(): number
    translation(): Vec3Like
    linvel(): Vec3Like
    rotation(): { x: number; y: number; z: number; w: number }
  }
  /** The body's snapshot (Vehicle.state, bodyState.ts), read instead of the body where present. */
  state?: {
    translation(): Vec3Like
    linvel(): Vec3Like
    rotation(): { x: number; y: number; z: number; w: number }
  }
}

/** Height above ground (m) inside which a vehicle lying on its side or roof gets no wind. */
const RESCUE_HEIGHT = 3

export class WeatherSystem implements System {
  private readonly frame = {} as WindFrame
  private readonly w = { x: 0, y: 0, z: 0 }
  private readonly a = { x: 0, y: 0, z: 0 }
  private lastTerrain: Terrain | null = null

  constructor(
    private readonly terrain: () => Terrain | null,
    private readonly vehicles: () => Iterable<WindVehicle>,
  ) {}

  fixedUpdate(): void {
    const terrain = this.terrain()
    if (terrain !== this.lastTerrain) { setWindTerrain(terrain); this.lastTerrain = terrain }
    const f = currentWindFrame(terrain, this.frame)
    const vehicles = this.vehicles()
    if (f.atmosphere <= 0) {
      if (Array.isArray(vehicles)) {
        for (let i = 0; i < vehicles.length; i++) { const v = vehicles[i]; v.thermalAirspeed = 0; v.wind.set(0, 0, 0) }
      } else {
        for (const v of vehicles) { v.thermalAirspeed = 0; v.wind.set(0, 0, 0) }
      }
      return
    }
    const t = weatherTime()
    const thVal = thermals.value, liftVal = thermalLift.value
    const columns = terrain && f.atmosphere > 0.05 && thVal > 0 && liftVal > 0
      ? thermalColumns(terrain, f.seed)
      : null
    const locTherm = columns ? localizedThermals.value : 0
    const climbVal = locTherm ? thermalClimb.value : 0
    const gravVal = locTherm ? worldGravity.value : 0
    if (Array.isArray(vehicles)) {
      for (let i = 0; i < vehicles.length; i++) this.apply(vehicles[i], f, t, terrain, columns, thVal, liftVal, locTherm, climbVal, gravVal)
    } else {
      for (const v of vehicles) this.apply(v, f, t, terrain, columns, thVal, liftVal, locTherm, climbVal, gravVal)
    }
  }

  /** Set one vehicle's wind for this step. Public for tests. */
  apply(
    v: WindVehicle, f: WindFrame, t: number, terrain: Terrain | null,
    knownColumns?: readonly ReturnType<typeof thermalColumns>[number][] | null,
    knownThermals?: number, knownThermalLift?: number, knownLocalized?: number, knownClimb?: number, knownGravity?: number,
  ): void {
    const b = v.body
    v.thermalAirspeed = 0
    if (f.atmosphere <= 0 || (!v.zorbed && (v.stuck || v.lavaDepth > 0)) || b.isKinematic()) { v.wind.set(0, 0, 0); return }
    // Through the snapshot where there is one (bodyState.ts): the same numbers, without a wasm read.
    const s = v.state
    const p = s ? s.translation() : b.translation()
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z) || !this.exposed(v, p, terrain)) { v.wind.set(0, 0, 0); return }
    const linvel = s ? s.linvel() : b.linvel()
    if (!Number.isFinite(linvel.x) || !Number.isFinite(linvel.y) || !Number.isFinite(linvel.z)) { v.wind.set(0, 0, 0); return }
    windAt(f, p.x, p.y, p.z, t, this.w)
    windAcceleration(this.w, linvel, exposureOf(v), v.mass ?? b.mass(), f.atmosphere, this.a)
    const cols = knownColumns !== undefined
      ? knownColumns
      : (terrain && f.atmosphere > 0.05 && (knownThermals ?? thermals.value) > 0 && (knownThermalLift ?? thermalLift.value) > 0 ? thermalColumns(terrain, f.seed) : null)
    if (cols && cols.length > 0 && terrain && !v.stuck && !(v.lavaDepth > 0)) {
      const lift = v.wingsOpen ? 20 : v.kind === 'jet' ? 13 : v.zorbed ? 10 : v.kind === 'hovercraft' ? 9 : 0
      if (lift > 0 && hasThermalAt(cols, terrain.wrapSize, p)) {
        const clearance = p.y - terrain.heightAt(p.x, p.z) - RESCUE_HEIGHT
        if (clearance > 0 && p.y > (terrain.liquidLevelAt?.(p.x, p.z) ?? -Infinity)) {
          const thVal = knownThermals ?? thermals.value
          const liftVal = knownThermalLift ?? thermalLift.value
          const scale = lift * Math.min(1, clearance * 0.125) * f.atmosphere * thVal * liftVal
          const ambientY = this.a.y
          addThermalWind(cols, terrain.wrapSize, p, scale, this.a)
          const locTherm = knownLocalized ?? localizedThermals.value
          if (locTherm) {
            const strength = Math.min(1, (this.a.y - ambientY) / lift)
            const cap = (knownClimb ?? thermalClimb.value) * (0.6 + 0.02 * lift)
            this.a.y = ambientY + thermalAcceleration(strength, cap, linvel.y, knownGravity ?? worldGravity.value)
          } else if (v.wingsOpen && (v.kind === 'buggy' || v.kind === 'buggy-syn3h')) v.thermalAirspeed = (this.a.y - ambientY) * 0.45
        }
      }
    }
    v.wind.set(this.a.x, this.a.y, this.a.z)
  }

  /**
   * False where wind must not act:
   *  - inside a carved cavern or rock enclosure (#705, #724), where solid rock shelters the
   *    vehicle (including when zorbed) from outdoor gales and thermals;
   *  - in lava, which stays sticky by design (a zorb ball floats on it as a whole and is
   *    still blown, as on water);
   *  - lying on its side or roof near the ground, not zorbed: the upright rescue waits for
   *    the vehicle to be slower than 3 m/s, and a steady wind sliding it along would stop it.
   */
  private exposed(v: WindVehicle, p: Vec3Like, terrain: Terrain | null): boolean {
    if (!terrain) return true
    if (terrain.isInsideEnclosureAt ? terrain.isInsideEnclosureAt(p.x, p.y, p.z) : terrain.isInsideCavernAt?.(p.x, p.y, p.z)) {
      return false
    }
    if (v.zorbed) return true
    const r = v.state ? v.state.rotation() : v.body.rotation()
    const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
    if (upY < 0.3) {
      if (p.y - terrain.heightAt(p.x, p.z) < RESCUE_HEIGHT) return false
    }
    return true
  }

  dispose(): void {
    if (this.lastTerrain !== null) {
      setWindTerrain(null)
      this.lastTerrain = null
    }
  }
}
