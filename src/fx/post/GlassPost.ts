import { currentTint, glassShaderSelected, liquidFallbackTintFloor, onPaintedTint, presentLiquid, respectReducedTransparency } from '../../ui/glassMaterial'
import { BlurFade, glassBlur } from '../../ui/hudFrost'
import * as THREE from 'three/webgpu'
import { Fn, float, max, renderOutput, rtt, toneMappingExposure, uniform, uv, vec3, vec4 } from 'three/tsl'
import { acesToSrgbF16, enableF16, useShaderF16 } from '../../core/shaderF16'
import { defineParam, params } from '../../../shared/params'
import { registerCoveredComposite } from '../../core/coveredPipelines'
import { composeGlass } from '../../liquid-glass/compose'
import { composeFlatGlass } from '../../liquid-glass/composeFlat'
import { regularSettings as settings, regularOverrides } from './regularSettings'
import { regularTransfer } from '../../liquid-glass/regularTuning'
import { createGlassGaussian } from '../../liquid-glass/gaussian'
import { gameplayGlassSlots, GlassButton } from './GlassButton'
import { createLobbyGlass } from '../../liquid-glass/lobby'
import { installGalaxyGlass } from '../../ui/galaxy/glassAdapter'
import { GlassTiming } from './glassTiming'
import { ScrollFaces } from '../../liquid-glass/scrollFaces'
import './shader-surface.css'

type N = any // The post graph carries colour, texture and velocity nodes.
const EMPTY_PASSES: never[] = []
const c = 'client'
const glassThickness = defineParam({ id: 'glass.thickness', label: 'Glass thickness / radius', group: 'Clear lens', scope: c, default: 1.12, min: 0.05, max: 2, step: 0.01 })
const glassBevel = defineParam({ id: 'glass.bevel', label: 'Bevel width / radius', group: 'Clear lens', scope: c, default: 0.53, min: 0.05, max: 1, step: 0.01 })
const glassIndex = defineParam({ id: 'glass.index', label: 'Refractive index', group: 'Clear lens', scope: c, default: 1.5, min: 1.1, max: 2, step: 0.01 })
const glassDispersion = defineParam({ id: 'glass.dispersion', label: 'Blue to red index difference', group: 'Clear lens', scope: c, default: 0.025, min: 0, max: 0.12, step: 0.001 })

