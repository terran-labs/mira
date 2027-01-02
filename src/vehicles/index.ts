/**
 * Seam: vehicle construction. Networking calls this for remote players too, so a vehicle
 * must not assume it is the local player's.
 * Owner: vehicle work.
 *
 * Non-default vehicles (Jet, Hovercraft, Tank, Cyber, Omega, Rey) load lazily via dynamic
 * `import()` on demand while the default Mira Buggy stays instant for first load and lobby.
 * Callers awaiting a non-default kind call `ensureVehicleLoaded(kind)` under cover/transition
 * before constructing it so zero shaders ever build in view and zero GLBs fetch in the lobby.
 */
import type * as THREE from 'three/webgpu'
import { longFrames } from '../core/longFrames'
import type { Game } from '../core/Game'
import type { Terrain } from '../world/Terrain'
import { isVehicleAvailable } from './available'
export { TANK_AVAILABLE, isVehicleAvailable, isVehicleSelectable } from './available'
import { MiraBuggySkin } from './skins'
import { MiraBuggy } from './MiraBuggy'
import type { Vehicle } from './Vehicle'
import { resolveVehicleConfig } from './configs'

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

type LazyVehicleKind = 'jet' | 'hovercraft' | 'tank' | 'cyber' | 'omega' | 'rey'
type VehicleBuilder = (
  game: Game,
  terrain: Terrain,
  position: THREE.Vector3,
  heading: number,
  config: number,
  skins: boolean,
) => Vehicle

export interface ReyTransferHelpers {
  readonly canTransfer: typeof import('./rey/omegaTransfer').canTransfer
  readonly OmegaTransfer: typeof import('./rey/omegaTransfer').OmegaTransfer
  readonly ParkedOmega: typeof import('./rey/omegaTransfer').ParkedOmega
  readonly vehicleSpace: typeof import('./rey/vehicleSpace').vehicleSpace
}

const loadedBuilders = new Map<LazyVehicleKind, VehicleBuilder>()
const pendingBuilders = new Map<LazyVehicleKind, Promise<void>>()
let reyTransferHelpers: ReyTransferHelpers | null = null
let pendingReyTransfer: Promise<void> | null = null

function loadReyTransfer(): Promise<void> {
  if (reyTransferHelpers) return Promise.resolve()
  if (!pendingReyTransfer) {
    pendingReyTransfer = Promise.all([
      import('./rey/omegaTransfer'),
      import('./rey/vehicleSpace'),
    ]).then(([transfer, space]) => {
      reyTransferHelpers = {
        canTransfer: transfer.canTransfer,
        OmegaTransfer: transfer.OmegaTransfer,
        ParkedOmega: transfer.ParkedOmega,
        vehicleSpace: space.vehicleSpace,
      }
    }).finally(() => {
      pendingReyTransfer = null
    })
  }
  return pendingReyTransfer
}

/** Synchronous access to Rey <-> Omega boarding helpers once either Rey or Omega is loaded. */
export function getReyTransferHelpers(): ReyTransferHelpers | null {
  return reyTransferHelpers
}

const VEHICLE_LOADERS: Readonly<Record<LazyVehicleKind, () => Promise<VehicleBuilder>>> = {
  jet: async () => {
    const { Jet } = await import('./Jet')
    return (game, terrain, position, heading) => new Jet(game, terrain, position, heading)
  },
  hovercraft: async () => {
    const { Hovercraft } = await import('./Hovercraft')
    return (game, terrain, position, heading) => new Hovercraft(game, terrain, position, heading)
  },
  tank: async () => {
    const { Tank } = await import('./Tank')
    return (game, terrain, position, heading) => new Tank(game, terrain, position, heading)
  },
  cyber: async () => {
    const [{ Cyber, cyberBuildFor }, { CyberSkin }] = await Promise.all([
      import('./cyber/Cyber'),
      import('./cyber/CyberSkin'),
    ])
    return (game, terrain, position, heading, config, skins) => {
      const build = cyberBuildFor(config)
      return new Cyber(game, terrain, position, heading, skins ? () => new CyberSkin(build.wheels, build.shape, build.config) : undefined, build.config)
    }
  },
  omega: async () => {
    const [{ Omega }] = await Promise.all([import('./omega/Omega'), loadReyTransfer()])
    return (game, terrain, position, heading, config) => new Omega(game, terrain, position, heading, config)
  },
  rey: async () => {
    const [{ Rey }] = await Promise.all([import('./rey/Rey'), loadReyTransfer()])
    return (game, terrain, position, heading) => new Rey(game, terrain, position, heading)
  },
}

