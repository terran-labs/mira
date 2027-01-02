import type { Mesh } from 'three/webgpu'
import type { CoveredWarm, Game } from '../../core/Game'
import type { FarGroup } from '../../core/farGroup'
import { nextTask } from '../../core/sliced'
import { worldVehicles, type WorldPerson } from '../people'
import type { HeightSampler } from '../terrain/sampler'
import type { SpaceBaseSystem } from '../architecture/SpaceBaseSystem'
import { makeSpaceport } from '../spaceport/index'
import { makeMarsMetropolis } from '../architecture/marsMetropolis/index'
import type { TrafficPlan } from './plan'
import type { Streets } from './tour'
import { raceLights } from './raceLights'

type Materials = SpaceBaseSystem['colonyMaterials']

export interface ColonySite {
  /** Keep both settlements hidden and their colliders disabled until the page has warmed them. */
  staged?: boolean
  game: Game
  ground: HeightSampler
  plan: TrafficPlan
  materials: Pick<Materials,'solid'|'glass'> & Partial<Pick<Materials,'night'>>
}

export interface ColonyPart {
  lights?: readonly {x:number;z:number;r:number}[]
  occupied?(vehicle: WorldPerson): boolean
  readonly waiting?: boolean
  stand?(late?: boolean): void
  roads?: Streets
  roadHeight?(x: number, z: number, referenceY?: number): number | undefined
  fixedUpdate(dt: number): void
  draw(dt: number): void
  meshes(): Iterable<Mesh>
  farGroups?(): Iterable<FarGroup>
  warm?(cover: CoveredWarm): Promise<void>
  dispose(): void
}

export type ColonyBuilder = (site: ColonySite, cancelled: () => boolean) =>
  ColonyPart | Promise<ColonyPart | undefined>

// This module loads only for a world with a graded road and reserved pads.
// Mounts the grounded Starbase complex + Mechazilla/HLS elevators + Spaceport Causeway
// alongside the integrated 5-lane Protopian Solarpunk Mars Metropolis (#2086).
const builders: readonly ColonyBuilder[] = [makeSpaceport, makeMarsMetropolis]

export function together(parts: readonly ColonyPart[]): ColonyPart {
  const streets = parts.find(part => part.roads)
  const lit = parts.find(part => part.lights)
  // A late port and town share their shader wait, but a car parked on
  // one site must not hold the other hostage. Keep each site intact.
  let standing: ColonyPart[] | undefined
  const town = () => streets && (!standing || standing.includes(streets)) ? streets : undefined
  const lightsOwner = () => town() ?? (lit && (!standing || standing.includes(lit)) ? lit : undefined)
  return {
    get roads() { return town()?.roads },
    get roadHeight() { return town()?.roadHeight },
    get lights() { return lightsOwner()?.lights },
    get waiting() { return !!standing && standing.length < parts.length },
    stand(late) {
      standing ??= []
      const vehicles = late ? worldVehicles() : []
      for (const part of parts) {
        if (standing.includes(part) || (part.occupied && vehicles.some(part.occupied))) continue
        part.stand?.()
        standing.push(part)
      }
    },
    fixedUpdate(dt) { for (const part of standing ?? parts) part.fixedUpdate(dt) },
    draw(dt) { for (const part of standing ?? parts) part.draw(dt) },
    *meshes() { for (const part of parts) yield* part.meshes() },
    *farGroups() { for (const part of parts) yield* part.farGroups?.() ?? [] },
    async warm(cover) { for (const part of parts) if (part.warm) await part.warm(cover) },
    dispose() {
      for (let i = parts.length - 1; i >= 0; i--) parts[i].dispose()
    },
  }
}

export async function makeColony(site: ColonySite, cancelled: () => boolean) {
  const parts: ColonyPart[] = []
  let complete = false
  try {
    await nextTask()
    for (const build of builders) {
      if (cancelled()) return
      const part = await build(site, cancelled)
      if (!part) return
      parts.push(part)
      if (cancelled()) return
      // Let input and paint run without waiting for another refresh under the cover.
      await nextTask()
    }
    if (cancelled()) return
    const crater = site.ground.data.raceCrater
    if (crater) parts.push(raceLights(site, crater))
    complete = true
    return together(parts)
  } finally {
    if (!complete) together(parts).dispose()
  }
}
