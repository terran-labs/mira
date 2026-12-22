import type { EffectiveQuality, FrameMetrics, GraphicsLevel } from './quality'
import type { PerformanceBots, PerformanceLongFrames, PerformancePipelines, PerformancePoint, PerformanceRecommendation } from './performance'
import { thermalHeadroom, thermalStatus } from './thermal'

export const PERFORMANCE_POLICY = Object.freeze({ historyPoints: 120, windowMs: 1000, warmupMs: 5000, slowMs: 15000, slowRatio: 0.6, interruptedMs: 1000, maxWindowFrames: 2048 })
const SLOW_FRAME_SCALE = 1000 / PERFORMANCE_POLICY.slowRatio
export const RECOMMENDATION_IGNORE_KEY = 'mira.performance.ignore'
/**
 * Counts pipeline objects by identity from the renderer's own cache, read once per frame. A size
 * delta would miss a swap that releases and creates in the same frame, which is exactly how the
 * underwater fog defect behaved. The WeakSet holds no pipeline alive.
 */
export class PipelineCounter {
  private seen = new WeakSet<object>()
  private readonly result = { live: 0, fresh: 0 }
  created = 0
  /** Returns pipelines not seen before, or null when there is no cache to read. */
  scan(cache: { readonly size: number; values(): Iterable<object> } | null | undefined): { live: number; fresh: number } | null {
    if (!cache || typeof cache.values !== 'function') return null
    const seen = this.seen
    let fresh = 0
    for (const pipeline of cache.values()) if (!seen.has(pipeline)) { seen.add(pipeline); fresh++ }
    this.created += fresh
    this.result.live = cache.size
    this.result.fresh = fresh
    return this.result
  }
}
/** Bounded observation, never changes rendering. Decisions stay with QualityController. */
export class PerformanceHistory {
  private points: PerformancePoint[] = []
  private cachedHistory: readonly PerformancePoint[] | null = null
  private readonly frames = new Float64Array(PERFORMANCE_POLICY.maxWindowFrames)
  private frameCount = 0
  private elapsed = 0
  private physics = 0
  private draws = 0
  private triangles = 0
  private stalls = 0
  private clock = 0
  private warmup = 0
  private slow = 0
  private lastLevel = -1
  private lastRung = -1
  private lastAuto = false
  private lastTargetFps = -1
  private keyInit = false
  private pipelineWindow: number | null = null
  private over50 = 0
  private over1000 = 0
  private longFramesSnap: Readonly<PerformanceLongFrames> = Object.freeze({ over50: 0, over1000: 0 })
  private unpublished = 0
  private dirty = false
  /** null until a frame reports readable pipeline bookkeeping. */
  pipelines: Readonly<PerformancePipelines> | null = null
  get longFrames(): Readonly<PerformanceLongFrames> { return this.longFramesSnap }
  /**
   * Every frame, before eligibility: device readback counters that recommendation resets must not
   * touch. Returns true about once a second while they are changing, so listeners hear about
   * freezes in the menu, where no history point is produced.
   */
  observe(metrics: FrameMetrics & { intervalForeground?: boolean }, visible: boolean): boolean {
    const ms = metrics.frameMs
    if (typeof metrics.pipelinesLive === 'number' && Number.isFinite(metrics.pipelinesLive) && metrics.pipelinesLive >= 0
      && typeof metrics.pipelinesFresh === 'number' && Number.isFinite(metrics.pipelinesFresh) && metrics.pipelinesFresh >= 0) {
      if (!this.pipelines || metrics.pipelinesFresh > 0 || this.pipelines.live !== metrics.pipelinesLive) {
        const created = (this.pipelines?.created ?? 0) + metrics.pipelinesFresh
        this.dirty = true
        this.pipelines = Object.freeze({ live: metrics.pipelinesLive, created })
      }
      this.pipelineWindow = (this.pipelineWindow ?? 0) + metrics.pipelinesFresh
    }
    if (!visible || metrics.intervalForeground === false || !Number.isFinite(ms) || ms <= 0) return false
    if (ms > 50) {
      this.over50++
      if (ms > 1000) this.over1000++
      this.longFramesSnap = Object.freeze({ over50: this.over50, over1000: this.over1000 })
      this.dirty = true
    }
    this.unpublished += ms
    if (!this.dirty || this.unpublished < PERFORMANCE_POLICY.windowMs) return false
    this.unpublished = 0; this.dirty = false
    return true
  }
  ignored = false
  recommendation: Readonly<PerformanceRecommendation> | null = null
  latestThermalHeadroom: number | null = null
  get history(): readonly PerformancePoint[] {
    return this.cachedHistory ??= Object.freeze(this.points.slice())
  }
  resetEvidence() {
    this.frameCount = 0; this.elapsed = this.physics = this.draws = this.triangles = this.stalls = 0
    this.pipelineWindow = this.pipelines ? 0 : null
    this.warmup = this.slow = 0; this.recommendation = null
  }
  ignore() { this.ignored = true; this.resetEvidence() }
  sample(metrics: FrameMetrics & { intervalForeground?: boolean }, eligible: boolean, quality: EffectiveQuality, bots?: PerformanceBots | null | (() => PerformanceBots | null)): boolean {
    const ms = metrics.frameMs
    const freeze = ms > PERFORMANCE_POLICY.interruptedMs
    if (!eligible || metrics.intervalForeground === false || !Number.isFinite(ms) || ms <= 0 || (freeze && metrics.intervalForeground !== true)) {
      const changed = this.recommendation !== null
      this.resetEvidence(); return changed
    }
    if (!this.keyInit || quality.level !== this.lastLevel || quality.rung !== this.lastRung || quality.auto !== this.lastAuto || quality.targetFps !== this.lastTargetFps) {
      this.keyInit = true; this.lastLevel = quality.level; this.lastRung = quality.rung; this.lastAuto = quality.auto; this.lastTargetFps = quality.targetFps
      this.resetEvidence()
    }
    this.clock += ms
    // A pathological stream must not turn one window into an unbounded allocation.
    if (this.frameCount >= PERFORMANCE_POLICY.maxWindowFrames) { this.resetEvidence(); return false }
    this.frames[this.frameCount++] = ms; this.elapsed += ms
    this.physics += Number.isFinite(metrics.physicsMs) && metrics.physicsMs >= 0 ? metrics.physicsMs : 0
    this.draws += Number.isFinite(metrics.drawCalls) && metrics.drawCalls >= 0 ? metrics.drawCalls : 0
    this.triangles += Number.isFinite(metrics.triangles) && metrics.triangles >= 0 ? metrics.triangles : 0
    if (ms > 50) this.stalls++
    if (this.elapsed < PERFORMANCE_POLICY.windowMs) return false
    const n = this.frameCount, invN = 1 / n, sorted = this.frames.subarray(0, n).sort()
    const p50 = sorted[Math.min(n - 1, (n * 0.5) | 0)]
    const p90 = sorted[Math.min(n - 1, (n * 0.9) | 0)]
    const p95 = sorted[Math.min(n - 1, (n * 0.95) | 0)]
    const tStatus = thermalStatus()
    const tHeadroom = tStatus !== null ? thermalHeadroom() : NaN
    const validHeadroom = Number.isFinite(tHeadroom) ? tHeadroom : null
    this.latestThermalHeadroom = validHeadroom
    const point = Object.freeze({ timeMs: this.clock, frameMs: this.elapsed*invN, p50Ms: p50, p90Ms: p90, p95Ms: p95, physicsMs: this.physics*invN, drawCalls: this.draws*invN, triangles: this.triangles*invN, stalls: this.stalls, frames: n, pipelinesCreated: this.pipelineWindow, thermal: tStatus, thermalHeadroom: validHeadroom })
    this.points.push(point)
    if (this.points.length > PERFORMANCE_POLICY.historyPoints) this.points.shift()
    this.cachedHistory = null
    // A freeze closes the window and is its largest sample. Keep it in history,
    // but judge sustained pressure only from the other intervals in the window.
    const pressureMs = freeze ? this.elapsed - ms : this.elapsed
    const pressureFrames = freeze ? n - 1 : n
    this.warmup += pressureMs
    const fps = 1000/point.frameMs
    // Judge player-facing tier-drop offers by sustained median (p50) frame time (#553) so
    // devices cruising in the 40s-50s with occasional spikes are not nagged, while
    // QualityGovernor keeps scaling resolution silently via its own p90 test.
    const exhausted = !quality.auto || quality.rung === quality.rungs - 1
    if (pressureFrames > 0) {
      const slow = Number.isFinite(quality.targetFps) && quality.targetFps > 0
        && sorted[Math.floor(pressureFrames * 0.5)] > SLOW_FRAME_SCALE / quality.targetFps
      this.slow = exhausted && slow ? this.slow + pressureMs : 0
    }
    // Bots are part of the offer when they measurably cost frames: fewer bots, or a lower level
    // with the bots as they are. At the lowest level fewer bots is the only offer.
    const currentBots = typeof bots === 'function' ? bots() : bots
    const fewerBots = !!currentBots && currentBots.carried > 0 && currentBots.costly
    this.recommendation = !this.ignored && (quality.level > 0 || fewerBots) && this.warmup >= PERFORMANCE_POLICY.warmupMs && this.slow >= PERFORMANCE_POLICY.slowMs
      ? Object.freeze({ level: quality.level, targetLevel: Math.max(0, quality.level-1) as GraphicsLevel, observedFps: fps, bots: currentBots?.carried ?? 0, fewerBots }) : null
    this.frameCount = 0; this.elapsed = this.physics = this.draws = this.triangles = this.stalls = 0
    this.pipelineWindow = this.pipelines ? 0 : null
    this.unpublished = 0; this.dirty = false
    return true
  }
}