function lazyKindFor(kind: VehicleKind): LazyVehicleKind | null {
  const built = kind === 'cyber' || kind === 'omega' || kind === 'rey' ? kind : canonicalVehicleKind(kind)
  if (built === 'buggy' || built === 'buggy-syn3h' || built === 'buggy-classic') return null
  if (built === 'tank' && !isVehicleAvailable('tank')) return null
  return built
}

/** True when `kind` can be constructed synchronously by `createVehicle`. Buggy is always ready. */
export function isVehicleLoaded(kind: VehicleKind): boolean {
  const lazy = lazyKindFor(kind)
  return lazy === null || loadedBuilders.has(lazy)
}

/** Load the chunk for `kind` on demand (no-op for default buggy or already-loaded kinds). */
export function ensureVehicleLoaded(kind: VehicleKind): Promise<void> {
  const lazy = lazyKindFor(kind)
  if (lazy === null || loadedBuilders.has(lazy)) return Promise.resolve()
  let pending = pendingBuilders.get(lazy)
  if (!pending) {
    pending = VEHICLE_LOADERS[lazy]().then(builder => {
      loadedBuilders.set(lazy, builder)
    }).finally(() => {
      pendingBuilders.delete(lazy)
    })
    pendingBuilders.set(lazy, pending)
  }
  return pending
}

/** Load multiple vehicle kinds concurrently. */
export async function ensureVehiclesLoaded(kinds: readonly VehicleKind[]): Promise<void> {
  const needed = new Set<VehicleKind>()
  for (let i = 0; i < kinds.length; i++) if (!isVehicleLoaded(kinds[i])) needed.add(kinds[i])
  if (needed.size) await Promise.all([...needed].map(ensureVehicleLoaded))
}

/** Preload all vehicle constructors (used in headless tests and lab pages). */
export async function loadAllVehicles(): Promise<void> {
  await Promise.all((Object.keys(VEHICLE_LOADERS) as LazyVehicleKind[]).map(ensureVehicleLoaded))
}

// Headless Vitest tests construct every vehicle kind synchronously.
// Vite statically replaces `import.meta.env.MODE` with "production" in browser builds, so this
// branch is completely dead-code-eliminated from production chunks.
if (import.meta.env.MODE === 'test') {
  await loadAllVehicles()
} else if (typeof location !== 'undefined' && /\/(?:lab|forge|vehicle-lab)(?:\.html|\/|$)/.test(location.pathname)) {
  void loadAllVehicles().catch(() => {})
}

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
    const lazy = lazyKindFor(kind)
    if (lazy !== null) {
      const builder = loadedBuilders.get(lazy)
      if (builder) return builder(game, terrain, position, heading, config, skins)
      // Safety net if a synchronous caller bypassed ensureVehicleLoaded: kick off load and fall back to buggy.
      void ensureVehicleLoaded(lazy).catch(() => {})
      console.warn(`[vehicles] '${lazy}' requested before its lazy chunk finished loading; falling back to buggy`)
    }
    return new MiraBuggy(game, terrain, position, heading, kind === 'buggy-syn3h' ? kind : 'buggy',
      skins ? () => new MiraBuggySkin() : undefined)
  } finally {
    longFrames.end('vehicle.create', spanStart)
  }
}
