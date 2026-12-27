import { Fn, context, float, vec4 } from 'three/tsl'
import { QuadMesh, type Node, type NodeBuilder } from 'three/webgpu'

/** Nested fullscreen draws must never read the texture they produce. In r188
 * indirectDiffuse.a is coverage. Zero keeps the scene's own sky and ground fill. */
export function sceneGIContext(ao: Node<'float'>, gi: Node<'vec3'>) {
  return context({
    ao: Fn((_: unknown[], builder: NodeBuilder) => builder.object instanceof QuadMesh ? float(1) : ao)(),
    indirectDiffuse: Fn((_: unknown[], builder: NodeBuilder) => builder.object instanceof QuadMesh ? vec4(0) : vec4(gi, 0))(),
  })
}
