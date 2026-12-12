/**
 * One place that voices a craft in a study: a lazily created AudioContext (made inside the
 * first click, so Safari and iPadOS allow it), the UFO bus, a wind bed for silence to take away,
 * the craft's sustained voice, its events and the beam.
 */
import { BeamVoice, CraftVoice, Silence, UfoBus, WorldBed, playEvent, voiceSeed, type UfoEvent, type VoiceFamily } from './voices'
import { ufoDopplerScale, ufoHumLevel, ufoSilenceDepth, ufoVolume } from './params'
import type { MaterialiseLook } from '../../world/ufo/motion/trajectories'

export class UfoSound {
  ctx?: AudioContext
  private bus?: UfoBus
  private bed?: WorldBed
  private silence?: Silence
  private voice?: CraftVoice
  private beamVoice?: BeamVoice
  private family: VoiceFamily = 'craft'
  private seed = 1
  private size = 10
  private bedOn = true
  enabled = false

  /** Call from a click. Creates the context the first time. */
  async enable(): Promise<void> {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' })
      this.bus = new UfoBus(this.ctx, this.ctx.destination)
      this.bed = new WorldBed(this.ctx, this.ctx.destination, 7)
      this.silence = new Silence(this.ctx, this.bed)
      this.beamVoice = new BeamVoice(this.ctx, this.bus.input, 3)
    }
    await this.ctx.resume()
    this.enabled = true
    this.bed!.setLevel(this.bedOn ? 1 : 0)
    this.rebuildVoice()
  }

  disable(): void {
    this.enabled = false
    if (this.ctx) void this.ctx.suspend()
  }

  setBed(on: boolean): void {
    this.bedOn = on
    this.bed?.setLevel(on ? 1 : 0)
  }

  /** The craft being voiced. Rebuilds the sustained voice only when something changed. */
  setCraft(family: VoiceFamily, seed: number, size: number): void {
    if (family === this.family && seed === this.seed && size === this.size && this.voice) return
    this.family = family; this.seed = seed; this.size = size
    if (this.enabled) this.rebuildVoice()
  }

  private rebuildVoice(): void {
    if (!this.ctx || !this.bus) return
    this.voice?.dispose()
    this.voice = this.family === 'silent' ? undefined : new CraftVoice(this.ctx, this.bus.input, this.family, voiceSeed(this.seed, this.family), this.size)
  }

  /**
   * Follow the craft: distance from the listener, speed away from it (negative closing),
   * presence, pan (-1 left, 1 right) and light level.
   */
  follow(distance: number, radialSpeed: number, presence: number, pan: number, lights: number): void {
    if (!this.enabled || !this.ctx) return
    this.bus!.setVolume(ufoVolume.value)
    this.voice?.update(distance, radialSpeed, presence, pan, lights, ufoHumLevel.value, ufoDopplerScale.value)
  }

  /** The world goes quiet (amount 0..1) over `attack` seconds. */
  hush(amount: number, attack = 3): void {
    if (this.enabled) this.silence?.hush(amount, ufoSilenceDepth.value, attack)
  }

  /** The world back in one step. */
  release(): void { if (this.enabled) this.silence?.release() }

  event(kind: UfoEvent, distance: number, look?: MaterialiseLook): number {
    if (!this.enabled || !this.ctx || !this.bus) return 0
    return playEvent(this.ctx, this.bus.input, kind, { seed: this.seed, family: this.family, look, distance, size: this.size, level: ufoVolume.value > 0 ? 1 : 0 })
  }

  beam(level: number, lift: number): void {
    if (this.enabled) this.beamVoice?.set(level, lift, ufoVolume.value)
  }

  /** A short readout for a meter: the bus as heard. */
  analyser(): AnalyserNode | undefined {
    if (!this.ctx || !this.bus) return undefined
    const a = new AnalyserNode(this.ctx, { fftSize: 1024 })
    this.bus.input.connect(a)
    return a
  }

  dispose(): void {
    this.voice?.dispose(); this.beamVoice?.dispose(); this.bed?.dispose(); this.bus?.dispose()
    if (this.ctx) setTimeout(() => void this.ctx!.close(), 450)
  }
}
