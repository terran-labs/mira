import GTAONode from 'three/addons/tsl/display/GTAONode.js'
import type { NodeBuilder } from 'three/webgpu'

export type SharedContext = Record<string, unknown>

// r187 NodeMaterial.setup and setupVertex replace these inherited fields before
// the AO/SSGI quad builds its fragment. The scene mesh that sampled AO/GI owns them.
export function prepareQuadContext(builder: NodeBuilder): SharedContext {
  const shared = (builder as NodeBuilder & { getSharedContext(): SharedContext }).getSharedContext()
  delete shared.setupNormal
  delete shared.setupPositionView
  delete shared.setupModelViewProjection
  delete shared.position
  delete shared.clipSpace
  return shared
}

/** Reusing the quad avoids assigning a new generated name to GTAO's typed
 * sample helper when a different scene material reads the same prepared pass. */
export class PreparedGTAONode extends GTAONode {
  private _prepared?: {
    renderer: NodeBuilder['renderer']; reversedDepth: boolean; context: SharedContext
    samples: number; depth: GTAONode['depthNode']; normal: GTAONode['normalNode']
  }
  private _warmed = false
  covered: () => boolean = () => false

  override updateBefore(frame: Parameters<GTAONode['updateBefore']>[0]): boolean | undefined {
    // Skip raw GTAO pass once warmed when AO is suppressed (e.g., submerged in lava or post.ao 0, #667).
    if (this._warmed && !this.covered() && this.scale.value <= 0.001) return undefined
    this._warmed = true
    return super.updateBefore(frame)
  }

  override setup(builder: NodeBuilder) {
    const renderer = builder.renderer, shared = prepareQuadContext(builder), prior = this._prepared
    if (prior && prior.renderer === renderer && prior.reversedDepth === renderer.reversedDepthBuffer
      && prior.samples === this.samples.value && prior.depth === this.depthNode && prior.normal === this.normalNode) {
      const keys = Object.keys(shared)
      if (keys.length === Object.keys(prior.context).length
        && keys.every(k => Object.hasOwn(prior.context, k) && Object.is(prior.context[k], shared[k]))) {
        return this.getTextureNode()
      }
    }
    const output = super.setup(builder)
    this._prepared = { renderer, reversedDepth: renderer.reversedDepthBuffer, context: shared,
      samples: this.samples.value, depth: this.depthNode, normal: this.normalNode }
    return output
  }

  override dispose(): void {
    this._prepared = undefined
    super.dispose()
  }
}
