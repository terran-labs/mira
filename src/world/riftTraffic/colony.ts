import type { Mesh } from 'three/webgpu'
import type { CoveredWarm, Game } from '../../core/Game'
import type { HeightSampler } from '../terrain/sampler'
import type { SpaceBaseSystem } from '../architecture/SpaceBaseSystem'
import { makeFleet } from './fleet'
import { makeSpaceport } from '../spaceport/index'
import type { TrafficPlan } from './plan'

export interface ColonySite {
  game: Game
  ground: HeightSampler
  plan: TrafficPlan
  materials: SpaceBaseSystem['colonyMaterials']
}

export interface ColonyPart {
  roadHeight?(x: number, z: number, referenceY?: number): number | undefined
  fixedUpdate(dt: number): void
  draw(dt: number): void
  meshes(): Iterable<Mesh>
  warm?(cover: CoveredWarm): void
  dispose(): void
}

export type ColonyBuilder = (site: ColonySite) => ColonyPart

// Register the port and town on their integration branches. This module
// itself loads only for a world with a graded road and reserved pads.
const builders: readonly ColonyBuilder[] = [makeSpaceport]

export function together(parts: readonly ColonyPart[]): ColonyPart {
  return {
    fixedUpdate(dt) { for (const part of parts) part.fixedUpdate(dt) },
    draw(dt) { for (const part of parts) part.draw(dt) },
    *meshes() { for (const part of parts) yield* part.meshes() },
    warm(cover) { for (const part of parts) part.warm?.(cover) },
    dispose() {
      for (let i = parts.length - 1; i >= 0; i--) parts[i].dispose()
    },
  }
}

export async function makeColony(site: ColonySite, cancelled: () => boolean) {
  const fleet = await makeFleet(site.game, site.ground, site.plan, cancelled)
  if (!fleet) return
  const parts: ColonyPart[] = [fleet]
  try {
    for (const build of builders) parts.push(build(site))
    return { ...together(parts), fleet }
  } catch (error) {
    together(parts).dispose()
    throw error
  }
}
