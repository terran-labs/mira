import type { Material, Mesh } from 'three/webgpu'
import type { CoveredWarm, Game } from '../../core/Game'
import type { FarGroup } from '../../core/farGroup'
import { nextTask } from '../../core/sliced'
import type { HeightSampler } from '../terrain/sampler'
import type { SpaceBaseSystem } from '../architecture/SpaceBaseSystem'
import { makeFleet, prepareTrucks } from './fleet'
import { makeSpaceport } from '../spaceport/index'
import { makeTown } from '../architecture/riftColony/index'
import type { TrafficPlan } from './plan'
import type { Streets } from './tour'

export interface ColonySite {
  game: Game
  ground: HeightSampler
  plan: TrafficPlan
  materials: SpaceBaseSystem['colonyMaterials']
}

export interface ColonyPart {
  spillMaterial?: Material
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
const builders: readonly ColonyBuilder[] = [makeSpaceport, makeTown]

export function together(parts: readonly ColonyPart[]): ColonyPart {
  return {
    fixedUpdate(dt) { for (const part of parts) part.fixedUpdate(dt) },
    draw(dt) { for (const part of parts) part.draw(dt) },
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
  let complete = false, attached = false
  // Build the skins off scene before the town waits for its painted trees.
  // The traffic itself needs the finished town roads and port lighting.
  const trucks = await prepareTrucks(cancelled)
  if (!trucks) return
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
    const fleet = await makeFleet(site.game, site.ground, site.plan, cancelled,
      parts.find(p=>p.roads), parts.find(p=>p.spillMaterial)?.spillMaterial, trucks)
    if (!fleet) return
    parts.push(fleet)
    attached = true
    if (cancelled()) return
    complete = true
    return { ...together(parts), fleet }
  } finally {
    if (!complete) {
      together(parts).dispose()
      if (!attached) trucks.dispose()
    }
  }
}
