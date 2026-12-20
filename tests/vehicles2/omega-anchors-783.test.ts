import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { harness } from './harness'

beforeAll(initPhysics)

const { builds: exported } = JSON.parse(readFileSync(
  new URL('../../src/vehicles/omega/meshes/anchors.json', import.meta.url), 'utf8',
)) as { builds: Record<string, { noseLocal: number[]; towHitchLocal: number[] }> }

it.each(OMEGA_BUILDS.map(({ name, id }) => [name, id] as const))(
  '%s grapple anchors match the mesh export',
  (name, id) => {
    const { game, terrain, world } = harness()
    const omega = new Omega(game, terrain, new Vector3(0, 2, 0), 0, id)
    try {
      const anchors = exported[name.toLowerCase()]
      // Blender stores each marker in float32, while the runtime vectors use doubles.
      expect(omega.noseLocal(new Vector3()).toArray().map(Math.fround), 'grapple nose').toEqual(anchors.noseLocal)
      expect(omega.towHitchLocal(new Vector3()).toArray().map(Math.fround), 'tow-hitch receiver').toEqual(anchors.towHitchLocal)
    } finally {
      omega.dispose()
      world.free()
    }
  },
)
