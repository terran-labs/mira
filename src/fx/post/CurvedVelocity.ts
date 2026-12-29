import { outsideShaderStack } from '../../core/shaderStack'
import { Matrix4, Vector3, Vector4, VelocityNode, type InstancedMesh, type NodeFrame, type NodeBuilder, type Object3D, type SkinnedMesh } from 'three/webgpu'
import { cameraViewMatrix, dot, float, instanceIndex, modelWorldMatrix, positionLocal, positionPrevious, renderGroup, uniform, vec2, vec4 } from 'three/tsl'
import { batchCurvePivot, copyCurveState, copyLimbState, curveWorldOffset } from '../../world/curve'

/** An out-of-frame reprojection rejects history for procedural vertices without history. */
export const REJECT_HISTORY_VELOCITY = 4

/** Object and instance history projected with the same planet bend as the visible mesh. */
export class CurvedVelocity extends VelocityNode {
  private frame = -1
  /**
   * Pictures drawn so far, the last of them that each object and each skeleton was in, and how many instances
   * an object had then (#820, #1231). `carried` is 1 when the object was drawn in the previous frame, else 0.
   */
  private pictures = 0
  private readonly drawn = new WeakMap<object, { at: number; carried: boolean }>()
  private readonly drawnCount = new WeakMap<object, number>()
  /** How many instances of the object being drawn were in the picture before. */
  private readonly known = uniform(0, 'uint')
  private readonly carried = uniform(1)
  private readonly currentState = new Vector3()
  private readonly previousState = new Vector3()
  private readonly currentLimb = new Vector4()
  private readonly previousLimb = uniform(new Vector4()).setGroup(renderGroup)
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

  override update(frame: NodeFrame): undefined {
    super.update(frame)
    if (this.frame !== frame.frameId) {
      this.previousState.copy(this.currentState)
      this.previousLimb.value.copy(this.currentLimb)
      copyLimbState(this.currentLimb)
      if (this.frame < 0) this.previousLimb.value.copy(this.currentLimb)
      copyCurveState(this.currentState)
      if (this.frame < 0) this.previousState.copy(this.currentState)
      this.frame = frame.frameId
      this.pictures++
      if (this.carryDue) {
        this.carryDue = false
        this.carryFrame = frame.frameId
        ;(this.previousCameraViewMatrix.value as Matrix4).multiply(this.carryBack.copy(this.carryTurn).invert())
        // The bend's anchor (x, z) went with the camera; its curvature is unchanged.
        const at = this.carryPoint.set(this.previousState.x, this.carryHeight, this.previousState.y).applyMatrix4(this.carryTurn)
        this.previousState.x = at.x; this.previousState.y = at.z
      }
    }
    if (this.carryFrame === frame.frameId && frame.object) {
      // Carried with the camera, or part of the world that stayed? Whichever leaves it nearer to
      // where it is now. The world's own objects have not moved at all.
      const last = this.previousModelWorldMatrix.value as Matrix4, was = last.elements, now = frame.object.matrixWorld.elements
      const stayed = (now[12] - was[12]) ** 2 + (now[13] - was[13]) ** 2 + (now[14] - was[14]) ** 2
      if (stayed > 1e-6) {
        const moved = this.carryPoint.set(was[12], was[13], was[14]).applyMatrix4(this.carryTurn)
        if ((now[12] - moved.x) ** 2 + (now[13] - moved.y) ** 2 + (now[14] - moved.z) ** 2 < stayed) last.premultiply(this.carryTurn)
      }
    }
    if (frame.object) this.startAtRest(frame.object)
    return undefined
  }

  /** Whether this was in the picture before; repeated draws in the same frame keep the first draw's answer. */
  private stayed(thing: object): boolean {
    let seen = this.drawn.get(thing)
    if (!seen) this.drawn.set(thing, seen = { at: -1, carried: false })
    if (seen.at !== this.pictures) { seen.carried = seen.at === this.pictures - 1; seen.at = this.pictures }
    return seen.carried
  }

