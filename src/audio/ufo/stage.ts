/**
 * One place that voices a craft in a study: the UFO bus, a wind bed for silence to take away,
 * the craft's sustained voice, its events and the beam.
 *
 * Every study on the page shares one AudioContext, made inside the first click (Safari and
 * iPadOS allow nothing sooner) and closed with the last study. A study is heard only while it
 * is switched on, its card is on screen and the tab is visible; otherwise its voices fade out,
 * and when no study is heard the context is suspended. Inside the game's Forge portal the lab
 * tells the game when it is making sound (`mira-lab-audio`, as the lab's audio workbench does),
 * so the game can quieten its own.
 */
import { BeamVoice, CraftVoice, Silence, UfoBus, WorldBed, playEvent, voiceSeed, type UfoEvent, type VoiceFamily } from './voices'
import { ufoDopplerScale, ufoHumLevel, ufoSilenceDepth, ufoVolume } from './params'
import type { MaterialiseLook } from '../../world/ufo/motion/trajectories'

const page = { ctx: undefined as AudioContext | undefined, users: new Set<UfoSound>(), heard: false, portal: false }

/** Resume or suspend the page's context for whoever can be heard, and tell the portal. */
function refreshPage(): void {
  const heard = [...page.users].some(u => u.audible)
  if (page.ctx) void (heard ? page.ctx.resume() : page.ctx.suspend()).catch(() => {})
  if (heard !== page.heard) {
    page.heard = heard
    if (page.portal && typeof parent !== 'undefined' && parent !== window) parent.postMessage({ type: 'mira-lab-audio', active: heard }, location.origin)
  }
}

export class UfoSound {
  ctx?: AudioContext
  private bus?: UfoBus
  private bed?: WorldBed
  private silence?: Silence
  private voice?: CraftVoice
  private beamVoice?: BeamVoice
  private meter?: AnalyserNode
  private family: VoiceFamily = 'craft'
  private seed = 1
  private size = 10
  private bedOn = true
  private onScreen = true
  enabled = false

  constructor(portal = false) {
    page.portal ||= portal
    page.users.add(this)
  }

  /** Heard now: switched on, on screen, and the tab visible. */
  get audible(): boolean {
    return this.enabled && this.onScreen && (typeof document === 'undefined' || !document.hidden)
  }

  /** Follow whether `el` is on screen and whether the tab is visible. */
  watch(el: Element, signal: AbortSignal): void {
    const io = new IntersectionObserver(entries => {
      for (const e of entries) this.onScreen = e.isIntersecting
      this.applyAudible()
    })
    io.observe(el)
    const vis = () => this.applyAudible()
    document.addEventListener('visibilitychange', vis, { signal })
    signal.addEventListener('abort', () => io.disconnect(), { once: true })
  }

  /** Call from a click. Creates the page's context the first time. */
  async enable(): Promise<void> {
    page.ctx ??= new AudioContext({ latencyHint: 'interactive' })
    if (!this.ctx) {
      this.ctx = page.ctx
      this.bus = new UfoBus(this.ctx, this.ctx.destination)
      this.bed = new WorldBed(this.ctx, this.ctx.destination, 7)
      this.silence = new Silence(this.ctx, this.bed)
      this.beamVoice = new BeamVoice(this.ctx, this.bus.input, 3)
    }
    this.enabled = true
    this.rebuildVoice()
    this.applyAudible()
  }

  disable(): void {
    this.enabled = false
    this.applyAudible()
  }

  /** Fade this study in or out with whether it can be heard, then settle the page's context. */
  private applyAudible(): void {
    const on = this.audible
    this.bus?.setVolume(on ? ufoVolume.value : 0)
    this.bed?.setLevel(on && this.bedOn ? 1 : 0)
    refreshPage()
  }

  setBed(on: boolean): void {
    this.bedOn = on
    this.bed?.setLevel(on && this.audible ? 1 : 0)
  }

  /** The craft being voiced. A new size only retunes; a new family or seed rebuilds the voice. */
  setCraft(family: VoiceFamily, seed: number, size: number): void {
    const same = family === this.family && seed === this.seed
    this.family = family; this.seed = seed; this.size = size
    if (same && this.voice) { this.voice.setSize(size); return }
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
    if (!this.audible) return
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
    if (!this.audible || !this.ctx || !this.bus) return 0
    return playEvent(this.ctx, this.bus.input, kind, { seed: this.seed, family: this.family, look, distance, size: this.size, level: 1 })
  }

  beam(level: number, lift: number): void {
    if (this.audible) this.beamVoice?.set(level, lift, ufoVolume.value)
  }

  /** The bus as heard, for a meter. One per study, made on first ask, released with it. */
  analyser(): AnalyserNode | undefined {
    if (!this.ctx || !this.bus) return undefined
    if (!this.meter) {
      this.meter = new AnalyserNode(this.ctx, { fftSize: 1024 })
      this.bus.input.connect(this.meter)
    }
    return this.meter
  }

  dispose(): void {
    this.enabled = false
    this.meter?.disconnect()
    this.voice?.dispose(); this.beamVoice?.dispose(); this.bed?.dispose(); this.bus?.dispose()
    page.users.delete(this)
    refreshPage()
    if (!page.users.size && page.ctx) {
      const ctx = page.ctx
      page.ctx = undefined
      setTimeout(() => void ctx.close().catch(() => {}), 450)
    }
  }
}
