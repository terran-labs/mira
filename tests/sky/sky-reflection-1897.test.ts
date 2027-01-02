import { LightsNode, type NodeBuilder } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { TerminatorSkyLight } from '../../src/world/sky/terminatorNodes'

it('adds diffuse sky fill without a second reflection from the world hemisphere', () => {
  // Exercise the registered node. Three r188 added a reflection through the
  // lighting model, bypassing the strength of the filtered environment map.
  const fill = vi.fn(), reflection = vi.fn()
  const builder = {
    getDataFromNode: () => ({}),
    context: {
      materialLightings: [],
      irradiance: { addAssign: fill },
      radiance: { addAssign: reflection },
      lightingModel: { indirectRadiance: reflection },
    },
  } as unknown as NodeBuilder
  const lights = new LightsNode().setLights([new TerminatorSkyLight()])
  const [sky] = lights.setupLightsNode(builder)
  sky.setup(builder)
  expect(fill).toHaveBeenCalledOnce()
  expect(reflection).not.toHaveBeenCalled()
})
