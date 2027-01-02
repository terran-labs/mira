import * as THREE from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { SliceStep } from '../../src/core/sliced'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { TerrainData } from '../../src/world/terrain/generate'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

/** A terrain while it is being made. */
type Made = { game: Game; data: TerrainData; sampler?: unknown }

/** `build` hands its terrain over only when all of it stands. Note whose it is as soon as it begins. */
const making = new WeakMap<Game, Made>()
const inside = ProceduralTerrain.prototype as unknown as { buildSteps(this: Made, boot?: unknown): Generator<SliceStep, void> }
const { buildSteps } = inside
inside.buildSteps = function (boot) {
  making.set(this.game, this)
  return buildSteps.call(this, boot)
}

const grounds = new Map<string, Promise<TerrainData>>()

/**
 * The ground a visitor gets for the world now in the parameters (#2177). Ask for the planet first, as somebody who comes
 * today does: `applyPlanet(id, seed, { fresh: true })`.
 *
 * The game itself makes it, so a last step added there is here too. `generateTerrain` and `sharedTerrain` stop before
 * those steps, among them the openings of the caves and the canyon landing of Mars. Only the ground is made, and nothing
 * that stands on it. The sea rests at its level. It is shared within a test file: read it, never write to it.
 */
export function visitorGround(seed = worldSeed.value): Promise<TerrainData> {
  const key = `${seed}|${JSON.stringify(params.snapshot('world'))}`
  let ground = grounds.get(key)
  if (!ground) grounds.set(key, ground = make(seed))
  snapSeaLevel()
  return ground
}

async function make(seed: number): Promise<TerrainData> {
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: {}, time: 0 } as unknown as Game
  const steps = ProceduralTerrain.build(game, seed)
  try {
    // The ground is whole once the game reads heights from it.
    while (!making.get(game)?.sampler) {
      const step = steps.next()
      if (step.done) throw Error('The game built a world and never read its ground')
      await step.value
    }
    return making.get(game)!.data
  } finally {
    steps.return(undefined as never)
  }
}
