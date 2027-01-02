import { noticeIcon } from '../core/noticeAction'
import { settingWords } from './searchVocabulary'
import { downloadShot } from './screenshot'
import './performance-panel.css'
import { formatDecimal, formatInt } from './formatNumber'
import { Phase, phases, type FrameProfiler } from '../core/frameProfiler'
import { longFrames } from '../core/longFrames'
import { adaptiveTerrainDetail, autoTerrainDetail, params, terrainLodRadius } from '../../shared/params'
import { clipmapSpacing, terrainClipmap } from '../../shared/previewParams'
import { effectiveFrameCapHz, FRAME_CAP_CHOICES, frameCap, frameCapHz, presetFor, QUALITY, renderResolution, RENDER_RESOLUTION, topRatio, type QualitySource, type QualityState } from '../core/quality'
import type { PerformanceSnapshot, PerformanceSource } from '../core/performance'
import type { Inspector } from './inspector/Inspector'
import type { LazyInspector } from './inspector/lazyInspector'
import type { PropertyDef } from './inspector/model'

type InspectorHost = Inspector | LazyInspector
const SETTINGS_TITLE = 'Settings'
import { createSwitch, type Switch } from './inspector/switch'
import { resetButton, type ResetButton } from './resetControl'
import { recordBlankFrames } from '../core/blankFrames'
import { fpsMeter, meterSeries, traces } from './FpsMeter'
import { FIELD_SWITCHES, isOn, linkOf, linkWithSwitches, onFieldSwitches, pendingReload, reloadWithSwitches, setFieldSwitch } from '../core/fieldSwitches'
import { deviceGates } from '../core/deviceGates'
import { setLiveText } from './liveText'
import { thermalText } from '../core/thermal'
import { betaPreviewSummary, systemReportLines } from '../core/diagnosticSystem'
import { highResDistanceRow, terrainAdvancedRows } from './terrainDetailSettings'

const number = (value: number | undefined, digits = 1) => value !== undefined && Number.isFinite(value) ? formatDecimal(value, digits) : 'Unavailable'
/** Set hidden only when it differs (see showRecommendation). */
const hide = (element: HTMLElement, hidden: boolean) => { if (element.hidden !== hidden) element.hidden = hidden }

/** The level row and Auto drive these; they never appear as rows of their own. */
const LEVEL_IDS = ['gfx.quality', 'gfx.auto', 'gfx.level']
const qualityGlyph = (path: string) => `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`
/** Crisp centered minus / plus glyphs inside the integrated quality level bar. */
const STEP_GLYPH = (up: boolean) => qualityGlyph(up ? 'M3.5 8h9M8 3.5v9' : 'M3.5 8h9')
const KEEP_GLYPH = qualityGlyph('M3 8.5l3 3 7-7')
const SWITCH_GLYPH = qualityGlyph('M8 3.5v9m-4-4 4 4 4-4')

/** The drawing buffer for a window of CSS size width by height at a pixel ratio, as the renderer sizes it. */
export function renderSize(width: number, height: number, pixelRatio: number): [number, number] {
  if (!Number.isFinite(width + height + pixelRatio) || width <= 0 || height <= 0 || pixelRatio <= 0) return [0, 0]
  return [Math.floor(width * pixelRatio), Math.floor(height * pixelRatio)]
}

/**
 * The Performance card's status, as two lines: what a player needs (level, whether Auto quality
 * is on, the frame rate it aims for, and anything it is cutting right now), then the technical
 * figures (pixel ratio, post budget, whether the level is pinned).
 */
export function statusLines(s: { name: string; auto?: boolean; pinned?: boolean; easing?: string | null; pixelRatio?: number; post?: number; targetFps?: number }): [string, string] {
  const easing = s.easing === 'post' ? 'Post effects reduced automatically' : s.easing === 'resolution' ? 'Resolution reduced automatically' : s.easing === 'terrain' ? 'Terrain detail distance reduced automatically' : ''
  const main = [s.name, s.auto === undefined ? '' : `Auto quality ${s.auto ? 'on' : 'off'}`, s.targetFps && Number.isFinite(s.targetFps) && s.targetFps > 0 ? `aiming for ${formatInt(s.targetFps)} fps` : '', easing].filter(Boolean).join(' · ')
  const detail = [
    s.pixelRatio !== undefined ? `Pixel ratio ${number(s.pixelRatio, 2)}` : '',
    s.post !== undefined ? (Number.isFinite(s.post) ? `Post budget ${number(s.post * 100, 0)}%` : 'Post budget Unavailable') : '',
    s.pinned === undefined ? '' : s.pinned ? 'Level pinned: Auto keeps it' : 'Level not pinned',
    s.easing ? '' : 'Full resolution and post budget',
  ].filter(Boolean).join(' · ')
  return [main, detail]
}

/**
 * Quiet single-line status tucked below the quality bar: omits the level name when Auto is
 * unpinned (the hero bar right above already shows it) and keeps active easing concise.
 */
export function compactStatusLine(s: { name: string; auto?: boolean; pinned?: boolean; easing?: string | null; targetFps?: number }): string {
  const fps = s.targetFps && Number.isFinite(s.targetFps) && s.targetFps > 0 ? formatInt(s.targetFps) : ''
  const easing = s.easing === 'post' ? 'post trimmed' : s.easing === 'resolution' ? 'resolution scaled' : s.easing === 'terrain' ? 'terrain trimmed' : ''
  if (s.auto === false) return [s.name ? `Manual · ${s.name}` : 'Manual', fps ? `capped at ${fps} fps` : ''].filter(Boolean).join(' · ')
  const lead = s.pinned && s.name ? `Pinned at ${s.name}` : s.auto ? 'Auto' : s.name
  const pace = fps ? (easing ? `${fps} fps` : `aiming for ${fps} fps`) : ''
  return [lead, pace, easing].filter(Boolean).join(' · ')
}

/**
 * The Performance card: the quality level with steps either side, Auto, every preference the
 * level sets (each one fine-tunable, marked when changed and resettable), then diagnostics.
 * Presentation only: the quality source (game.quality) owns levels, Auto and overrides; the
 * performance source supplies samples and recommendations. Rows come from the inspector's own
 * builder, so they slide, toggle and edit exactly as every other row does.
 */
