/**
 * `bots.choreo` (issue 535): the thin, always-loaded face of bot choreography. The choreographer
 * itself (choreo.ts: validation, landmarks, formations, the cue runner) is loaded on the first
 * `play`, so filming costs players nothing at startup. Until then, and in every game that never
 * films, `fixedUpdate`, `stop` and `release` do nothing and `active` is false.
 */
import type { BotChoreographer, ChoreoHost, ChoreoTimeline } from './choreo'

export class ChoreoHandle {
  private impl: BotChoreographer | null = null
  private loading: Promise<BotChoreographer> | null = null

  constructor(private readonly host: ChoreoHost) {}

  /** The choreographer, loading it the first time. */
  private load(): Promise<BotChoreographer> {
    if (this.impl) return Promise.resolve(this.impl)
    return this.loading ??= import('./choreo').then(
      ({ BotChoreographer }) => {
        this.impl = new BotChoreographer(this.host)
        return this.impl
      },
      (err) => {
        this.loading = null
        throw err
      },
    )
  }

  /** Start a timeline (BotChoreographer.play), once the choreographer has loaded. */
  async play(timeline: ChoreoTimeline, options: { at?: number } = {}): Promise<{ end: number; cues: number; bots: number }> {
    return (await this.load()).play(timeline, options)
  }
  /** End the playing timeline; capture mode stays (BotChoreographer.stop). */
  stop(): void { this.impl?.stop() }
  /** Stop and leave capture mode (BotChoreographer.release). */
  release(): void { this.impl?.release() }
  /** One fixed step, before the brains drive. */
  fixedUpdate(dt: number): void { this.impl?.fixedUpdate(dt) }
  /** True while a timeline plays. */
  get active(): boolean { return this.impl?.active ?? false }
  /** Seconds into the playing timeline at the last step, or NaN. */
  get time(): number { return this.impl?.time ?? Number.NaN }
}