/** Loaded only by the two glass trials. All programs are built under covered entry. */
export class GlassPost {
  covered = false
  private pausedDraw?: () => void
  private frame = 0
  private wake = () => {
    if (!this.pausedDraw || this.frame || document.hidden) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!document.hidden) this.pausedDraw?.()
    })
  }

  setPausedDraw(draw?: () => void) {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.pausedDraw = draw
    this.wake()
  }

  readonly timing = new GlassTiming()
  private readonly savedScissor = new THREE.Vector4()
  private readonly rail = new ScrollFaces()
  private showing = false
  private drawPlain = false
  private graphReady = false
  private driving = false
  private enteredAt = 0
  private driveBlock = ''
  private lastReason = 'waiting for playable glass'
  private changedAt = 0
  private railActive = false
  private lastDrivePresent: boolean | null = null

  private clearRail() {
    if (!this.railActive) return
    this.railActive = false
    this.rail.clear()
  }

  private setDrivePresent(on: boolean) {
    if (this.lastDrivePresent === on) return
    this.lastDrivePresent = on
    presentLiquid('drive', on)
  }

  readonly driveFrame = (playing: boolean, eligible: boolean) => {
    const root = document.documentElement
    if (!playing) {
      this.timing.monitoring = false
      if (this.driving) {
        this.clearRail()
        this.setDrivePresent(false)
        delete root.dataset.driveGlass
        this.driveBlock = ''
        this.controls?.invalidate()
        // The lobby's glass shares these uniforms and always keeps its frost.
        this.settleBlur(true)
      }
      this.driving = false
      return
    }
    if (!this.driving) {
      presentLiquid('lobby', false)
      this.driving = true
      this.enteredAt = performance.now()
      this.lastReason = 'drive started'
      this.changedAt = 0
      this.settleBlur(this.wantsBlur)
    }
    if (!glassShaderSelected(this.isWebGPU())) {
      this.timing.monitoring = false
      if ('driveGlass' in root.dataset) {
        this.clearRail()
        delete root.dataset.driveGlass
      }
      return
    }
    this.driveBlock = this.controls?.reducedTransparency ? 'transparency preference' : ''
    this.timing.monitoring = eligible && this.graphReady && !this.driveBlock && !this.covered
    this.setDriveSurface(!this.driveBlock && this.graphReady)
  }

  private setDriveSurface(enabled: boolean) {
    const root = document.documentElement
    const state = enabled ? 'on' : 'shed'
    if (root.dataset.driveGlass !== state) {
      root.dataset.driveGlass = state
      this.controls?.invalidate()
    }
  }

  /** The level's gfx.glassBlur (#810). The merged-button lab pilot needs the blur, so it keeps it. */
  private get wantsBlur(): boolean { return glassBlur.value || !!this.controls?.pairSlots }

  private settleBlur(on: boolean) {
    this.blurFade.settle(on)
    this.applyBlur()
  }

  private applyBlur() {
    this.blurAmount.value = this.blurFade.amount
    this.updateTuning()
  }

  private record(showing: boolean, reason: string) {
    if (this.showing === showing && this.lastReason === reason) return
    this.showing = showing
    this.lastReason = reason
    this.changedAt = this.driving ? (performance.now() - this.enteredAt) / 1000 : 0
  }

  diagnosticLine(): string {
    const count = this.showing ? this.controls?.visibleCount ?? 0 : 0
    const blur = this.blurAmount.value > 0
    const cost = count && this.timing.ms !== null ? this.timing.ms.toFixed(2) + ' ms' : 'unavailable'
    const changes = [regularOverrides()]
    for (const p of [glassThickness, glassBevel, glassIndex, glassDispersion]) {
      if (p.value !== p.def.default) changes.push(p.def.id + '=' + p.value)
    }
    if (this.controls?.pressOnly) changes.push('glassMerge=zorb-brake-pressed')
    if (this.controls?.clearMaterial) changes.push('glassMaterial=clear')
    const overrides = changes.filter(Boolean).join(', ')
    return `Glass: ${this.showing ? 'on' : 'shed'} at ${this.changedAt.toFixed(1)} s (${this.lastReason}), ${count} visible surfaces` +
      (!this.showing ? '' : blur ? `, blur on, glass-only GPU time (two blur passes) ${cost}` : ', blur off (gfx.glassBlur), no blur passes drawn') + (overrides ? `\nGlass overrides: ${overrides}` : '')
  }

  private controls?: GlassButton
  private readonly material = uniform(new THREE.Vector4())
  private readonly sourcePerPoint = uniform(1)
  private readonly blurMipLevel = uniform(0)
  private lastPerPoint = NaN
  private readonly buffer = new THREE.Vector2()
  private renderer?: THREE.WebGPURenderer
  private isWebGPU(): boolean {
    return !this.renderer || Boolean((this.renderer.backend as { device?: unknown } | undefined)?.device)
  }

  private readonly tuning = {
    inkResponse: uniform(1), face: uniform(new THREE.Vector4()), panel: uniform(new THREE.Vector2()), edges: uniform(new THREE.Vector3()),
  }
  private readonly frost = uniform(1)
  /** Share of blur the composite shows; at 0 the two blur passes are not drawn (#810). */
  private readonly blurAmount = uniform(1)
  private readonly blurFade = new BlurFade()
  /** Frames the blur still draws, unseen, after the rail pass is made. Three marks the blur's materials
   *  for rebuild whenever a pass that reads them is built, and they settle over a few draws. Without
   *  this they would be built in view when a later change of level turns blur on. */
  private blurSettling = 0
  private lastRestore?: object
  private readonly unsubscribe: () => void
  private revision = 0
  private updateTuning = () => {
    // Without blur the Liquid face takes Flat's denser tint, as it does below Medium, so its labels
    // still read over a sharp scene.
    const tint = currentTint(), clearness = 1 - this.blurAmount.value
    const coverage = (tint + Math.max(0, liquidFallbackTintFloor() - tint) * clearness) * 0.01
    const cov4 = Math.min(1, coverage * 4)
    this.tuning.inkResponse.value = cov4
    const opacity = Math.max(0, (coverage - .25) * (4 / 3)) * .97
    const invOpacity = 1 - opacity
    const liftMix = opacity * (22 / 255)
    const transfer = regularTransfer(true, settings.tint.value * cov4, settings.brightness.value)
    transfer.quadratic *= invOpacity
    transfer.slope *= invOpacity
    transfer.panelSlope *= invOpacity
    transfer.lift = transfer.lift * invOpacity + liftMix
    transfer.panelLift = transfer.panelLift * invOpacity + liftMix
    this.tuning.face.value.set(transfer.quadratic, transfer.slope, transfer.lift, settings.saturation.value * invOpacity)
    this.tuning.panel.value.set(transfer.panelSlope, transfer.panelLift)
    this.tuning.edges.value.set(settings.rim.value, settings.hair.value, .405 * settings.lift.value)
    this.material.value.set(glassThickness.value, glassBevel.value, glassIndex.value, glassDispersion.value)
    this.frost.value = settings.frost.value / settings.frost.def.default
    const root = document.documentElement
    const growth = settings.growth.value
    if (growth) root.style.setProperty('--glass-extra-scale', String(1 + growth))
    else root.style.removeProperty('--glass-extra-scale')
    this.controls?.tune(growth)
    if (this.controls?.flatMode) this.controls.invalidate()
    this.revision++
    this.wake()
  }
  constructor(private readonly mode: string) {
    this.updateTuning()
    const stopSettings = params.onChange(id => { if (id.startsWith('glass.')) this.updateTuning(); else if (id === glassBlur.def.id) this.wake() })
    const stopTint = onPaintedTint(this.updateTuning)
    this.unsubscribe = () => { stopSettings(); stopTint() }
    if (mode === 'inline') installGalaxyGlass((gl, canvas) => createLobbyGlass(gl, canvas, {
      face: this.tuning.face.value, panel: this.tuning.panel.value, edges: this.tuning.edges.value,
      inkResponse: () => this.tuning.inkResponse.value, width: () => this.frost.value, growth: () => settings.growth.value,
      revision: () => this.revision, respectReducedTransparency,
    }))
  }

  build(out: N, color: N, renderer: THREE.WebGPURenderer, toneMap: THREE.ToneMapping, velocity: N,
    temporalNode: N, scenePass: N, disposables: { dispose?(): void }[], flatMode = false) {
    let blur: ReturnType<typeof createGlassGaussian> | undefined
    let resting: THREE.RenderPipeline | undefined
    this.renderer = renderer
    const search = new URLSearchParams(location.search)
    const first = !this.controls
    const glass = this.controls ??= new GlassButton(renderer.domElement, search.get('glassSet') === 'one' ? 1 : gameplayGlassSlots, this.wake)
    glass.flatMode = flatMode
    if (first) glass.tune(settings.growth.value)
    const finished: N = this.mode === 'target' ? rtt(out, null, null, { type: THREE.HalfFloatType, depthBuffer: false }) : null
    if (finished) disposables.push(finished)
    const original = finished ? finished.sample(uv()) : out
    const useF16Aces = toneMap === THREE.ACESFilmicToneMapping && renderer.outputColorSpace === THREE.SRGBColorSpace
    const toneMapRgb = (raw: N) => Fn((_: unknown[], builder: N) => {
      if (useF16Aces && useShaderF16(builder)) {
        enableF16(builder)
        return acesToSrgbF16({ rawIn: raw, exposure: toneMappingExposure }) as N
      }
      return renderOutput(vec4(raw, 1), toneMap, renderer.outputColorSpace).rgb
    })()
    // Reuse `color.rgb` (already sampled at uv() by PostChain's HDR stage) instead of issuing
    // a second full-res HDR textureSample at uv().
    const baseSceneRgb = color.rgb
    const sample = (at: N) => {
      if (finished) return finished.sample(at).rgb
      const display = (coord: N) => toneMapRgb(color.sample(coord).rgb)
      return original.rgb.add(display(at).sub(toneMapRgb(baseSceneRgb)))
    }
    // Under trial: generate lower levels of the source already used by the
    // composite, and sample those for frost without another full-size target.
    let filtered: ((coord: N, footprint: N) => N) | undefined
    const blurMode = search.get('glassBlur')
    let blurred: ((at: N) => N) | undefined
    if (blurMode !== 'direct') {
      const source = finished ?? color
      const useMips = !flatMode && blurMode === 'mip'
      const targetTexture = finished ? finished.value : temporalNode ? temporalNode.getTextureNode().value : scenePass.getTexture('output')
      if (targetTexture) {
        // Generating a full 10-level mipmap chain on the full-res rgba16float scene texture costs
        // ~9-10 extra blit render passes and ~3 ms/f on mobile WebGPU. Only generate mips when
        // ?glassBlur=mip explicitly selects mip-based frosting; the 0.25x 11-tap Gaussian blur
        // already frosts directly from level 0 cleanly.
        if (useMips) {
          targetTexture.generateMipmaps = true
          targetTexture.minFilter = THREE.LinearMipmapLinearFilter
        }
        const displaySample = (coord: N, footprint: N) => {
          const raw = useMips
            ? source.sample(coord).level(max(footprint.mul(this.sourcePerPoint), 1).log2()).rgb
            : source.sample(coord).level(0).rgb
          return finished ? raw : toneMapRgb(raw)
        }
        const blurSample = (coord: N) => {
          const raw = useMips
            ? source.sample(coord).level(this.blurMipLevel).rgb
            : source.sample(coord).level(0).rgb
          return finished ? raw : toneMapRgb(raw)
        }
        // In flatMode, blurred() is called strictly inside composeFlatGlass's per-surface
        // coverage hit branch: avoid .toVar() here so Three.js does not hoist a second ACES +
        // linear-to-sRGB conversion above the loop onto the 80-85% open driving viewport.
        const correction = finished
          ? vec3(0)
          : flatMode
            ? original.rgb.sub(toneMapRgb(baseSceneRgb))
            : original.rgb.sub(toneMapRgb(baseSceneRgb)).toVar()
        if (!useMips && (flatMode || !glass.clearMaterial)) {
          blur = createGlassGaussian(blurSample, glass.viewport, this.frost, {
            bounds: glass.bounds, boxes: glass.boxes, surfaceCount: glass.surfaceCount,
          })
          // Pre-size blur targets to the live viewport before covered warm-up so they do not
          // compile once at 1x1 during renderPlain and rebuild at quarter-res on the first frame.
          const initW = glass.viewport.value.x || (typeof window !== 'undefined' ? window.innerWidth : 0)
          const initH = glass.viewport.value.y || (typeof window !== 'undefined' ? window.innerHeight : 0)
          if (initW > 0 && initH > 0) blur.update(initW, initH, true)
          for (const pass of blur.passes) registerCoveredComposite(pass)
          const gaussian = blur
          blurred = at => gaussian.sample(at).add(correction)
          disposables.push(blur)
        }
        filtered = (coord, footprint) => displaySample(coord, footprint).add(correction)
      }
    }
    const pipelineFor = (output: N) => {
      const pass = new THREE.RenderPipeline(renderer, velocity ? output.context({ velocity }) : output)
      pass.outputColorTransform = false
      registerCoveredComposite(pass)
      disposables.push(pass)
      return pass
    }
    if (flatMode) {
      const pipeline = pipelineFor(composeFlatGlass(original, glass, blurred, blur && this.blurAmount))
      return { pipeline, resting: undefined, blur, getRestore: undefined, flatMode: true }
    }
    // The adapted exposure is read from the blur target, which holds an old frame while blur is off.
    const gaussian = blur
    const regular = glass.clearMaterial ? undefined : gaussian
      ? { ...this.tuning, frost: this.blurAmount, exposure: (at: N): N => gaussian.exposure(at).mul(this.blurAmount) }
      : { ...this.tuning, exposure: undefined }
    if (glass.pressOnly && glass.pairSlots && blurred) {
      const rest = composeGlass(original, sample, glass, this.material, filtered, blurred, false, regular)
      resting = new THREE.RenderPipeline(renderer, velocity ? rest.context({ velocity }) : rest)
      resting.outputColorTransform = false
      registerCoveredComposite(resting)
      disposables.push(resting)
    }
    const pipeline = pipelineFor(composeGlass(original, sample, glass, this.material, filtered, blurred, true, regular))
    // Scrollable card rails only appear when a sidebar drawer opens; build the restore pass lazily
    // on first native card instead of compiling duplicate 33-65 KB full-screen pipelines at cold entry.
    let restorePass: THREE.RenderPipeline | undefined
    const getRestore = () => restorePass ??= pipelineFor(composeGlass(original, sample, glass, this.material, filtered, blurred, true, regular, false))
    return { pipeline, resting, blur, getRestore, flatMode: false }
  }

  renderPlain(graph: ReturnType<GlassPost['build']>) {
    const controls = this.controls
    if (controls) {
      const b = controls.bounds.value
      const x = b.x, y = b.y, z = b.z, w = b.w
      b.set(1e6, 1e6, -1e6, -1e6)
      try { graph.pipeline.render() } finally { b.set(x, y, z, w) }
    } else {
      graph.pipeline.render()
    }
  }

  render(graph: ReturnType<GlassPost['build']>, plain: THREE.RenderPipeline, covered = this.covered) {
    const controls = this.controls!
    if (controls.flatMode !== graph.flatMode) {
      controls.flatMode = graph.flatMode
      controls.invalidate()
    }
    if (!this.graphReady && this.driving && !covered) {
      this.setDriveSurface(!this.driveBlock)
      this.settleBlur(this.wantsBlur) // Nothing of the shader's was on screen to fade from.
    }
    this.graphReady = true
    if (!covered && this.driving && this.driveBlock) {
      this.clearRail()
      this.setDrivePresent(false)
      if (!this.drawPlain) controls.hide()
      this.drawPlain = true
      this.record(false, this.driveBlock)
      if (graph.flatMode) this.renderPlain(graph)
      else plain.render()
      return
    }
    this.drawPlain = false
    const srcW = this.renderer!.getDrawingBufferSize(this.buffer).x
    controls.update()
    const view = controls.viewport.value
    const perPoint = srcW / Math.max(1, view.x)
    if (perPoint !== this.lastPerPoint) {
      this.lastPerPoint = perPoint
      this.sourcePerPoint.value = perPoint
      this.blurMipLevel.value = Math.log2(Math.max(2 * perPoint, 1))
    }
    if (!covered && this.driving && this.blurFade.step(this.wantsBlur, performance.now())) this.applyBlur()
    // Covered draws always run the blur, so its passes are built before a level that needs them.
    const settling = !covered && this.blurSettling > 0
    if (settling) this.blurSettling--
    const blurring = covered || (controls.hasSurface && (settling || this.blurAmount.value > 0))
    graph.blur?.update(view.x, view.y, blurring)
    if (covered) {
      graph.resting?.render()
    }
    if (!covered && !controls.hasSurface) {
      if (graph.flatMode) this.renderPlain(graph)
      else plain.render()
    } else {
      const direct = graph.resting && !controls.pairSlots?.value.z ? graph.resting : graph.pipeline
      if (covered) graph.pipeline.render()
      else this.timing.draw(this.renderer!, direct, blurring && graph.blur ? graph.blur.passes : EMPTY_PASSES)
    }
    if (!covered) {
      const on = controls.available
      if (on && !this.showing) {
        this.record(true, graph.flatMode ? 'Flat shader selected' : 'Liquid selected')
      } else if (!on) {
        this.record(false, controls.reducedTransparency ? 'transparency preference' : 'interface frost disabled')
      }
      controls.present()
      if (!graph.flatMode && on && controls.nativeCards.size && graph.getRestore) {
        const renderer = this.renderer!
        const restore = graph.getRestore()
        if (restore !== this.lastRestore) { this.lastRestore = restore; this.blurSettling = 4 }
        this.railActive = true
        this.rail.draw(renderer.domElement, controls.nativeCards, renderer.backend as unknown as {device?: GPUDevice; context?: GPUCanvasContext})
        // The native layer owns these card pixels. Restore only the world and fixed controls beneath it.
        renderer.getScissor(this.savedScissor)
        const previousTest = renderer.getScissorTest()
        const previousClear = renderer.autoClear
        renderer.setScissor(controls.nativeClip)
        renderer.setScissorTest(true)
        // A WebGPU attachment clear ignores the scissor and erases the whole world.
        renderer.autoClear = false
        try {
          restore.render()
        } finally {
          renderer.autoClear = previousClear
          renderer.setScissor(this.savedScissor)
          renderer.setScissorTest(previousTest)
        }
      } else this.clearRail()
      if (this.driving && !graph.flatMode) this.setDrivePresent(on)
      if (controls.animating || (this.driving && this.blurFade.fading)) this.wake()
    }
  }

  release(reason = 'post graph unavailable') {
    this.clearRail()
    this.timing.reset()
    this.setDrivePresent(false)
    if (this.graphReady) this.controls?.hide()
    this.graphReady = false
    if (this.driving && glassShaderSelected(this.isWebGPU())) this.setDriveSurface(false)
    else delete document.documentElement.dataset.driveGlass
    this.record(false, reason)
  }

  dispose() {
    this.clearRail()
    this.timing.reset()
    this.setDrivePresent(false)
    delete document.documentElement.dataset.driveGlass
    this.unsubscribe()
    document.documentElement.style.removeProperty('--glass-extra-scale')
    this.setPausedDraw()
    this.controls?.dispose()
    this.controls = undefined
    this.renderer = undefined
    this.lastRestore = undefined
  }
}