export class PerformancePanel {
  static readonly CARD = 'performance'
  /** The card body. Without an inspector it is built but not mounted (used by tests). */
  readonly element = document.createElement('div')
  readonly recommendation = document.createElement('aside')
  private source?: PerformanceSource
  private unsubscribe?: () => void
  private quality?: QualitySource
  private qualityUnsubscribe?: () => void
  private state?: QualityState
  private readonly abort = new AbortController()
  private snapshot?: PerformanceSnapshot
  private playing = false
  private captured = false
  private readonly recommendationSize?: ResizeObserver
  private wasVisible = false
  /** The "changed" mark beside each fine-tune row, by property id. */
  /** The fine-tune ids last laid out, to notice when one registers. */
  private shown?: string
  /** Which fine-tune folds were open, kept across rebuilds. */
  private readonly foldOpen = new Map<string, boolean>()
  private syncDistance?: () => void
  private readonly select: HTMLSelectElement
  private readonly capSelect: HTMLSelectElement
  private readonly capButtons: { hz: number; button: HTMLButtonElement }[]
  private readonly diagnostics: HTMLDetailsElement
  private readonly levelOfEl: HTMLElement
  private readonly downBtn: HTMLButtonElement
  private readonly upBtn: HTMLButtonElement
  private readonly resetAllBtn: HTMLButtonElement
  private readonly resRow: HTMLElement
  private readonly resAutoSwitch: Switch
  private readonly resManualEl: HTMLElement
  private readonly resolutionRange: HTMLInputElement
  private readonly resValueEl: HTMLElement
  private readonly resSizeEl: HTMLElement
  private lastManualResolution: number | null = null
  private readonly qualityEl: HTMLElement
  private readonly qualityDetailEl: HTMLElement
  private readonly fineHostEl: HTMLElement
  private readonly longFramesEl: HTMLElement
  private readonly frameLineEl: SVGPolylineElement
  private readonly thermalLineEl: SVGPolylineElement
  private readonly chartEl: SVGSVGElement
  private readonly historyEl: HTMLElement
  private readonly metricListEl: HTMLDListElement
  private readonly recoveryEl: HTMLElement
  private readonly reloadBtn: HTMLButtonElement
  private readonly copyStatusEl: HTMLElement
  private readonly copyTextEl: HTMLTextAreaElement
  private readonly recTextEl: HTMLElement
  private readonly recLowerBtn: HTMLButtonElement
  private readonly recLowerSpan: HTMLElement
  private readonly recIgnoreSpan: HTMLElement
  private readonly recUnlockEl: HTMLElement
  private readonly recButtons: HTMLButtonElement[]
  /** Auto quality: the standard switch, apart from the level stepper. */
  private readonly auto: Switch
  private readonly autoReset: ResetButton
  private readonly resolutionReset: ResetButton
  private readonly blankSwitch: Switch
  private readonly fpsSwitch: Switch
  private readonly metricRows = new Map<string, { value: HTMLElement; control?: Switch; index: number }>()
  private syncGraphSwitches(): void {
    for (const { control, index } of this.metricRows.values()) {
      if (!control) continue
      control.element.hidden = !fpsMeter.value
      control.set(!!(meterSeries.value & (1 << index)))
    }
  }
  private panelObserver?: IntersectionObserver
  private panelInView = false
  private syncingHiddenDiagnostics = false
  private blankCount: HTMLElement | null = null