  /**
   * Three remembers where a thing was drawn last, however long ago that is. One that was hidden and comes back somewhere else, as pooled effects, levels
   * of detail and vehicles do, would cross the screen in its first picture and smear whatever is behind it. It starts out at rest instead (#820, #1231).
   */
  private startAtRest(object: Object3D): void {
    const stayed = this.stayed(object)
    this.carried.value = stayed ? 1 : 0
    if (!stayed) this.previousModelWorldMatrix.value.copy(object.matrixWorld)
    const { skeleton } = object as Partial<SkinnedMesh>
    // The levels of an animal share its bones: they stay in the picture while one level takes over from another.
    if (skeleton && !this.stayed(skeleton) && skeleton.previousBoneMatrices) {
      // Its bones may get this picture's pose before this or after: either way both poses are the one of now.
      skeleton.update()
      skeleton.previousBoneMatrices.set(skeleton.boneMatrices!)
      if (skeleton.previousBoneTexture) skeleton.previousBoneTexture.needsUpdate = true
    }
    if ((object as Partial<InstancedMesh>).isInstancedMesh) {
      this.known.value = stayed ? this.drawnCount.get(object) ?? 0 : 0
      this.drawnCount.set(object, (object as InstancedMesh).count)
    }
  }

  override setup(builder: NodeBuilder): any {
    const material = builder.material as unknown as { curved?: boolean; curveBatch?: 'vehicle' | 'instance'; positionNode?: unknown; stationaryPositionHistory?: any; isSpriteNodeMaterial?: boolean }
    // positionPrevious contains original geometry, not a previous evaluation of arbitrary
    // positionNode expressions. Grass placement and particle billboards therefore have
    // no usable vertex history. Reject those pixels instead of inventing motion from the
    // original unit mesh. TRAA's depth dilation also rejects their immediate boundaries.
    const stationaryHistory = material.stationaryPositionHistory
    if ((material.positionNode && !stationaryHistory) || material.isSpriteNodeMaterial) return vec2(REJECT_HISTORY_VELOCITY)
    return outsideShaderStack(() => {
      const current: any = modelWorldMatrix.mul(vec4(positionLocal, 1)).toVar()
      // Instances keep their previous matrices in a buffer only the shader reads, so leave out unseen meshes or new slots.
      // Keep the predicate inline inside `previous` (no `.toVar()` around `positionPrevious`/`positionLocal`) so TSL
      // evaluates it strictly in the vertex stage for `vVelPrev` instead of leaking two extra pixel varyings (#1067, #1231).
      const instanced = (builder.object as Partial<InstancedMesh> | undefined)?.isInstancedMesh
      const hasHistory = instanced ? this.carried.greaterThan(0.5).and(instanceIndex.lessThan(this.known)) : null
      const stayed: any = this.previousModelWorldMatrix.mul(vec4(positionPrevious, 1))
      const previous: any = (hasHistory ? hasHistory.select(stayed, current) : stayed).toVar()
      const now = material.curved ? vec4(current.xyz.add(curveWorldOffset(current, this.currentBend, false, batchCurvePivot(material.curveBatch))), 1) : current
      const then = material.curved ? vec4(previous.xyz.add(curveWorldOffset(previous, this.previousBend, true, batchCurvePivot(material.curveBatch, this.previousModelWorldMatrix), this.previousLimb)), 1) : previous
      // Hoist current and previous curved clip-space positions to vertex varyings so curveWorldOffset
      // runs per vertex (not per fragment) and keeps multi-attribute InstancedMeshes under WebGPU's 16-varying limit.
      // Right-associate P * (V * pos) so the vertex shader performs two mat4*vec4 products instead of mat4*mat4 per vertex.
      const currentClip: any = this.currentProjectionMatrix.mul(cameraViewMatrix.mul(now)).toVarying('vVelCur')
      let prior: any = this.previousProjectionMatrix.mul(this.previousCameraViewMatrix.mul(then))
      if (stationaryHistory) {
        // This material carries its current deformation to positionPrevious. That is exact
        // at rest. During motion encode the normal rejection in the same clip varying.
        const change = positionPrevious.sub(positionLocal).toVar()
        const reject = (hasHistory ? hasHistory.and(stationaryHistory) : stationaryHistory).and(dot(change, change).greaterThan(1e-10))
        prior = reject.select(vec4(currentClip.xy.sub(currentClip.w.mul(REJECT_HISTORY_VELOCITY)), currentClip.zw), prior)
      }
      const previousClip: any = prior.toVarying('vVelPrev')
      return currentClip.xy.mul(float(1).div(currentClip.w)).sub(previousClip.xy.mul(float(1).div(previousClip.w)))
    })
  }
}
