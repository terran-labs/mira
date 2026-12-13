/**
 * Seam: vehicle construction. Networking calls this for remote players too, so a vehicle
 * must not assume it is the local player's.
 * Owner: vehicle work.
 */
import type * as THREE from 'three/webgpu'
import { longFrames } from '../core/longFrames'
import type { Game } from '../core/Game'
import type { Terrain } from '../world/Terrain'
import { Hovercraft } from './Hovercraft'
import { Jet } from './Jet'
import { Tank } from './Tank'
import { isVehicleAvailable } from './available'
export { TANK_AVAILABLE, isVehicleAvailable, isVehicleSelectable } from './available'
import { MiraBuggySkin } from './skins'
import { MiraBuggy } from './MiraBuggy'
import type { Vehicle } from './Vehicle'
import { resolveVehicleConfig } from './configs'
import { Cyber, cyberBuildFor } from './cyber/Cyber'
import { CyberSkin } from './cyber/CyberSkin'
import { Omega } from './omega/Omega'
import { Rey } from './rey/Rey'

/**
 * 'buggy' and 'buggy-syn3h' are the Mira buggy, the default. 'buggy-classic' was the Mars
 * Explorer buggy with its own physics and model.
 */
export type VehicleKind = 'buggy' | 'buggy-classic' | 'buggy-syn3h' | 'jet' | 'hovercraft' | 'tank' | 'cyber' | 'omega' | 'rey'

/**
 * Every vehicle `createVehicle` builds, with a display name, for tools that list them (the
 * vehicle lab shows each one automatically). 'buggy-syn3h' is an alias of 'buggy' and is left
 * out, and so is a hidden kind (./available.ts). Add a new kind here and to the switch below.
 *
 * A kind in preview (the Cyber truck, vehicles.newTrucks) is listed whether or not the preview
 * is on: this is what the game can build. What a player is offered is `isVehicleAvailable`,
 * read live.
 */
export const VEHICLE_KINDS: readonly { kind: VehicleKind; name: string }[] = [
  { kind: 'buggy', name: 'Buggy' },
  { kind: 'jet', name: 'Jet' },
  { kind: 'hovercraft', name: 'Hovercraft' },
  { kind: 'tank', name: 'Tank' },
  { kind: 'cyber', name: 'Cyber' },
  { kind: 'omega', name: 'Omega' },
  { kind: 'rey', name: 'Rey' },
].filter(vehicle => vehicle.kind === 'cyber' || vehicle.kind === 'omega' || vehicle.kind === 'rey' || isVehicleAvailable(vehicle.kind)) as readonly { kind: VehicleKind; name: string }[]

/** Models load over HTTP, so only in a browser. Headless tests keep the primitive visuals. */
const hasDom = typeof document !== 'undefined'

/**
 * The kind `createVehicle` really builds for a requested kind. The Mars Explorer buggy was
 * retired on 15 November 2026, but its name is still out there: in saved lobby choices, shared
 * links (?vehicle=buggy-classic), resume snapshots, and the hello of an older client in the
 * same room. Each of those gets the Mira buggy. So does any kind this build does not know,
 * so a newer client's vehicle is never drawn as nothing.
 */
export function canonicalVehicleKind(kind: string | null | undefined): VehicleKind {
  // A hidden kind (src/vehicles/available.ts) is drawn as the buggy.
  return kind === 'jet' || kind === 'hovercraft' || ((kind === 'tank' || kind === 'cyber' || kind === 'omega' || kind === 'rey') && isVehicleAvailable(kind)) ? kind : 'buggy'
}

export function createVehicle(
  game: Game,
  terrain: Terrain,
  kind: VehicleKind,
  position: THREE.Vector3,
  heading = 0,
  /** The kind's configuration (configs.ts); one it does not offer builds the standard one. */
  config = 0,
  /** Build the drawn skin. Defaults to a browser only; a headless test may ask for it (issue 592). */
  skins = hasDom,
): Vehicle {
  const builtKind = kind === 'cyber' || kind === 'omega' || kind === 'rey' ? kind : canonicalVehicleKind(kind)
  const resolvedConfig = resolveVehicleConfig(builtKind, config, { includeLabOnly: true })
  const vehicle = buildVehicle(game, terrain, kind, position, heading, resolvedConfig, skins)
  vehicle.config = resolveVehicleConfig(vehicle.kind, resolvedConfig, { includeLabOnly: true })
  return vehicle
}

function buildVehicle(game: Game, terrain: Terrain, kind: VehicleKind, position: THREE.Vector3, heading: number, config: number, skins: boolean): Vehicle {
  const spanStart = longFrames.start()
  try {
    longFrames.event('vehicle.create')
    switch (kind) {
      case 'jet':
        return new Jet(game, terrain, position, heading)
      // The Mars Explorer tank, while it is offered (src/vehicles/available.ts); a hidden tank
      // is built as the buggy below, whoever asked for it.
      case 'tank':
        if (isVehicleAvailable(kind)) return new Tank(game, terrain, position, heading)
        return new MiraBuggy(game, terrain, position, heading, 'buggy', skins ? () => new MiraBuggySkin() : undefined)
      case 'hovercraft':
        return new Hovercraft(game, terrain, position, heading)
      // Built whenever it is asked for by name. Whether a player or a remote announcement may
      // ask is decided before this (canonicalVehicleKind, the picker), from vehicles.newTrucks.
      case 'cyber': {
        const build = cyberBuildFor(config)
        return new Cyber(game, terrain, position, heading, skins ? () => new CyberSkin(build.wheels, build.shape, build.config) : undefined, build.config)
      }
      case 'omega':
        return new Omega(game, terrain, position, heading, config)
      case 'rey':
        return new Rey(game, terrain, position, heading)
      // 'buggy-classic' and anything unknown land here too: see `canonicalVehicleKind`.
      case 'buggy':
      case 'buggy-syn3h':
      default:
        return new MiraBuggy(game, terrain, position, heading, kind === 'buggy-syn3h' ? kind : 'buggy',
          skins ? () => new MiraBuggySkin() : undefined)
    }
  } finally {
    longFrames.end('vehicle.create', spanStart)
  }
}
