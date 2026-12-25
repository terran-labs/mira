import { Vector3, VelocityNode, type NodeFrame, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, dot, float, modelWorldMatrix, positionLocal, positionPrevious, renderGroup, uniform, vec2, vec4 } from 'three/tsl'
import { batchCurvePivot, copyCurveState, curveWorldOffset } from '../../world/curve'

/** An out-of-frame reprojection rejects history for procedural vertices without history. */
export const REJECT_HISTORY_VELOCITY = 4

/** Object and instance history projected with the same planet bend as the visible mesh. */
export class CurvedVelocity extends VelocityNode {
  private frame = -1
  /**
   * three refreshes an object's previous matrices only as it draws it, so one that was hidden, culled or shed
   * comes back with the place it had when it was last drawn, and motion blur smears it for a frame (#1231).
   * `carried` is 1 for an object drawn in the frame before this one, 0 for one with no history to use.
   */
  private frames = 0
  private readonly drawn = new WeakMap<object, { at: number; carried: boolean }>()
  private readonly carried = uniform(1)
  private readonly currentState = new Vector3()
  private readonly previousState = new Vector3()
  private readonly currentBend = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate(() => this.currentState)
  private readonly previousBend = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate(() => this.previousState)

  override update(frame: NodeFrame): undefined {
    super.update(frame)
    if (this.frame !== frame.frameId) {
      this.previousState.copy(this.currentState)
      copyCurveState(this.currentState)
      if (this.frame < 0) this.previousState.copy(this.currentState)
      this.frame = frame.frameId
      this.frames++
    }
    const object = frame.object!
    let seen = this.drawn.get(object)
    if (!seen) this.drawn.set(object, seen = { at: -1, carried: false })
    // An object drawn twice in a frame keeps the answer of its first draw.
    if (seen.at !== this.frames) { seen.carried = seen.at === this.frames - 1; seen.at = this.frames }
    this.carried.value = seen.carried ? 1 : 0
    // Without history it stood where it stands now: only the camera has moved.
    if (!seen.carried) this.previousModelWorldMatrix.value.copy(object.matrixWorld)
    return undefined
  }

  override setup(builder: NodeBuilder): any {
    const material = builder.material as unknown as { curved?: boolean; curveBatch?: 'vehicle' | 'instance'; positionNode?: unknown; stationaryPositionHistory?: any; isSpriteNodeMaterial?: boolean }
    // positionPrevious contains original geometry, not a previous evaluation of arbitrary
    // positionNode expressions. Grass placement and particle billboards therefore have
    // no usable vertex history. Reject those pixels instead of inventing motion from the
    // original unit mesh. TRAA's depth dilation also rejects their immediate boundaries.
    const stationaryHistory = material.stationaryPositionHistory
    if ((material.positionNode && !stationaryHistory) || material.isSpriteNodeMaterial) return vec2(REJECT_HISTORY_VELOCITY)
    const current: any = modelWorldMatrix.mul(vec4(positionLocal, 1)).toVar()
    // Instances keep their previous matrices in a buffer only the shader reads, so it is left out there.
    const instanced = (builder.object as { isInstancedMesh?: boolean } | null)?.isInstancedMesh
    const before: any = instanced ? this.carried.greaterThan(0.5).select(positionPrevious, positionLocal).toVar() : positionPrevious
    const previous: any = this.previousModelWorldMatrix.mul(vec4(before, 1)).toVar()
    const now = material.curved ? vec4(current.xyz.add(curveWorldOffset(current, this.currentBend, false, batchCurvePivot(material.curveBatch))), 1) : current
    const then = material.curved ? vec4(previous.xyz.add(curveWorldOffset(previous, this.previousBend, true, batchCurvePivot(material.curveBatch, this.previousModelWorldMatrix))), 1) : previous
    // Hoist current and previous curved clip-space positions to vertex varyings so curveWorldOffset
    // runs per vertex (not per fragment) and keeps multi-attribute InstancedMeshes under WebGPU's 16-varying limit.
    // Right-associate P * (V * pos) so the vertex shader performs two mat4*vec4 products instead of mat4*mat4 per vertex.
    const currentClip: any = this.currentProjectionMatrix.mul(cameraViewMatrix.mul(now)).toVarying('vVelCur')
    let prior: any = this.previousProjectionMatrix.mul(this.previousCameraViewMatrix.mul(then))
    if (stationaryHistory) {
      // This material carries its current deformation to positionPrevious. That is exact
      // at rest. During motion encode the normal rejection in the same clip varying.
      const change = before.sub(positionLocal).toVar()
      const reject = stationaryHistory.and(dot(change, change).greaterThan(1e-10))
      prior = reject.select(vec4(currentClip.xy.sub(currentClip.w.mul(REJECT_HISTORY_VELOCITY)), currentClip.zw), prior)
    }
    const previousClip: any = prior.toVarying('vVelPrev')
    return currentClip.xy.mul(float(1).div(currentClip.w)).sub(previousClip.xy.mul(float(1).div(previousClip.w)))
  }
}
