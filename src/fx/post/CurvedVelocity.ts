import { Matrix4, Vector3, VelocityNode, type NodeFrame, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, dot, float, modelWorldMatrix, positionLocal, positionPrevious, renderGroup, uniform, vec2, vec4 } from 'three/tsl'
import { batchCurvePivot, copyCurveState, curveWorldOffset, turnLastPivots } from '../../world/curve'

/** An out-of-frame reprojection rejects history for procedural vertices without history. */
export const REJECT_HISTORY_VELOCITY = 4

/** Object and instance history projected with the same planet bend as the visible mesh. */
export class CurvedVelocity extends VelocityNode {
  private frame = -1
  private readonly currentState = new Vector3()
  private readonly previousState = new Vector3()
  private readonly currentBend = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate(() => this.currentState)
  private readonly previousBend = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate(() => this.previousState)

  /** A carry waiting for the next frame, its inverse, and the frame it was applied in (see `carry`). */
  private readonly carryTurn = new Matrix4()
  private readonly carryBack = new Matrix4()
  private readonly carryPoint = new Vector3()
  private carryHeight = 0
  private carryDue = false
  private carryFrame = -1

  /**
   * The camera was carried by one rigid turn and the picture with it (PostChain.carryHistory).
   * In the next frame the last camera is read through the turn, so the world, which did not
   * move, has no motion; and an object that went with the camera has its own last place taken
   * through the turn as well. `height` is the last camera's, for the round world's anchor.
   */
  carry(turn: Matrix4, height: number): void {
    if (this.carryDue) this.carryTurn.premultiply(turn)
    else this.carryTurn.copy(turn)
    this.carryHeight = height
    this.carryDue = true
  }

  /**
   * True while a second view of the scene is drawn (sceneView.ts): its camera is not the frame's,
   * so this frame's bend and carry are left for the frame's own draw, and where an object stood
   * in the second view is not remembered as where it stood.
   */
  sideView = false
  /**
   * For a second view: the move that takes an object from where the frame last drew it to where
   * this view draws it, for the one that is drawn in both places (a vehicle half way through a
   * portal). Null for none. Everything else is where the frame has it.
   */
  sideTurn: Matrix4 | null = null

  override updateAfter(frame: NodeFrame): undefined {
    if (!this.sideView) super.updateAfter(frame)
    return undefined
  }

  override update(frame: NodeFrame): undefined {
    super.update(frame)
    if (this.sideView) {
      turnLastPivots(this.sideTurn)
      if (this.sideTurn && frame.object) this.followed(frame.object.matrixWorld, this.sideTurn)
      return undefined
    }
    if (this.frame !== frame.frameId) {
      this.previousState.copy(this.currentState)
      copyCurveState(this.currentState)
      if (this.frame < 0) this.previousState.copy(this.currentState)
      this.frame = frame.frameId
      if (this.carryDue) {
        this.carryDue = false
        this.carryFrame = frame.frameId
        ;(this.previousCameraViewMatrix.value as Matrix4).multiply(this.carryBack.copy(this.carryTurn).invert())
        // The bend's anchor (x, z) went with the camera; its curvature is unchanged.
        const at = this.carryPoint.set(this.previousState.x, this.carryHeight, this.previousState.y).applyMatrix4(this.carryTurn)
        this.previousState.x = at.x; this.previousState.y = at.z
      }
    }
    turnLastPivots(this.carryFrame === frame.frameId ? this.carryTurn : null)
    if (this.carryFrame === frame.frameId && frame.object) {
      // Carried with the camera, or part of the world that stayed? Whichever leaves it nearer to
      // where it is now. The world's own objects have not moved at all.
      this.followed(frame.object.matrixWorld, this.carryTurn)
    }
    return undefined
  }

  /** Take an object's last place through `turn` if that leaves it nearer to where it is now. */
  private followed(at: Matrix4, turn: Matrix4): void {
    const last = this.previousModelWorldMatrix.value as Matrix4, was = last.elements, now = at.elements
    const stayed = (now[12] - was[12]) ** 2 + (now[13] - was[13]) ** 2 + (now[14] - was[14]) ** 2
    if (!(stayed > 1e-6)) return
    const moved = this.carryPoint.set(was[12], was[13], was[14]).applyMatrix4(turn)
    if ((now[12] - moved.x) ** 2 + (now[13] - moved.y) ** 2 + (now[14] - moved.z) ** 2 < stayed) last.premultiply(turn)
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
    const previous: any = this.previousModelWorldMatrix.mul(vec4(positionPrevious, 1)).toVar()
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
      const change = positionPrevious.sub(positionLocal).toVar()
      const reject = stationaryHistory.and(dot(change, change).greaterThan(1e-10))
      prior = reject.select(vec4(currentClip.xy.sub(currentClip.w.mul(REJECT_HISTORY_VELOCITY)), currentClip.zw), prior)
    }
    const previousClip: any = prior.toVarying('vVelPrev')
    return currentClip.xy.mul(float(1).div(currentClip.w)).sub(previousClip.xy.mul(float(1).div(previousClip.w)))
  }
}
