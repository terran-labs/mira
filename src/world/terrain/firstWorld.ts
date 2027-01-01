/**
 * The first world, built behind a lobby that is already in use (#866).
 *
 * Its ground is asked of the terrain worker as soon as the page knows which world to open. What
 * must run on the main thread after that is done in short pieces with a frame of the lobby
 * between them, so the lobby keeps moving. Once somebody is waiting to enter, the pieces grow and
 * the build finishes as fast as it can.
 *
 * A tap on another world, or a setting that reshapes this one, replaces the build: the worker's
 * request is ended, what was made is taken back, and the world that was asked for is built as the
 * first one. Nothing of a dropped build can reach the next: each has a request of its own.
 *
 * A page that starts play by itself (a reload into a saved world, ?autoplay=1) has nobody in its
 * lobby to keep it moving for. There the ground is made here, in one go once the renderer is up,
 * and the rest follows in pieces: driving 0.7 s sooner than with the worker's ground (Pixel 11 Pro,
 * 27 December 2026, medians of three: Alpine 13.9 s against 14.6 s). The page stands still for that
 * ground, 1.9 s there, so the loading veil stays until it is made (`standstill`).
 */
import type { Game } from '../../core/Game'
import { recordStartupPhase, startupTiming } from '../../core/diagnostics'
import { type SliceStep, nextFrame } from '../../core/sliced'
import { params, worldSeed } from '../../../shared/params'
import { type BootGround, type BootTerrain, startBootTerrain, terrainKey } from './bootTerrain'
import { TERRAIN_PARAM_IDS, currentTerrainSettings, hasMarsOceans } from './settings'

/** Main thread time a frame of the idle lobby gives to the world behind it, and what it gives once a player waits. */
const IDLE_BUDGET_MS = 10
// Leave room for the last indivisible step and the galaxy's next frame.
const FLIGHT_BUDGET_MS = 4
const WAITING_BUDGET_MS = 100
/** A setting may change many times in a row (a slider); wait for it to rest before starting again. */
const SETTLE_MS = 150
/** With the engine up, a worker that has not said one word in this long is not waited for. */
const FIRST_WORD_MS = 2000

/** Builds a world piece by piece. Closed early, it takes back what it had made. */
export type WorldSteps<T> = (game: Game, seed: number, ground?: BootGround) => Generator<SliceStep, T>

const keyNow = () => terrainKey(worldSeed.value, currentTerrainSettings())

interface Step { ms: number; part: string }

/** The part of the world a step just made, or the last one finished before it, from the startup phases `game.add` records. */
function partSince(phases: number): string {
  const all = startupTiming.phases
  for (let i = all.length - 1; i >= 0; i--) {
    const part = /^build until add \d+: (.*)$/.exec(all[i].name)?.[1]
    if (part) return i >= phases ? part : `after ${part}`
  }
  return 'ground'
}

/** After the lobby's own frame is on screen, not inside it. */
async function afterFrame(): Promise<void> {
  await nextFrame()
  await new Promise(resolve => setTimeout(resolve))
}

export class FirstWorld {
  private key = keyNow()
  private boot: BootTerrain | null
  /** Counts the builds begun; a build whose number has passed is dropped. */
  private turn = 0
  private waiting: boolean
  private flight?: Promise<boolean>
  private replacedAt?: number
  private stopSlice?: () => void
  private readonly onPage: boolean
  private built = false
  private settling?: ReturnType<typeof setTimeout>
  /** The world settings from before the first tap, for a tap that changes its mind. */
  private untapped?: ReturnType<typeof params.snapshot>
  private choosing = false
  private readonly unsubscribe = params.onChange((id, value) => {
    if (this.untapped && !this.choosing && id in this.untapped) this.untapped[id] = value
    if (this.choosing || !TERRAIN_PARAM_IDS.has(id)) return
    clearTimeout(this.settling)
    this.settling = setTimeout(() => this.follow(), SETTLE_MS)
  })

  /** On a page that makes its own ground: settled once that is done and the page can move again. */
  readonly standstill?: Promise<void>
  private moving?: () => void

  /**
   * `selfStart`: play starts by itself on this page, and nobody uses the lobby meanwhile.
   * `fetchGround`: start on the files of the ground the settings now describe (#926). Only for a world somebody waits to enter.
   */
  constructor(selfStart = false, private readonly fetchGround: () => void = () => {}) {
    this.waiting = selfStart
    // An invite changes the arrival, but needs the same roads as its host.
    this.onPage = selfStart && !hasMarsOceans(currentTerrainSettings())
    if (this.onPage) this.standstill = new Promise(resolve => { this.moving = resolve })
    this.boot = this.onPage ? null : startBootTerrain(worldSeed.value)
  }

  /** Somebody waits to enter: finish fast. */
  hurry(): void { this.waiting = true }

  /** Keep slices short until the last moving frame is on screen. */
  flyUntil(cover: Promise<boolean>): void {
    this.flight = cover
    void cover.then(() => { this.flight = undefined })
  }

  /**
   * A player asked to enter before the world was ready. `apply` sets what the world they chose
   * will be entered with, starting from the settings the page opened with.
   */
  choose(apply: () => void): void {
    this.hurry()
    if (this.built) return
    this.choosing = true
    try {
      this.untapped ??= params.snapshot('world')
      params.applySnapshot(this.untapped, 'preset')
      apply()
    } finally { this.choosing = false }
    this.follow(true)
    this.fetchGround()
  }

  /** A frame for the lobby between two parts of the start. None once somebody waits. */
  async gap(): Promise<void> {
    if (!this.waiting) await afterFrame()
  }

