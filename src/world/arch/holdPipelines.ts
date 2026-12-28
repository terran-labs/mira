/**
 * World arch (#993): the far world's graphics pipelines, built while the vehicle is held.
 *
 * A pipeline made at a draw is made on the GPU thread, one after another, and nothing is presented
 * until the last is done: `Game.requestStartupPipelines` records 22 s of it for a first frame on a
 * phone. A crossing's first real draw of the new world is that same draw, in play. So for the
 * length of the hold the main scene's requests are made as `CoveredPipelines` makes them at world
 * entry, with `createRenderPipelineAsync`: the browser builds them beside its GPU thread, in
 * parallel, and three leaves an object out of the picture until its own is ready. The far view
 * fills the screen meanwhile and its pipelines exist, so what is left out is not seen, and the
 * page keeps drawing.
 *
 * Unlike entry the world's draws are not held back here: the far view is drawn by one of them.
 *
 * `built` says when the vehicle can be let go: the ground is finished and two draws in a row
 * asked for nothing and waited for nothing. On a round world three culls nothing by the camera
 * (curve.ts), so those draws have asked for what stands behind the driver too.
 *
 * What an entry prepares although nobody can see it yet is asked for in the hold as well (`HiddenAsk`), but
 * not waited for (`aside`): it is built beside the frames that follow, and is there when it comes into sight.
 *
 * Some things are first drawn just after the arrival: a mushroom that was too far off, a geyser. A
 * pipeline made in the frame for one of those stopped the picture for a second (drive six, 24
 * December 2026). So for a little longer (`arrive`) whatever has never been drawn still comes in when
 * its pipeline is ready. What the player has already seen is never left out: it is drawn at once.
 */

/** Draws in a row, of the finished ground, that must ask for nothing. */
const QUIET_DRAWS = 2

interface Drawn {
  object: { isQuadMesh?: boolean } & object
  scene: object
  material?: { type?: string }
}
type Create = (this: HoldBackend, drawn: Drawn, promises: Promise<unknown>[] | null) => void
export interface HoldBackend {
  /** WebGPU. */
  device?: unknown
  /** WebGL 2 with KHR_parallel_shader_compile. */
  parallel?: unknown
  createRenderPipeline: Create
}

/** One crossing's requests, from the moment it is made until `stop`. */
export class HoldPipelines {
  /** Pipelines the main scene has asked for since the hold began. */
  asked = 0
  /** Set for one draw, after `beforeDraw`: names what that draw asks for and does not draw. Nobody waits for it. */
  aside: ((object: object) => boolean) | null = null
  /** Those pipelines: how many were asked for beside the frames, how many of them are still being built, and when the last was there (page time). For the tools. */
  readonly ahead = { asked: 0, waiting: 0, readyAt: 0 }
  private active = true
  private arrived = false
  /** Objects whose pipelines were asked for here. */
  private readonly met = new WeakSet<object>()
  private waiting = 0
  private askedAtLastDraw = 0
  private drewGround = false
  private quiet = 0
  private readonly create: Create
  private readonly wrapped: Create

  /**
   * `atOnce` names objects whose pipeline must not wait: what has to be on screen in every frame,
   * the far view's own opening and the driver's vehicle.
   */
  constructor(private readonly backend: HoldBackend, private readonly scene: object, atOnce: (object: object) => boolean) {
    this.create = backend.createRenderPipeline
    const hold = this
    this.wrapped = function (this: HoldBackend, drawn, promises) {
      // Full-screen passes and one-shot texture painters need their pixels in the same frame.
      const aside = hold.aside?.(drawn.object) === true
      const ours = hold.active && drawn.scene === hold.scene && drawn.object?.isQuadMesh !== true && (aside || !atOnce(drawn.object))
      if (!ours || (hold.arrived && hold.met.has(drawn.object))) return hold.create.call(this, drawn, promises)
      if (!aside) { hold.met.add(drawn.object); hold.asked++ }
      // On WebGL a wide line is replaced before its program links (`CoveredPipelines.run`).
      const waits = this.device ? true : !!this.parallel && drawn.material?.type !== 'Line2NodeMaterial'
      if (promises || !waits) return hold.create.call(this, drawn, promises)
      const requests: Promise<unknown>[] = []
      hold.create.call(this, drawn, requests)
      if (aside) {
        const { ahead } = hold, there = (): void => { ahead.waiting--; ahead.readyAt = performance.now() }
        // One that fails is built when it is first seen.
        for (const request of requests) { ahead.asked++; ahead.waiting++; request.then(there, there) }
        return
      }
      const done = (): void => { hold.waiting-- }
      for (const request of requests) { hold.waiting++; request.then(done, done) }
    }
    backend.createRenderPipeline = this.wrapped
  }

  /** Control returned: from here only what has never been drawn waits for its pipeline. */
  arrive(): void { this.arrived = true }

  /** True from `arrive` on: the world itself is on show, and only what was never in it can be left out. */
  get hasArrived(): boolean { return this.arrived }

  /** Everything is made in the frame again. What is still being built goes on by itself. */
  stop(): void {
    if (!this.active) return
    this.active = false
    // Something else may have wrapped it since: then ours stays in the chain and passes through.
    if (this.backend.createRenderPipeline === this.wrapped) this.backend.createRenderPipeline = this.create
  }

  /** Once before each draw of the world. `ground`: the far ground is finished. */
  beforeDraw(ground: boolean): void {
    this.aside = null
    if (!this.active) return
    // What the draw before this one asked for. It counts only if the ground was finished for it.
    const quiet = this.drewGround && this.asked === this.askedAtLastDraw && this.waiting === 0
    this.askedAtLastDraw = this.asked
    this.drewGround = ground
    this.quiet = ground && quiet ? this.quiet + 1 : 0
  }

  /** Something was changed that only the draws to come will ask for: those made so far prove nothing. */
  again(): void {
    this.drewGround = false
    this.quiet = 0
  }

  /** True once the finished far ground can be drawn with nothing left to build. */
  get built(): boolean { return this.waiting === 0 && this.quiet >= QUIET_DRAWS }
}
