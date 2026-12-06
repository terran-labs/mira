import { builtinGIContext, context } from 'three/tsl'
import { QuadMesh, type Node, type NodeBuilder } from 'three/webgpu'

type Sample = (input: Node | null, builder: NodeBuilder) => Node | null

/** Nested post quads run inside the beauty pass. Feeding its AO back into the
 * SSGI quad makes the producer depend on its own denoised output. */
export function sceneGIContext(ao: Node, gi: Node) {
  const lighting = builtinGIContext(ao, gi).value as { getAO: Sample; getGI: Sample }
  const forScene = (sample: Sample): Sample => (input, builder) =>
    builder.object instanceof QuadMesh ? input : sample(input, builder)
  return context({ getAO: forScene(lighting.getAO), getGI: forScene(lighting.getGI) })
}