  /** Other work of the start, in pieces like the world's, and what it made. */
  async pieces<T>(job: Generator<SliceStep, T>): Promise<T | undefined> {
    return (await this.inPieces(job, this.turn))?.world
  }

  /**
   * Work for an idle lobby once the world stands, in pieces no larger than the world's own were.
   * `lobby` is asked before every piece: the work waits while the galaxy is held and ends at the tap.
   */
  async idle(job: Generator<SliceStep, unknown>, lobby: () => 'free' | 'held' | 'over'): Promise<void> {
    const start = performance.now()
    let pieces = 0, longest = 0, done = false
    try {
      while (!done) {
        await afterFrame()
        const time = lobby()
        if (time === 'over') break
        if (time === 'held') continue
        const from = performance.now()
        let spent = 0
        do {
          done = job.next().done === true
          spent = performance.now() - from
        } while (!done && spent < IDLE_BUDGET_MS)
        pieces++
        longest = Math.max(longest, spent)
      }
    } finally {
      job.return(undefined)
      recordStartupPhase('first step ahead of the tap', start, `${pieces} pieces, longest ${longest.toFixed(1)} ms, ${done ? 'finished' : 'stopped'}`)
    }
  }

  async build<T>(game: Game, steps: WorldSteps<T>): Promise<T> {
    const start = performance.now()
    let dropped = 0
    // Again for a lava world: only now has the device said how many textures it gives.
    if (this.waiting) this.fetchGround()
    try {
      for (;;) {
        this.follow()
        const turn = this.turn, boot = this.boot, waitStart = performance.now()
        const ground = await this.ground()
        // Generating a missing worker result on the page cannot be sliced.
        if (turn === this.turn && this.flight && !ground?.result) await this.flight
        // A setting changed while this ground was on its way: ask again, do not generate it here.
        this.follow()
        if (turn === this.turn) {
          const made = await this.inPieces(steps(game, worldSeed.value, ground), turn)
          if (made) {
            // Count only the request used by the finished world. A lobby tap can discard an earlier one.
            startupTiming.initialTerrainWaitStartMs = ground?.result ? waitStart : undefined
            startupTiming.initialTerrainReadyMs = ground?.result ? boot?.readyMs : undefined
            recordStartupPhase('first world behind the lobby', start,
              `${made.pieces} pieces, longest ${made.longest.toFixed(1)} ms, ${dropped} dropped; slowest steps: ${made.slowest.map(s => `${s.part} ${s.ms.toFixed(0)}`).join(', ')}`)
            return made.world
          }
        }
        if (this.replacedAt !== undefined) {
          recordStartupPhase('first preview cancelled', this.replacedAt)
          this.replacedAt = undefined
        }
        dropped++
      }
    } finally {
      this.built = true
      clearTimeout(this.settling)
      this.unsubscribe()
    }
  }

  /** Start again if the settings now describe another world than the one being built. */
  private follow(selected = false): void {
    clearTimeout(this.settling)
    const key = keyNow()
    if (this.built || key === this.key) return
    this.key = key
    this.turn++
    this.replacedAt ??= performance.now()
    this.stopSlice?.()
    if (this.onPage) return
    const worker = this.boot?.release()
    // Null: a worker cannot run on this page, and the next world must be told so too.
    if (this.boot && worker === null) this.boot = { ...this.boot, key, result: Promise.resolve(null) }
    else {
      const from = performance.now()
      this.boot = startBootTerrain(worldSeed.value, undefined, worker ?? undefined, selected)
      if (selected && this.boot) recordStartupPhase('first replacement requested', from)
    }
  }

  private async ground(): Promise<BootGround | undefined> {
    const boot = this.boot
    if (!boot) return undefined
    const silence = setTimeout(() => {
      if (boot.heard()) return
      console.warn('Terrain worker silent; generating the first world on the main thread.')
      boot.release()
    }, FIRST_WORD_MS)
    try {
      const result = await boot.result
      return { key: boot.key, worker: boot.worker, result, cover: this.flight }
    } finally { clearTimeout(silence) }
  }

  private async inPieces<T>(job: Generator<SliceStep, T>, turn: number): Promise<{ world: T; pieces: number; longest: number; slowest: Step[] } | undefined> {
    let pieces = 0, longest = 0
    const slowest: Step[] = []
    // Wake a job waiting for a frame or a module so it gives back the old
    // world's bodies immediately, even if the browser is withholding frames.
    const stopped = new Promise<void>(resolve => { this.stopSlice = resolve })
    try {
      for (;;) {
        await Promise.race([afterFrame(), stopped])
        if (turn !== this.turn) return undefined
        const start = performance.now(), budget = this.flight ? FLIGHT_BUDGET_MS : this.waiting ? WAITING_BUDGET_MS : IDLE_BUDGET_MS
        let spent: number
        pieces++
        do {
          const from = performance.now(), phases = startupTiming.phases.length
          const step = job.next()
          const now = performance.now()
          spent = now - start
          slowest.push({ ms: now - from, part: partSince(phases) })
          slowest.sort((a, b) => b.ms - a.ms)
          slowest.length = Math.min(slowest.length, 5)
          if (spent > longest) longest = spent
          // The ground is in the first step of every world (ProceduralTerrain.buildSteps).
          this.moving?.()
          if (step.done) return { world: step.value, pieces, longest, slowest }
          // A failed terrain worker can leave a world needing its own
          // planner. Resume on a fresh frame after it loads, if still wanted.
          if (step.value && step.value !== 'task') {
            await Promise.race([step.value, stopped])
            break
          }
        } while (turn === this.turn && spent < budget)
      }
    } finally {
      this.stopSlice = undefined
      // Does nothing to a finished build.
      job.return(undefined as T)
    }
  }
}
