/**
 * A sprite's place, size and turn built in the vertex stage only.
 *
 * A sprite material's position, scale and rotation nodes are vertex work. But the planet curve's
 * sprite hook (world/curve.ts) builds the sprite's view position again when the fragment stage
 * resolves positionView (the fog does), and that copy of the whole graph behind them is never
 * read there: the fog reads the v_positionView varying. Wrapped in `vertexStageOnly`, a node
 * builds as itself in the vertex stage and as `elsewhere` (a zero) in any other, so the vertex
 * shader, and every drawn pixel, is unchanged and the fragment shader loses the dead copy.
 *
 * Use it only for nodes the fragment stage never reads for real (through a varying is fine).
 */
import * as T from 'three/webgpu'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

class VertexStageOnly extends T.Node {
  constructor(private readonly inner: T.Node, private readonly elsewhere: T.Node) { super() }
  override getNodeType(builder: N): string { return this.inner.getNodeType(builder) }
  override generate(builder: N, output?: string | null): string {
    return (builder.shaderStage === 'vertex' ? this.inner : this.elsewhere).build(builder, output) as string
  }
}

/** `inner` in the vertex stage, `elsewhere` in any other. */
export function vertexStageOnly<V extends N>(inner: V, elsewhere: N): V {
  return new VertexStageOnly(inner as T.Node, elsewhere as T.Node) as unknown as V
}
