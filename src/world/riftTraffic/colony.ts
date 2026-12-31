import type { Mesh } from 'three/webgpu'
import type { CoveredWarm, Game } from '../../core/Game'
import type { FarGroup } from '../../core/farGroup'
import { nextTask } from '../../core/sliced'
import type { HeightSampler } from '../terrain/sampler'
import type { SpaceBaseSystem } from '../architecture/SpaceBaseSystem'
import { makeSpaceport } from '../spaceport/index'
import { makeTown } from '../architecture/riftColony/index'
import type { TrafficPlan } from './plan'
import type { Streets } from './tour'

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
  stand?(): void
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
  const streets = parts.find(part => part.roads)
  return {
    roads: streets?.roads, roadHeight: streets?.roadHeight,
    lights: streets?.lights,
    stand() { for (const part of parts) part.stand?.() },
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
    complete = true
    return together(parts)
  } finally {
    if (!complete) together(parts).dispose()
  }
}
