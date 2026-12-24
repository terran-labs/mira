/**
 * Builds what a model needs to be drawn while play goes on, before it is shown (#1008).
 *
 * The bug this prevents: a truck body that could only be fetched after its driver had set off was
 * mounted in front of them, and its shaders and pipelines were built in that same frame.
 *
 * The model joins ordinary frames of play a micrometre tall, as a climb's stand-ins do
 * (Game.prepareClimbedLevel), so it writes no pixel while every pass that would draw it asks for its
 * pipelines. They are asked for asynchronously and three skips a draw whose pipeline is pending, so no
 * frame waits for one. Their shaders' node graphs are still built on the main thread, a frame's work.
 *
 * A model that already hangs from its vehicle, hidden, is drawn where it hangs: then the very meshes the
 * player will see are the ones built for, which matters for an instanced mesh, whose shader three builds
 * for that mesh alone. One with no parent, such as a parked twin, is drawn behind the camera.
 */
import { Group, Vector3, type Camera, type Object3D, type Scene, type WebGPURenderer } from 'three/webgpu'
import { showWaterHalves } from '../world/water/sideOfSurface'
import { CoveredPipelines } from './coveredPipelines'

/** Drawn frames in a row that ask for nothing before the model counts as built: far shadow cascades draw every other frame. */
const QUIET_FRAMES = 6
const TINY = 1e-6
const forward = new Vector3()

export class PlayPreparation {
  /** True once everything is built, false if it was given up. Never rejects. */
  readonly done: Promise<boolean>
  over = false
  private settle!: (built: boolean) => void
  private readonly holder = new Group()
  private batch: CoveredPipelines | null | undefined
  private building = false
  private quiet = 0

  constructor(
    private readonly look: Object3D,
    /** Shows the model's hidden parts around one draw, which it must make exactly once. */
    private readonly expose: (draw: () => void) => void,
    signal: AbortSignal,
  ) {
    this.done = new Promise(resolve => { this.settle = resolve })
    this.holder.scale.setScalar(TINY)
    if (signal.aborted) this.end(false)
    else signal.addEventListener('abort', () => this.end(false), { once: true })
  }

  /** Make this frame's draw with the model in it. */
  frame(renderer: WebGPURenderer, scene: Scene, camera: Camera, draw: () => void): void {
    if (this.batch === undefined) this.batch = CoveredPipelines.forRenderer(renderer, scene)
    const { holder, look, batch } = this
    const owned = new Set<object>(), culled: Object3D[] = []
    look.traverse(part => {
      owned.add(part)
      if (part.frustumCulled) { part.frustumCulled = false; culled.push(part) }
    })
    const leave = look.parent ? this.shrink() : this.join(scene, camera)
    // The half of a see-through part across the water is culled on dry land, and built for here all the same.
    showWaterHalves(look)
    let asked = 0
    try {
      this.expose(() => {
        if (look.parent === holder) holder.updateMatrixWorld(true)
        else look.updateWorldMatrix(false, true)
        if (batch) asked = batch.runBeside(owned, draw)
        else draw()
      })
    } catch (error) {
      this.end(false)
      throw error
    } finally {
      leave()
      for (const part of culled) part.frustumCulled = true
    }
    if (asked > 0 && batch) {
      this.building = true
      void batch.ready().then(() => { this.building = false })
    }
    this.quiet = asked > 0 || this.building ? 0 : this.quiet + 1
    if (this.quiet >= QUIET_FRAMES) this.end(true)
  }

  /** Into the scene behind the camera for one draw. Returns the way out. */
  private join(scene: Scene, camera: Camera): () => void {
    const { holder, look } = this
    camera.getWorldPosition(holder.position).addScaledVector(camera.getWorldDirection(forward), -1000)
    holder.add(look)
    scene.add(holder)
    return () => { holder.removeFromParent(); look.removeFromParent() }
  }

  /** Shown where it hangs for one draw, a micrometre tall. Returns the way back. */
  private shrink(): () => void {
    const { look } = this, scale = look.scale.clone(), shown = look.visible
    look.scale.setScalar(TINY)
    look.visible = true
    look.updateMatrix()
    return () => {
      look.scale.copy(scale)
      look.visible = shown
      look.updateMatrix()
      look.updateWorldMatrix(false, true)
    }
  }

  private end(built: boolean): void {
    if (this.over) return
    this.over = true
    this.settle(built)
  }
}