  constructor(parent: HTMLElement, private readonly openRail: () => void, quality?: QualitySource, private readonly inspector?: InspectorHost, noticeStack?: HTMLElement, private readonly profiler?: FrameProfiler) {
    const signal = this.abort.signal
    this.element.className = 'performance-card'
    this.element.innerHTML = `<div class="performance-hero">
        <div class="wi-level" role="group" aria-label="Quality level">
          <button type="button" class="wi-step" data-quality="down" aria-label="Lower quality level" data-tip="Lower quality">${STEP_GLYPH(false)}</button>
          <div class="wi-level-pick"><select class="wi-level-select" aria-label="Quality level" disabled></select><small class="wi-level-of"></small></div>
          <button type="button" class="wi-step" data-quality="up" aria-label="Raise quality level" data-tip="Raise quality">${STEP_GLYPH(true)}</button>
        </div>
        <div class="performance-hero-meta">
          <p class="performance-quality" aria-live="polite"></p>
          <button type="button" data-quality="reset-all" data-resets-card disabled>Reset all to this level</button>
        </div>
      </div>
      <div class="performance-primary">
        <div class="wi-resolution" role="group" aria-label="Auto resolution">
          <div class="wi-res-manual" hidden>
            <div class="performance-res-head">
              <span class="wi-label">Manual resolution</span>
              <output class="wi-res-value"></output>
            </div>
            <input type="range" min="50" max="100" step="5" aria-label="Render resolution, percent of native" disabled>
          </div>
          <small class="wi-res-size"></small>
        </div>
        <div class="wi-framecap">
          <span class="wi-label">Frame rate cap</span>
          <div class="performance-cap-seg" role="group" aria-label="Frame rate cap">${FRAME_CAP_CHOICES.map(hz => `<button type="button" data-framecap="${hz}" aria-pressed="false">${hz > 0 ? hz : 'Max'}</button>`).join('')}</div>
          <select class="wi-framecap-select" aria-label="Frame rate cap">${FRAME_CAP_CHOICES.map(hz => `<option value="${hz}">${hz > 0 ? hz : 'Max'}</option>`).join('')}</select>
        </div>
      </div>
      <div class="wi-terrain-detail"></div>
      <div class="wi-fine"></div>
      <div class="wi-registry"></div>
      <details class="wi-group performance-diagnostics"><summary><span>Diagnostics</span><small></small></summary>
      <div class="performance-body">
      <p class="performance-quality-detail"></p>
      <svg class="performance-chart" viewBox="0 0 288 64" role="img" aria-label="Frame time history"><path d="M0 63H288"/><polyline class="performance-frame-line" fill="none"/><polyline class="performance-thermal-line" fill="none" stroke="rgba(255, 168, 92, 0.85)" stroke-width="1.25"/></svg>
      <p class="performance-history"></p><p class="performance-long-frames" style="user-select:text"></p><div class="performance-blank-frames"><small data-performance="blank-count"></small></div><details class="wi-group wi-subgroup performance-field-switches"><summary><span>Field switches</span><small></small></summary><div class="field-switch-rows"></div><div class="card-actions"><button type="button" class="panel-action" data-performance="copy-switch-link">Copy link with these switches</button><button type="button" class="panel-action" data-performance="reload-switches" hidden>Reload with these switches</button></div></details><div class="card-actions"><button type="button" class="panel-action" data-performance="copy-hitch">Copy Hitch Log</button><button type="button" class="panel-action" data-performance="download-hitch">Download Hitch JSON</button></div><div class="card-actions"><button type="button" class="panel-action" data-performance="copy-report">Copy diagnostics</button><button type="button" class="panel-action" data-performance="run-check">Run performance check</button><button type="button" class="panel-action" data-performance="report-bug">Report a bug</button></div>
      <span data-performance="copy-status" role="status"></span>
      <textarea data-performance="copy-text" aria-label="Diagnostics report" rows="8" readonly hidden></textarea><dl></dl><p class="performance-recovery" role="status"></p>
      <button type="button" class="panel-action" data-performance="reload" hidden>${noticeIcon('reload')}Reload to recover</button></div></details>`
    this.element.querySelector<HTMLElement>('.performance-hero')!.dataset.search = 'quality ' + settingWords('quality')
    this.element.querySelector<HTMLElement>('.performance-primary')!.dataset.search = settingWords('frame-cap') + ' ' + settingWords('resolution')
    this.select = this.element.querySelector('.wi-level-select')!
    this.diagnostics = this.element.querySelector('details')!
    this.levelOfEl = this.element.querySelector('.wi-level-of')!
    this.downBtn = this.element.querySelector<HTMLButtonElement>('[data-quality=down]')!
    this.upBtn = this.element.querySelector<HTMLButtonElement>('[data-quality=up]')!
    this.resetAllBtn = this.element.querySelector<HTMLButtonElement>('[data-quality=reset-all]')!
    this.resRow = this.element.querySelector<HTMLElement>('.wi-resolution')!
    this.resManualEl = this.resRow.querySelector<HTMLElement>('.wi-res-manual')!
    this.resolutionRange = this.resManualEl.querySelector<HTMLInputElement>('input')!
    this.resValueEl = this.resManualEl.querySelector<HTMLElement>('.wi-res-value')!
    this.resSizeEl = this.resRow.querySelector<HTMLElement>('.wi-res-size')!
    this.qualityEl = this.element.querySelector<HTMLElement>('.performance-quality')!
    this.qualityDetailEl = this.element.querySelector<HTMLElement>('.performance-quality-detail')!
    this.fineHostEl = this.element.querySelector<HTMLElement>('.wi-fine')!
    this.longFramesEl = this.element.querySelector<HTMLElement>('.performance-long-frames')!
    this.frameLineEl = this.element.querySelector<SVGPolylineElement>('.performance-frame-line')!
    this.thermalLineEl = this.element.querySelector<SVGPolylineElement>('.performance-thermal-line')!
    this.chartEl = this.element.querySelector<SVGSVGElement>('.performance-chart')!
    this.historyEl = this.element.querySelector<HTMLElement>('.performance-history')!
    this.metricListEl = this.element.querySelector<HTMLDListElement>('dl')!
    this.recoveryEl = this.element.querySelector<HTMLElement>('.performance-recovery')!
    this.reloadBtn = this.element.querySelector<HTMLButtonElement>('[data-performance=reload]')!
    this.copyStatusEl = this.element.querySelector<HTMLElement>('[data-performance=copy-status]')!
    this.copyTextEl = this.element.querySelector<HTMLTextAreaElement>('[data-performance=copy-text]')!
    if (typeof IntersectionObserver !== 'undefined') {
      this.panelObserver = new IntersectionObserver(([entry]) => {
        this.setPanelInView(entry.isIntersecting)
      })
      this.panelObserver.observe(this.element)
    }
    this.recommendation.className = 'performance-recommendation liquid-glass'; this.recommendation.hidden = true
    this.recommendation.setAttribute('role', 'status')
    this.recommendation.innerHTML = `<p></p>
      <div class="performance-offer-actions">
        <button type="button" class="panel-action" data-performance="ignore">${KEEP_GLYPH}<span>Ignore</span></button>
        <button type="button" class="panel-action" data-performance="bots" hidden>${qualityGlyph('M3 8h10')}<span>Fewer bots</span></button>
        <button type="button" class="panel-action" data-performance="lower">${SWITCH_GLYPH}<span>Lower level</span></button>
      </div>
      <small class="performance-unlock" hidden>Esc for options</small>`
    this.recTextEl = this.recommendation.querySelector<HTMLElement>('p')!
    this.recLowerBtn = this.recommendation.querySelector<HTMLButtonElement>('[data-performance=lower]')!
    this.recLowerSpan = this.recLowerBtn.querySelector<HTMLElement>('span')!
    this.recIgnoreSpan = this.recommendation.querySelector<HTMLElement>('[data-performance=ignore] span')!
    this.recUnlockEl = this.recommendation.querySelector<HTMLElement>('.performance-unlock')!
    this.recButtons = Array.from(this.recommendation.querySelectorAll<HTMLButtonElement>('button'))
    ;(noticeStack ?? parent).append(this.recommendation)
    if (noticeStack) {
      this.recommendationSize = new ResizeObserver(([entry]) => {
        const height = entry.borderBoxSize[0]?.blockSize ?? noticeStack.offsetHeight
        // Only the play inspector needs the available height. When the entry
        // notice leaves, avoid invalidating the shell and every HUD layer.
        inspector?.element.style.setProperty('--notice-stack-height', height + 'px')
      })
      this.recommendationSize.observe(noticeStack)
    }
    this.select.addEventListener('change', () => this.quality?.setLevel(Number(this.select.value)), { signal })
    // The frame-rate cap (gfx.frameCap): 30, 60, 90 or the display's maximum. The controller paces the loop and retargets the governor.
    this.capSelect = this.element.querySelector<HTMLSelectElement>('.wi-framecap-select')!
    this.capButtons = Array.from(this.element.querySelectorAll<HTMLButtonElement>('.performance-cap-seg > button'), button => ({
      hz: Number(button.dataset.framecap),
      button,
    }))
    const applyFrameCap = (hz: number) => {
      params.set(frameCap.def.id, hz, 'local')
      this.syncFrameCap(hz)
    }
    this.syncFrameCap(frameCapHz())
    this.capSelect.addEventListener('change', () => applyFrameCap(Number(this.capSelect.value)), { signal })
    for (const { hz, button } of this.capButtons) {
      button.addEventListener('click', () => applyFrameCap(hz), { signal })
    }
    const offCap = params.onChange(id => { if (id === frameCap.def.id) this.syncFrameCap(frameCapHz()) })
    signal.addEventListener('abort', offCap, { once: true })
    this.auto = createSwitch('Auto quality', { className: 'wi-auto', signal, onChange: on => this.quality?.setAuto(on) })
    this.auto.input.disabled = true
    this.resAutoSwitch = createSwitch('Auto resolution', {
      className: 'wi-res-auto-switch',
      signal,
      onChange: on => {
        if (on) {
          this.quality?.setResolution?.(null)
          return
        }
        const dpr = this.state?.devicePixelRatio && Number.isFinite(this.state.devicePixelRatio) && this.state.devicePixelRatio > 0 ? this.state.devicePixelRatio : 1
        const currentRatio = this.state?.pixelRatio && Number.isFinite(this.state.pixelRatio) && this.state.pixelRatio > 0 ? this.state.pixelRatio : dpr
        const fallback = this.lastManualResolution ?? renderResolution(currentRatio / dpr) ?? 1
        this.quality?.setResolution?.(fallback)
      },
    })
    this.resAutoSwitch.input.disabled = true
    this.resAutoSwitch.set(true)
    this.resRow.prepend(this.resAutoSwitch.element)
    // Rotating or resizing can change the buffer dimensions without changing the quality rung.
    window.addEventListener('resize', () => {
      if (this.cardVisible) this.renderResolution()
      else this.qualityDirty = true
    }, { signal })
    // Record blank frames: a 16 by 8 copy of each drawn frame, for black flashes (core/blankFrames.ts).
    this.blankSwitch = createSwitch('Record blank frames', { className: 'wi-blank-frames', signal, onChange: on => { params.set(recordBlankFrames.def.id, on); this.renderBlankFrames() } })
    this.blankSwitch.set(recordBlankFrames.value)
    const blankRow = this.element.querySelector<HTMLElement>('.performance-blank-frames')!
    blankRow.prepend(this.blankSwitch.element)
    // The frame rate meter in the lower right corner (FpsMeter.ts), shown over everything.
    this.fpsSwitch = createSwitch('Frame rate meter', { className: 'wi-fps-meter', signal, onChange: on => params.set(fpsMeter.def.id, on) })
    this.fpsSwitch.set(!!fpsMeter.value)
    blankRow.before(this.fpsSwitch.element)
    const offFps = params.onChange(id => { if (id === fpsMeter.def.id) this.fpsSwitch.set(!!fpsMeter.value); if (id === fpsMeter.def.id || id === meterSeries.def.id) this.syncGraphSwitches() })
    signal.addEventListener('abort', offFps, { once: true })
    const offTerrain = params.onChange(id => {
      if (id === adaptiveTerrainDetail.def.id || id === terrainClipmap.def.id) this.regroup()
      if (id === terrainLodRadius.def.id || id === clipmapSpacing.def.id) this.syncDistance?.()
    })
    signal.addEventListener('abort', offTerrain, { once: true })
    this.blankCount = blankRow.querySelector<HTMLElement>('[data-performance=blank-count]')
    const offBlank = params.onChange(id => { if (id === recordBlankFrames.def.id) { this.blankSwitch.set(recordBlankFrames.value); this.renderBlankFrames() } })
    signal.addEventListener('abort', offBlank, { once: true })
    this.renderBlankFrames()
    this.buildFieldSwitches(signal)
    this.element.querySelector('.performance-primary')!.prepend(this.auto.element)
    // Auto quality and render resolution are built here, not by the row builder, so they take
    // the shared reset themselves (resetControl.ts): both default to Auto.
    this.autoReset = resetButton(() => this.quality?.setAuto(true))
    this.auto.element.classList.add('has-reset'); this.auto.element.append(this.autoReset.element)
    this.resolutionReset = resetButton(() => this.quality?.setResolution?.(null))
    this.resAutoSwitch.element.classList.add('has-reset'); this.resAutoSwitch.element.append(this.resolutionReset.element)
    // Manual resolution slider (shown only when Auto resolution is off): dragging previews, release applies.
    const range = this.resolutionRange
    range.addEventListener('input', () => this.renderResolution(Number(range.value) / 100), { signal })
    range.addEventListener('change', () => this.quality?.setResolution?.(Number(range.value) / 100), { signal })
    this.downBtn.addEventListener('click', () => this.quality?.stepDown(), { signal })
    this.upBtn.addEventListener('click', () => this.quality?.stepUp(), { signal })
    this.resetAllBtn.addEventListener('click', () => this.quality?.clearOverrides(), { signal })
    // Diagnostics sample only while their fold is open. The fold is the player's: whatever they
    // set, the source is told, even before its first snapshot has arrived.
    this.diagnostics.addEventListener('toggle', () => {
      if (this.profiler) this.profiler.panel = this.panelInView && this.diagnostics.open
      if (this.diagnostics.open) { this.flushPending(); this.renderBlankFrames() }
      if (this.diagnostics.open !== (this.snapshot?.visible ?? false)) this.source?.setDiagnosticsVisible(this.diagnostics.open)
    }, { signal })
    this.recommendation.querySelector('[data-performance=ignore]')!.addEventListener('click', () => this.source?.ignoreRecommendation(), { signal })
    this.recLowerBtn.addEventListener('click', () => this.source?.lowerRecommendedTier(), { signal })
    this.recommendation.querySelector('[data-performance=bots]')!.addEventListener('click', () => this.source?.fewerRecommendedBots?.(), { signal })
    this.reloadBtn.addEventListener('click', () => location.reload(), { signal })
    // Report a bug (src/ui/report): Shell pauses, then opens the sheet with a picture and this report.
    this.element.querySelector('[data-performance=report-bug]')!.addEventListener('click', () => this.element.dispatchEvent(new CustomEvent('mira:report-bug', { bubbles: true })), { signal })
    const copy = async (report: string | undefined, success: string) => {
      const status = this.copyStatusEl
      const fallback = this.copyTextEl
      fallback.hidden = true
      if (!report) { status.textContent = 'Diagnostics are initializing.'; return }
      try {
        await navigator.clipboard.writeText(report)
        status.textContent = success
      } catch {
        fallback.value = report
        fallback.hidden = false
        fallback.focus()
        fallback.select()
        status.textContent = 'Select and copy the report below.'
      }
    }
    this.element.querySelector('[data-performance=copy-report]')!.addEventListener('click', () =>
      void copy(this.source?.diagnosticReport?.() ?? ['Mira diagnostics v2', ...systemReportLines(null)].join('\n'), 'Diagnostics copied.'), { signal })
    const hitchContext = () => [
      ...systemReportLines(this.source?.getPerformanceSnapshot() ?? null).filter(line =>
        /^(Version|Freeze build ID|Source commit|Renderer|Graphics quality|Screen):/.test(line)),
      `Viewport: ${window.innerWidth} × ${window.innerHeight} CSS px`,
      `Hitch trace: ${longFrames.tracing ? 'on' : 'off'}`,
    ]
    this.element.querySelector('[data-performance=copy-hitch]')!.addEventListener('click', () =>
      void copy([...hitchContext(), ...longFrames.playReportLines()].join('\n'), 'Hitch log copied.'), { signal })
    this.element.querySelector('[data-performance=download-hitch]')!.addEventListener('click', () => {
      const json = JSON.stringify({ ...longFrames.hitchReport(), context: hitchContext() }, null, 2)
      downloadShot(new Blob([json], { type: 'application/json' }), 'mira-hitches.json')
      this.copyTextEl.hidden = true
      this.copyStatusEl.textContent = 'Hitch log download started.'
    }, { signal })
    const check = this.element.querySelector<HTMLButtonElement>('[data-performance=run-check]')!
    check.addEventListener('click', async () => {
      if (!this.source?.runPerformanceCheck || check.disabled) return
      check.disabled = true
      const status = this.copyStatusEl
      const field = this.copyTextEl
      field.hidden = true
      status.textContent = 'Starting performance check…'
      const result = this.source.runPerformanceCheck(signal)
      try {
        // WebKit requires the clipboard request in this tap, even when its text arrives later.
        let copied: Promise<boolean> = Promise.resolve(false)
        if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
          const blob = result.then(text => new Blob([text], { type: 'text/plain' }))
          void blob.catch(() => {})
          try { copied = navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]).then(() => true, () => false) } catch { /* Show selectable text. */ }
        }
        const text = await result
        if (await copied) status.textContent = 'Copied'
        else {
          field.value = text; field.hidden = false; field.focus(); field.select()
          status.textContent = 'Select and copy the performance report below.'
        }
      } catch (error) { status.textContent = error instanceof Error ? error.message : 'Performance check interrupted.' }
      finally { check.disabled = false }
    }, { signal })
    if (quality) this.configureQuality(quality)
    inspector?.addCard(PerformancePanel.CARD, SETTINGS_TITLE, this.element, () => this.state ? `${this.state.name} · Auto ${this.state.auto ? 'on' : 'off'}${this.snapshot?.recommendation ? ' · Running slow' : ''}` : '',
      { after: 'world', owns: () => this.owned(), fill: () => this.fill(), onOpen: () => this.flushPending() })
  }

  private qualityDirty = false
  private snapshotDirty = false
  private get cardVisible(): boolean {
    // Search Mira can temporarily host these controls while Settings is detached.
    if (!this.element.isConnected && (this.select.isConnected || this.capSelect.isConnected || this.resRow.isConnected)) return true
    return this.inspector ? this.inspector.open && !this.element.hidden && this.element.isConnected : !this.element.hidden
  }

  /** Sync profiler and diagnostics visibility when the Settings card enters or leaves view. */
  private setPanelInView(inView: boolean): void {
    const wasInView = this.panelInView
    this.panelInView = inView
    if (this.profiler) this.profiler.panel = inView && this.diagnostics.open
    if (inView) {
      this.flushPending()
      if (this.diagnostics.open && !(this.snapshot?.visible ?? false)) {
        this.syncingHiddenDiagnostics = true
        try { this.source?.setDiagnosticsVisible(true) }
        finally { this.syncingHiddenDiagnostics = false }
      }
      return
    }
    if (wasInView && (this.diagnostics.open || this.snapshot?.visible)) {
      // Closing or collapsing Settings while Diagnostics is open stops background sampling
      // (quality diagnostics + GlassTiming GPU timestamp readbacks) and keeps F3 in sync.
      this.syncingHiddenDiagnostics = true
      try {
        if (this.snapshot?.visible ?? true) this.source?.setDiagnosticsVisible(false)
      } finally {
        this.syncingHiddenDiagnostics = false
      }
    }
  }

  /** Flush any deferred quality/snapshot DOM updates once the panel becomes visible. */
  flush(): void { this.flushPending() }

  private flushPending(): void {
    if (!this.cardVisible) return
    if (this.qualityDirty && this.state) {
      this.qualityDirty = false
      this.renderQualityDom(this.state)
    }
    if (this.snapshotDirty && this.snapshot) {
      this.snapshotDirty = false
      this.renderSnapshotDom(this.snapshot)
    }
  }

  /** Bind the level controls to the quality controller. Replaces any earlier binding. */
  configureQuality(quality: QualitySource): void {
    this.qualityUnsubscribe?.(); this.quality = quality
    this.select.replaceChildren(...quality.qualityLevels.map(level => { const option = document.createElement('option'); option.value = String(level.index); option.textContent = level.name; return option }))
    this.select.disabled = false; this.auto.input.disabled = false
    const settable = !!quality.setResolution
    this.resolutionRange.disabled = !settable; this.resAutoSwitch.input.disabled = !settable
    this.resRow.hidden = !settable
    this.qualityUnsubscribe = quality.subscribeQuality(state => this.renderQuality(state))
    this.regroup()
  }
  /** The set of owned rows changed: rebuild the inspector so they leave or rejoin other cards. */
  private regroup(): void { if (this.mounted) this.inspector!.rebuild() }
  private get mounted(): boolean { return !!this.inspector && this.element.parentElement?.dataset.section === PerformancePanel.CARD }

  configure(source: PerformanceSource): void {
    this.unsubscribe?.(); this.source = source
    this.unsubscribe = source.subscribePerformance(snapshot => this.render(snapshot))
  }

  /** Called from Shell's existing update, only to gate presentation. No sampling or timing. */
  setContext(playing: boolean, captured: boolean): void {
    if (playing === this.playing && captured === this.captured) return
    this.playing = playing; this.captured = captured; this.showRecommendation()
  }

  /** Every property the level sets that is registered, in the level's display order. */
  private fineIds(): string[] {
    const state = this.state ?? this.quality?.getQualityState()
    // An id the registry has not seen yet has no preset value: skip it rather than show it empty.
    return state ? state.presetIds.filter(id => id in state.preset && params.get(id)) : []
  }
  private owned(): readonly string[] {
    return this.quality ? [...LEVEL_IDS, ...this.fineIds(), autoTerrainDetail.def.id, ...terrainAdvancedRows.filter(row => row.param !== clipmapSpacing).map(row => row.param.def.id)] : []
  }

  private fineRow(def: PropertyDef, options: { stops?: readonly number[]; formatStop?: (value: number) => string } = {}): HTMLElement {
    const row = this.inspector!.row(def, { ...options, reset: def.id in (this.state?.preset ?? {}) ? {
      value: () => this.state && def.id in this.state.overrides ? presetFor(this.state.level)[def.id] ?? def.default : undefined,
      apply: () => this.quality?.clearOverride(def.id),
    } : undefined })
    row.classList.add('is-fine')
    return row
  }

  /** Build the fine-tune rows, one fold per group, with the inspector's own row builder. */
  private fill(): void {
    const host = this.fineHostEl, terrain = this.element.querySelector('.wi-terrain-detail')!, inspector = this.inspector
    for (const fold of this.element.querySelectorAll<HTMLDetailsElement>('.wi-fine details, .wi-terrain-detail details')) this.foldOpen.set(fold.dataset.group!, fold.open)
    host.replaceChildren()
    terrain.replaceChildren()
    this.syncDistance = undefined
    if (!inspector || !this.mounted) return
    const adaptive = adaptiveTerrainDetail.value && terrainClipmap.value
    if (adaptive) {
      const distance = highResDistanceRow()
      this.syncDistance = distance.sync
      const auto = this.fineRow(autoTerrainDetail.def)
      auto.dataset.search = 'auto terrain detail distance'
      const name = 'Advanced LOD'
      const advanced = inspector.fold(name, terrainAdvancedRows.length + 2, this.foldOpen.get(name) ?? false)
      advanced.append(distance.row, auto)
      for (const { param, label, ...options } of terrainAdvancedRows) advanced.append(this.fineRow({ ...param.def, label }, options))
      terrain.append(advanced)
    }
    const groups = new Map<string, PropertyDef[]>()
    for (const id of this.fineIds()) {
      if (id === autoTerrainDetail.def.id || terrainAdvancedRows.some(row => row.param.def.id === id && (adaptive || row.param !== clipmapSpacing))) continue
      const def = params.get(id)!.def as PropertyDef
      groups.set(def.group, [...groups.get(def.group) ?? [], def])
    }
    let first = true
    for (const [name, defs] of groups) {
      // A group Settings already has a section for (Graphics, Post, Light) takes the level's rows
      // at its top, so its heading shows once; the rest (the level's Water, Terrain and Lava
      // detail, whose sections are World's) keep a fold of their own here.
      const shared = inspector.sectionFold(PerformancePanel.CARD, name)
      const fold = shared ?? document.createElement('details')
      let at: Element | null = null
      if (shared) {
        const small = shared.querySelector(':scope > summary > small'); if (small) small.textContent = String(Number(small.textContent) + defs.length)
        at = shared.querySelector(':scope > summary')
        if (first && !this.foldOpen.has(name)) { shared.open = true; this.foldOpen.set(name, true) }
      } else {
        fold.className = 'wi-group'; fold.dataset.group = name; fold.open = this.foldOpen.get(name) ?? first
        const summary = document.createElement('summary'); summary.innerHTML = '<span></span><small></small>'
        summary.querySelector('span')!.textContent = name; summary.querySelector('small')!.textContent = String(defs.length)
        fold.append(summary)
      }
      first = false
      for (const def of defs) {
        // The row's shared reset (resetControl.ts) shows once the player sets this by hand, and
        // puts the level's own value back, not the registry's.
        const row = this.fineRow(def)
        if (at) { at.after(row); at = row } else fold.append(row)
      }
      if (!shared) host.append(fold)
    }
    inspector.refreshResets()
    this.flushPending()
  }

  private renderQuality(state: QualityState): void {
    // One that waits for a crossing to end (#993) is shown at once.
    if (state.picked != null) state = { ...state, level: state.picked, name: this.levelName(state.picked) }
    this.state = state
    if (!this.cardVisible) { this.qualityDirty = true; return }
    this.qualityDirty = false
    this.renderQualityDom(state)
  }

  private syncFrameCap(hz: number): void {
    if (document.activeElement !== this.capSelect) this.capSelect.value = String(hz)
    if (!this.capButtons) return
    for (const { hz: choice, button } of this.capButtons) {
      const on = choice === hz
      button.classList.toggle('is-on', on)
      button.setAttribute('aria-pressed', String(on))
    }
  }

  private renderQualityDom(state: QualityState): void {
    const levels = this.quality?.qualityLevels ?? [], first = levels[0]?.index ?? 0, last = levels.at(-1)?.index ?? 0
    const position = levels.findIndex(level => level.index === state.level)
    if (document.activeElement !== this.select) this.select.value = String(state.level)
    this.syncFrameCap(state.frameCap)
    this.levelOfEl.textContent = `Level ${formatInt(position + 1)} of ${formatInt(levels.length)}`
    this.downBtn.disabled = state.level <= first
    this.upBtn.disabled = state.level >= last
    this.auto.set(state.auto)
    this.autoReset.set({ changed: !state.auto, defaultText: 'on', name: 'Auto quality' })
    this.renderResolution()
    this.resetAllBtn.textContent = `Reset all to ${state.name}`; this.resetAllBtn.disabled = Object.keys(state.overrides).length === 0
    // A newly registered property joins the level: rebuild so it gets a row here. Compared by
    // content, since every state change is a new object.
    const shown = this.fineIds().join(' ')
    if (this.shown !== undefined && shown !== this.shown) { this.shown = shown; this.regroup() }
    else { this.shown = shown; this.inspector?.refreshResets() }
    this.renderStatus()
  }

  /**
   * Show the current framebuffer size. While dragging, preview the selectable size until release.
   */
  private renderResolution(preview?: number): void {
    const state = this.state
    if (!state || state.devicePixelRatio === undefined) return
    const dpr = Number.isFinite(state.devicePixelRatio) && state.devicePixelRatio > 0 ? state.devicePixelRatio : 1
    const range = this.resolutionRange
    if (preview === undefined && range.matches(':active')) return
    if (preview !== undefined) preview = renderResolution(preview) ?? RENDER_RESOLUTION.min
    const chosen = preview ?? state.resolution
    const rawRatio = preview !== undefined ? Math.round(dpr * preview * 100) / 100 : state.pixelRatio
    const ratio = Number.isFinite(rawRatio) && rawRatio > 0 ? rawRatio : dpr
    const percent = Math.round((preview ?? ratio / dpr) * 100)
    if (state.resolution !== null) this.lastManualResolution = state.resolution
    const autoOn = chosen === null
    // Auto can land below the manual minimum or between selectable steps. A native
    // range would otherwise clamp its thumb even while its output showed the live value.
    range.min = String(Math.min(RENDER_RESOLUTION.min * 100, percent))
    const step = RENDER_RESOLUTION.step * 100
    range.step = String(percent % step === 0 ? step : 1)
    range.value = String(percent)
    this.resRow.classList.toggle('is-auto', autoOn)
    this.resAutoSwitch?.set(autoOn)
    if (this.resManualEl) this.resManualEl.hidden = autoOn
    const scale = `${formatInt(percent)}%`
    this.resValueEl.textContent = scale
    this.resolutionReset.set({ changed: state.resolution !== null, defaultText: 'on', name: 'Auto resolution' })
    const [width, height] = renderSize(innerWidth, innerHeight, ratio)
    let detail = ''
    if (preview === undefined && state.resolution !== null && ratio < topRatio(dpr, state.resolution) - 0.005) {
      detail = ` · Auto reduced from ${formatInt(Math.round(state.resolution * 100))}%`
    }
    const size = `${formatInt(width)} × ${formatInt(height)} px`
    this.resSizeEl.textContent = autoOn ? `${scale} · ${size}` : size + detail
  }

  private levelName(index: number): string {
    return this.quality?.qualityLevels.find(level => level.index === index)?.name ?? QUALITY[index]?.name ?? `Level ${formatInt(index + 1)}`
  }

  /** Show the chosen level, automation and reductions without requiring the diagnostics fold. */
  private renderStatus(): void {
    const state = this.state, snapshot = this.snapshot
    const name = state?.name ?? (snapshot ? this.levelName(snapshot.quality.level) : '')
    const auto = state?.auto ?? snapshot?.quality.auto
    const pinned = state?.pinned ?? snapshot?.levelPinned
    const easing = state?.easing ?? (snapshot && snapshot.quality.rung > 0 ? snapshot.quality.kind : null)
    const targetFps = snapshot?.quality.targetFps
    const [, detail] = statusLines({ name, auto, pinned, easing, pixelRatio: snapshot?.quality.pixelRatio, post: snapshot?.quality.post, targetFps })
    // Concise live line under the quality bar; raw technical telemetry sits inside Diagnostics.
    setLiveText(this.qualityEl, compactStatusLine({ name, auto, pinned, easing, targetFps }))
    setLiveText(this.qualityDetailEl, detail)

  }

  private showRecommendation(): void {
    // Every hidden here is written only on a change. This runs on each published snapshot, once a
    // second in play, and Chrome counts a same-value write of hidden as a change: the notice sits
    // in .bottom-stack, which the shell's :has(> :not([hidden])) rules watch, so each rewrite
    // restyled the whole page.
    hide(this.recommendation, !this.snapshot?.recommendation || !this.playing)
    // The notice remains visible while driving. Escape exposes its choices without firing.
    const offer = this.snapshot?.recommendation
    for (let i = 0; i < this.recButtons.length; i++) {
      const button = this.recButtons[i]
      const kind = button.dataset.performance
      // Show the bot and quality actions only when the offer has those choices.
      hide(button, this.captured || (kind === 'bots' && !(offer?.fewerBots && offer.bots)) || (kind === 'lower' && !!offer && offer.targetLevel === offer.level))
    }
    hide(this.recUnlockEl, !this.captured)
  }

  /**
   * Field switches (core/fieldSwitches.ts): every link switch as a row, the link name beside it,
   * live where it can be, "applies after reload" where the renderer fixes it, and each device
   * gate that has turned something off here, with a way to force it on for the visit. A box and
   * its link switch are one state; nothing here is saved.
   */
  private buildFieldSwitches(signal: AbortSignal): void {
    const fold = this.element.querySelector<HTMLDetailsElement>('.performance-field-switches')
    if (!fold) return
    const count = fold.querySelector('summary small')!
    const syncCount = () => {
      const on = FIELD_SWITCHES.filter(f => isOn(f.key)).length
      count.textContent = on ? `${formatInt(on)} on` : 'none on'
    }
    syncCount()
    let built = false
    let syncAll = syncCount
    const buildRows = () => {
      if (built) return
      built = true
      const rows = fold.querySelector<HTMLElement>('.field-switch-rows')!
      // Each group is a sub-heading and a block of rows (core/fieldSwitches.ts, SwitchGroup).
      const blocks = new Map<string, HTMLElement>()
      const blockOf = (group: string) => {
        let block = blocks.get(group)
        if (block) return block
        block = document.createElement('div'); block.className = 'field-switch-block'; block.dataset.group = group
        const heading = document.createElement('p'); heading.className = 'field-switch-group'; heading.textContent = group
        block.append(heading); rows.append(block); blocks.set(group, block)
        return block
      }
      const syncs: (() => void)[] = []
      const choices = new Set<string>()
      for (const f of FIELD_SWITCHES.filter(f => f.row)) {
        const block = blockOf(f.group)
        if (f.choice) {
          // Entries that share a choice are one row: the level's own value, or one of theirs.
          if (choices.has(f.choice)) continue
          choices.add(f.choice)
          const options = FIELD_SWITCHES.filter(g => g.choice === f.choice)
          // Not a .wi-row: those are settings rows the inspector's search looks up by id.
          const row = document.createElement('div'); row.className = 'field-switch-choice'; row.dataset.switch = f.name
          const label = document.createElement('span'); label.className = 'field-switch-choice-label'; label.textContent = f.choice
          const note = document.createElement('small'); note.className = 'field-switch-link'
          note.textContent = `?${f.name}=${options.map(o => o.value).join('|')}${f.live ? '' : ' · applies after reload'}`
          label.append(note)
          const seg = document.createElement('div'); seg.className = 'wi-seg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', f.choice)
          const buttons = [{ key: null, text: 'Level' }, ...options.map(o => ({ key: o.key, text: o.label }))].map(({ key, text }) => {
            const button = document.createElement('button'); button.type = 'button'; button.textContent = text
            button.addEventListener('click', () => { if (key) setFieldSwitch(key, true); else for (const o of options) setFieldSwitch(o.key, false) }, { signal })
            seg.append(button)
            return { key, button }
          })
          row.append(label, seg); block.append(row)
          syncs.push(() => { for (const { key, button } of buttons) { const on = key ? isOn(key) : options.every(o => !isOn(o.key)); button.classList.toggle('is-on', on); button.setAttribute('aria-pressed', String(on)) } })
          continue
        }
        const box = createSwitch(f.label, { className: `field-switch${f.live ? '' : ' is-reload'}`, signal, checked: isOn(f.key), onChange: on => setFieldSwitch(f.key, on) })
        box.element.dataset.switch = linkOf(f)
        const note = document.createElement('small'); note.className = 'field-switch-link'
        note.textContent = f.live ? `?${linkOf(f)}` : `?${linkOf(f)} · applies after reload`
        box.element.querySelector('.s3-switch-text')!.append(note)
        block.append(box.element)
        syncs.push(() => box.set(isOn(f.key)))
      }
      // How shadows are drawn means nothing while they are off: that block shows only while sun
      // shadows are on (the level, ?shadows=0 and the device gate decide; gfx.shadowQuality says).
      const shadowBlock = blocks.get('Sun shadows')
      const syncShadows = () => { if (shadowBlock) shadowBlock.hidden = !(Number(params.get('gfx.shadowQuality')?.value) > 0) }
      signal.addEventListener('abort', params.onChange(id => { if (id === 'gfx.shadowQuality') syncShadows() }), { once: true })
      syncShadows()
      // Device gates: what a gate has turned off on this device, and its switch for the visit.
      const gates = deviceGates().filter(g => g.gated())
      if (gates.length) { const heading = document.createElement('p'); heading.className = 'field-switch-group'; heading.textContent = 'Device gates'; rows.append(heading) }
      for (const gate of gates) {
        const box = createSwitch(gate.label, { className: 'field-switch is-gate', signal, checked: gate.forced(), onChange: on => gate.force(on) })
        box.element.dataset.gate = gate.id
        const note = document.createElement('small'); note.className = 'field-switch-link'
        box.element.querySelector('.s3-switch-text')!.append(note)
        rows.append(box.element)
        const show = () => { box.set(gate.forced()); note.textContent = gate.forced() ? 'forced on for this visit' : 'off on this device by its gate' }
        show(); signal.addEventListener('abort', gate.watch(show), { once: true })
      }
      const reload = fold.querySelector<HTMLButtonElement>('[data-performance=reload-switches]')!
      syncAll = () => {
        for (const sync of syncs) sync()
        reload.hidden = !pendingReload()
        syncCount()
      }
      syncAll()
      reload.addEventListener('click', () => reloadWithSwitches(), { signal })
      fold.querySelector('[data-performance=copy-switch-link]')!.addEventListener('click', async () => {
        const status = this.copyStatusEl
        const field = this.copyTextEl
        const link = linkWithSwitches()
        try { await navigator.clipboard.writeText(link); field.hidden = true; status.textContent = 'Link copied.' }
        catch { field.value = link; field.hidden = false; field.select(); status.textContent = 'Select and copy the link below.' }
      }, { signal })
    }
    signal.addEventListener('abort', onFieldSwitches(() => {
      syncAll()
      if (this.snapshot && this.cardVisible) this.renderSnapshotDom(this.snapshot)
    }), { once: true })
    if (fold.open) buildRows()
    else fold.addEventListener('toggle', () => { if (fold.open) buildRows() }, { signal })
  }

  /** The running count beside "Record blank frames". */
  private renderBlankFrames(): void {
    const counts = this.source?.blankFrameCounts?.()
    const text = !recordBlankFrames.value && !counts?.total ? 'Off'
      : counts ? `${formatInt(counts.lastMinute)} in the last minute, ${formatInt(counts.total)} in total` : 'Starting'
    const field = this.blankCount
    if (field && field.textContent !== text) field.textContent = text
  }

  private render(snapshot: PerformanceSnapshot): void {
    this.snapshot = snapshot
    // The fold follows the source only when the source's state changes (F3, ?diag=1). A snapshot
    // that merely repeats it must not undo the player: a fold opened by a click fires its toggle
    // event a task later, and a snapshot published in between still says "not visible", which
    // shut the fold under the player's pointer (blank-frames.mjs, under load, 23 November 2026).
    if (!this.syncingHiddenDiagnostics && snapshot.visible !== this.wasVisible && this.diagnostics.open !== snapshot.visible) this.diagnostics.open = snapshot.visible
    // Diagnostics asked for from elsewhere (F3): bring the rail and this card up to show them.
    if (!this.syncingHiddenDiagnostics && snapshot.visible && !this.wasVisible) { this.openRail(); this.inspector?.revealCard(PerformancePanel.CARD) }
    this.wasVisible = snapshot.visible
    this.showRecommendation()
    const offer = snapshot.recommendation
    if (offer) {
      // Bots are offered first when they measurably cost frames; a lower level keeps them as they are.
      const bots = offer.fewerBots ? offer.bots ?? 0 : 0, lower = offer.targetLevel !== offer.level
      const company = bots === 1 ? '1 bot' : `${formatInt(bots)} bots`
      setLiveText(this.recTextEl, bots && lower
        ? `Running slow at ${this.levelName(offer.level)} with ${company} (${number(offer.observedFps, 0)} fps). Try fewer bots, or ${this.levelName(offer.targetLevel)} with the current bots?`
        : bots ? `Running slow with ${company} (${number(offer.observedFps, 0)} fps). Try fewer bots?`
        : `Running slow at ${this.levelName(offer.level)} (${number(offer.observedFps, 0)} fps). Switch to ${this.levelName(offer.targetLevel)}?`)
      const switchLevel = this.recLowerBtn
      const direction = offer.targetLevel > offer.level ? 'up' : 'down'
      if (switchLevel.dataset.direction !== direction) switchLevel.dataset.direction = direction
      setLiveText(this.recLowerSpan, bots && lower ? `${this.levelName(offer.targetLevel)}, same bots` : `Switch to ${this.levelName(offer.targetLevel)}`)
      setLiveText(this.recIgnoreSpan, `Keep ${this.levelName(offer.level)}`)
    }
    // Defer all card-interior DOM updates while the Performance card is closed or hidden.
    if (!this.cardVisible) { this.snapshotDirty = true; return }
    this.snapshotDirty = false
    this.renderSnapshotDom(snapshot)
  }

  private renderSnapshotDom(snapshot: PerformanceSnapshot): void {
    if (snapshot.visible) this.renderBlankFrames()
    this.renderStatus()
    if (!snapshot.visible) return
    this.longFramesEl.textContent = longFrames.summary()
    const { environment } = snapshot
    const allHistory = snapshot.history
    const histStart = allHistory.length > 120 ? allHistory.length - 120 : 0
    const histLen = allHistory.length - histStart
    const latest = histLen > 0 ? allHistory[allHistory.length - 1] : undefined
    let ceiling = 34
    for (let i = 0; i < histLen; i++) {
      const p95 = allHistory[histStart + i].p95Ms
      if (Number.isFinite(p95) && p95 > ceiling) ceiling = p95
    }
    const invCeiling = 1 / ceiling
    const xScale = histLen > 1 ? 288 / (histLen - 1) : 0
    let points = ''
    let thermalPts = ''
    for (let i = 0; i < histLen; i++) {
      const point = allHistory[histStart + i]
      const x = i * xScale
      if (Number.isFinite(point.frameMs)) {
        const fy = 63 - Math.min(1, Math.max(0, point.frameMs * invCeiling)) * 61
        points = points.length === 0 ? `${x},${fy}` : `${points} ${x},${fy}`
      }
      const val = typeof point.thermalHeadroom === 'number' && Number.isFinite(point.thermalHeadroom)
        ? point.thermalHeadroom / 1.2
        : typeof point.thermal === 'number' && Number.isFinite(point.thermal) ? point.thermal * 0.25 : -1
      if (val >= 0) {
        const ty = 63 - Math.min(1, val) * 61
        thermalPts = thermalPts.length === 0 ? `${x},${ty}` : `${thermalPts} ${x},${ty}`
      }
    }
    this.frameLineEl.setAttribute('points', points)
    this.thermalLineEl.setAttribute('points', thermalPts)
    const hasThermal = thermalPts.length > 0
    this.chartEl.setAttribute('aria-label', `Frame time${hasThermal ? ' and thermal' : ''} history, ${formatInt(histLen)} eligible play samples, scale 0 to ${formatInt(Math.ceil(ceiling))} milliseconds`)
    this.historyEl.textContent = histLen ? `${formatInt(histLen)}/120 eligible play samples · 0 to ${formatInt(Math.ceil(ceiling))} ms${hasThermal ? ' · amber: thermal' : ''}` : 'Waiting for eligible play samples'
    const cap = effectiveFrameCapHz()
    const rows: [string, string][] = [
      ['FPS / median frame', latest && latest.frameMs > 0 ? `${number(1000 / latest.frameMs, 0)} / ${number(latest.p50Ms)} ms` : 'Unavailable'],
      ['Display refresh', snapshot.displayHz ? `${formatInt(snapshot.displayHz)} Hz${cap > 0 ? ` (${formatInt(cap)} FPS cap)` : ''}` : 'Measuring'],
      // The host's thermal status (core/thermal.ts): the Android shell reports it, a browser cannot. Headroom 1.0 is where throttling starts.
      ['Thermal (host)', thermalText()],
      ['Frame / p90 / p95', latest ? `${number(latest.frameMs)} / ${number(latest.p90Ms)} / ${number(latest.p95Ms)} ms` : 'Unavailable'],
      ['Physics', latest ? `${number(latest.physicsMs, 2)} ms` : 'Unavailable'],
      // What this device carries against what the host asked for; a guest's bots are the host's.
      ['Bots carried / asked for', snapshot.bots
        ? snapshot.bots.asked !== undefined && snapshot.bots.asked !== snapshot.bots.requested
          ? `${formatInt(snapshot.bots.carried)} / ${formatInt(snapshot.bots.asked)} (budget ${formatInt(snapshot.bots.requested)})`
          : `${formatInt(snapshot.bots.carried)} / ${formatInt(snapshot.bots.requested)}`
        : 'Simulated by the host'],
      ['Draws', number(latest?.drawCalls, 0)], ['Triangles', number(latest?.triangles, 0)],
      ['Stalls / frames', latest ? `${formatInt(latest.stalls)} / ${formatInt(latest.frames)}` : 'Unavailable'],
      ['Backend', environment.backend || 'Unavailable'], ['Graphics hardware', environment.adapter || 'Unavailable'],
      ['Memory (browser estimate)', environment.memoryGB === null ? 'Unavailable' : `${number(environment.memoryGB, 0)} GB`],
      ['Texture limit', environment.maxTextureSize === null ? 'Unavailable' : `${formatInt(environment.maxTextureSize)} px`],
    ]
    const previews = betaPreviewSummary()
    if (previews !== undefined) rows.push(['In preview on beta', previews])
    for (const [index, label] of phases.entries()) {
      const ms = this.profiler?.latest(index)
      const available = ms !== undefined && Number.isFinite(ms)
      rows.push([label, available ? `${number(ms, 2)} ms` :
        index === Phase.GPU && !this.profiler?.gpuAvailable ? 'Use Render CPU submit' : 'Measuring'])
      if (index === Phase.GPU && this.profiler) {
        const passes = this.profiler.gpuPasses.subarray(0, this.profiler.passCount)
        rows.push(['GPU pass times (ms)', Array.from(passes, ms => number(ms, 2)).join(' · ') || 'Unavailable'])
      }
    }
    const list = this.metricListEl
    for (const [label, reading] of rows) {
      let row = this.metricRows.get(label)
      if (!row) {
        const term = document.createElement('dt'), detail = document.createElement('dd')
        term.textContent = label
        const value = document.createElement('span')
        detail.append(value)
        const index = traces.findIndex(t => t.row === label)
        let control: Switch | undefined
        if (index >= 0) {
          const bit = 1 << index
          control = createSwitch('', { word: false, signal: this.abort.signal,
            onChange: on => params.set(meterSeries.def.id, on ? meterSeries.value | bit : meterSeries.value & ~bit) })
          control.input.setAttribute('aria-label', `Plot ${traces[index].label}`)
          control.element.hidden = !fpsMeter.value
          control.set(!!(meterSeries.value & bit))
          detail.append(control.element)
        }
        list.append(term, detail)
        row = { value, control, index }
        this.metricRows.set(label, row)
      }
      if (row.value.textContent !== reading) row.value.textContent = reading
    }
    const recText = [environment.fallbackReason ? `Fallback: ${environment.fallbackReason}` : '', environment.deviceLost ? `Renderer stopped: ${environment.deviceLost}` : ''].filter(Boolean).join(' ')
    if (this.recoveryEl.textContent !== recText) this.recoveryEl.textContent = recText
    hide(this.reloadBtn, !environment.deviceLost)
  }

  dispose(): void {
    this.panelObserver?.disconnect()
    if (this.profiler) this.profiler.panel = false
    if (this.snapshot?.visible) this.source?.setDiagnosticsVisible(false)
    this.unsubscribe?.(); this.unsubscribe = undefined; this.source = undefined
    this.qualityUnsubscribe?.(); this.qualityUnsubscribe = undefined; this.quality = undefined
    this.recommendationSize?.disconnect(); this.abort.abort(); this.inspector?.removeCard(PerformancePanel.CARD); this.element.remove(); this.recommendation.remove()
  }
}
