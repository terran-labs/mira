import { GLASS_FLAT, GLASS_HOLODECK, GLASS_LIQUID, glassStyle, params, surfaceCoverage } from '../../shared/params'
import { flashSwitches } from '../core/flashSwitches'
import { setFieldSwitch } from '../core/fieldSwitches'
import { qualityLevel } from '../core/quality'
export const glassStyles = [
  { value: GLASS_HOLODECK, label: 'Holodeck' },
  { value: GLASS_LIQUID, label: 'Liquid' },
  { value: GLASS_FLAT, label: 'Flat' },
] as const
export const glassStyleChoice = (value: number) =>
  value === GLASS_LIQUID ? glassStyles[1]
  : value === GLASS_FLAT || value === 1 ? glassStyles[2]
  : glassStyles[0]
/**
 * The parameter registry's groups that tune the Liquid style: the Glass group (frost width, tint
 * strength, face brightness, rim highlight, outer hairline, backdrop saturation, press growth,
 * press brightness; fx/post/regularSettings.ts) and the Clear lens group (thickness, bevel, index,
 * dispersion; fx/post/GlassPost.ts). Their rows show only while Liquid is the style, folded under
 * Style and Tint (the owner, 22 November 2026). One list for the lobby's Settings card and the
 * in-play panels, so the two cannot drift.
 */
export const LIQUID_TUNING_GROUPS: readonly string[] = ['Glass', 'Clear lens']
export const liquidQualityHint = 'Liquid glass needs Medium quality or higher'
export const liquidEligible = () => qualityLevel.value >= 2
export const liquidSelected = () => glassStyle.value === GLASS_LIQUID && liquidEligible()
export const holodeckSelected = () => glassStyle.value === GLASS_HOLODECK
/** Holodeck drops live backdrop blur automatically on Minimal and Low tiers (<= 1). */
export const holodeckBlurEligible = (level = qualityLevel.value) => level >= 2
const isAndroidUA = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
/**
 * On Android WebGPU, CSS backdrop-filter over a live WebGPU canvas forces Chrome's Skia
 * compositor to copy and sync the full swapchain texture every frame (~2 to 3 ms, -5 FPS).
 * Render Flat's frosted surfaces inside WebGPU GlassPost instead, matching Flat's exact look
 * while keeping desktop Chrome, iOS WebKit, WebGL, and ?ui=flat on CSS.
 * Holodeck stays pure lightweight CSS with zero WebGPU glass passes.
 */
export const flatShaderSelected = (isWebGPU = true, level = qualityLevel.value) =>
  isAndroidUA && isWebGPU && glassStyle.value === GLASS_FLAT && level >= 2 && visitStyle === null
export const glassShaderSelected = (isWebGPU = true, level = qualityLevel.value) =>
  (glassStyle.value === GLASS_LIQUID && level >= 2) || flatShaderSelected(isWebGPU, level)

/** The Diagnostics line while the stylesheets, not the shader, paint the glass (glass.css). */
export function cssGlassLine(): string {
  const holo = holodeckSelected()
  const filter = getComputedStyle(document.documentElement)
    .getPropertyValue(holo ? '--holo-control-filter' : '--flat-control-filter').trim()
  return `Glass: ${holo ? 'Holodeck' : 'Flat'}, drawn by CSS, blur ${filter && filter !== 'none' ? 'on' : 'off'}; shader glass not in use`
}

// The selected style starts shader preparation. The painted style changes only when a
// renderer presents its first frame. A retiring renderer cannot clear its successor.
type GlassRenderer = 'lobby' | 'drive'
let presentedBy: GlassRenderer | null = null
let refreshFlatFill: (() => void) | undefined
function paintStyle() {
  if (!liquidSelected()) presentedBy = null
  const style = presentedBy ? 'liquid' : holodeckSelected() ? 'holodeck' : 'flat'
  if (document.documentElement.dataset.glassMaterial !== style) {
    document.documentElement.dataset.glassMaterial = style
    refreshFlatFill?.()
  }
}
export function presentLiquid(renderer: GlassRenderer, ready: boolean): void {
  const next = ready && liquidSelected() ? renderer : presentedBy === renderer ? null : presentedBy
  if (next === presentedBy) return
  presentedBy = next
  paintStyle()
}

// An explicit Liquid selection currently wins over the system preference.
export const respectReducedTransparency = false
// Flat's default comes from the bright-patch contrast audit. Liquid keeps the owner's 25%.
export const defaultTint = (style = glassStyle.value) => style === GLASS_LIQUID ? 25 : surfaceCoverage.def.default
// A small contrast margin over the native Flat default on bright low-tier scenes.
export const liquidFallbackTintFloor = () => Math.min(surfaceCoverage.def.max ?? 100, defaultTint(GLASS_FLAT) + 3)
let paintedTint = defaultTint() as number
export const currentTint = () => paintedTint
const tintListeners = new Set<() => void>()
/*
 * iOS Safari applies :active to a touched button only when the page listens for touches. One
 * passive listener, doing nothing, turns it on, so every button's held look (glass.css) shows
 * from the moment a finger lands until it lifts. It never delays or blocks scrolling.
 */
if (typeof document !== 'undefined') {
  document.addEventListener('touchstart', () => {}, { passive: true })
  // Even so, a button inside the touch-handling HUD (the Panels control, Close panels) gets no
  // :active from a finger. Every touched button wears .held, the thumb buttons' own pressed
  // class, from the moment the finger lands until it lifts or slides away. Only classes added
  // here are taken off here: the thumb controls (TouchControls) keep managing their own.
  const ours = new Map<number, Element>()
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return
    const button = (e.target as Element | null)?.closest?.('button, [role="button"]')
    if (!button || button.classList.contains('held')) return
    button.classList.add('held'); ours.set(e.pointerId, button)
  }, { capture: true, passive: true })
  const lift = (e: PointerEvent) => { ours.get(e.pointerId)?.classList.remove('held'); ours.delete(e.pointerId) }
  for (const type of ['pointerup', 'pointercancel'] as const) document.addEventListener(type, lift, { capture: true, passive: true })
  const clearAllHeld = () => { for (const el of ours.values()) el.classList.remove('held'); ours.clear() }
  if (typeof window !== 'undefined') window.addEventListener('blur', clearAllHeld)
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearAllHeld() })
}

export function onPaintedTint(listener: () => void) {
  tintListeners.add(listener)
  return () => tintListeners.delete(listener)
}

// Fitted to Liquid's mean linear luminance in 32-pixel patches across five scenes.
// Each entry is the opacity and neutral fill at the next quarter of the slider.
const frostFill = [[0, 0], [.57, .265], [.58, .235], [.73, .13], [.975, .089]]
const flatFill = [[0, 0], [.64, .237], [.65, .207], [.78, .124], [.98, .089]]
/** Exact RGBA match to CSS --interface-tint and Flat's held / active color-mix states. */
export function flatFillRgba(percent: number, held = false, active = false): [number, number, number, number] {
  const safe = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  const t = safe / 25
  const i = Math.min(3, Math.floor(t))
  const fraction = t - i
  const [a0, g0] = flatFill[i], [a1, g1] = flatFill[i + 1]
  const a = a0 + (a1 - a0) * fraction
  const g = g0 + (g1 - g0) * fraction
  const whiteMix = active ? (held ? 0.44 : 0.22) : held ? 0.32 : 0
  if (whiteMix <= 0) return [g, g, g, a]
  const baseWeight = 1 - whiteMix
  const aOut = whiteMix + baseWeight * a
  const cOut = aOut > 1e-5 ? (whiteMix + baseWeight * a * g) / aOut : 1
  return [cOut, cOut, cOut, aOut]
}
function fill(values: number[][], percent: number) {
  const safe = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  const t = safe / 25, i = Math.min(3, Math.floor(t)), fraction = t - i
  const [a, grey] = values[i], [b, nextGrey] = values[i + 1]
  const opacity = a + (b - a) * fraction
  const channel = Math.round(255 * (grey + (nextGrey - grey) * fraction))
  return `rgb(${channel} ${channel} ${channel} / ${opacity})`
}
const key = 'mira.glassMaterial.v2'
const holodeckRolloutKey = 'mira.glassMaterial.holodeckRollout.v1'
/** `flat`: Flat glass for this visit only (?ui=flat), set before the listener that saves a choice. */
let visitOnly = 0
/** The player's style before a field switch made the glass Flat for the visit; null when none did. */
let visitStyle: number | null = null
/**
 * Flat interface glass for this visit only (?ui=flat as a field switch, core/fieldSwitches.ts), or
 * back to the style the player had. Neither is saved, and the tint is left alone; a style the
 * player then picks themselves is theirs and is saved as usual.
 */
export function setGlassForVisit(flat: boolean): void {
  const target = flat ? GLASS_FLAT : visitStyle
  if (flat && visitStyle === null) visitStyle = glassStyle.value
  if (!flat) visitStyle = null
  if (target === null || target === glassStyle.value) return
  visitOnly++
  try { params.set(glassStyle.def.id, target) } finally { visitOnly-- }
}
export function restoreGlassMaterial(shortcut: boolean, flat = false) {
  let savedStyle: number | undefined, savedTint: number | undefined
  try {
    const coverage = localStorage.getItem('mira.surfaceCoverage')
    if (coverage !== null && /^\d{1,3}$/.test(coverage)) savedTint = Number(coverage)
    const rolledOut = localStorage.getItem(holodeckRolloutKey) === '1'
    const saved = localStorage.getItem(key)
    const legacy = saved === null ? localStorage.getItem('mira.glassMaterial.v1') : null
    if (!rolledOut && !shortcut && !flat) {
      // One-time rollout migration (#1353): move every returning player to Holodeck once,
      // resetting stale Liquid tint defaults to Holodeck's 65% default, while respecting
      // any style choice the player makes afterwards forever.
      const hadNonHolodeck = (saved !== null && saved !== 'Holodeck') || (legacy !== null && /^[0-3]$/.test(legacy))
      savedStyle = GLASS_HOLODECK
      if (hadNonHolodeck) {
        savedTint = undefined
        localStorage.setItem(key, 'Holodeck')
        localStorage.setItem('mira.surfaceCoverage', String(defaultTint(GLASS_HOLODECK)))
      }
      localStorage.setItem(holodeckRolloutKey, '1')
    } else {
      if (saved === 'Holodeck') savedStyle = GLASS_HOLODECK
      else if (saved === 'Liquid') savedStyle = GLASS_LIQUID
      else if (saved === 'Flat' || saved === 'Frost') savedStyle = GLASS_FLAT
      else if (legacy !== null && /^[0-3]$/.test(legacy)) savedStyle = legacy === '0' ? GLASS_LIQUID : GLASS_FLAT
      if (savedStyle !== undefined && saved !== glassStyleChoice(savedStyle).label) {
        localStorage.setItem(key, glassStyleChoice(savedStyle).label)
      }
    }
  } catch { /* Storage can be disabled. */ }
  params.set(glassStyle.def.id, shortcut ? GLASS_LIQUID : savedStyle ?? glassStyle.def.default)
  visitStyle = flat ? glassStyle.value : null
  if (flat) params.set(glassStyle.def.id, GLASS_FLAT)
  params.set(surfaceCoverage.def.id, savedTint !== undefined && (!shortcut || savedStyle === GLASS_LIQUID) ? savedTint : defaultTint())
  let previousStyle = glassStyleChoice(glassStyle.value).value
  paintedTint = surfaceCoverage.value
  let frame = 0
  let lastFlatFill = ''
  let lastHoloFill = ''
  let lastHoloFloatFill = ''
  let lastFrostFill = ''
  function holoFill(percent: number, scale = 1) {
    const safe = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
    const t = safe / 25, i = Math.min(3, Math.floor(t)), fraction = t - i
    const [a] = flatFill[i], [b] = flatFill[i + 1]
    const opacity = Math.min(0.96, (a + (b - a) * fraction) * scale)
    return `rgb(9 11 15 / ${opacity.toFixed(3)})`
  }
  function paintFlatFill() {
    // Low tiers render a selected Liquid style with Flat's CSS face. Keep the
    // contrast floor in the paint path so the slider and saved tint stay put.
    const tint = glassStyle.value === GLASS_LIQUID && !liquidEligible()
      ? Math.max(paintedTint, liquidFallbackTintFloor())
      : liquidSelected() && !presentedBy ? defaultTint(GLASS_FLAT) : paintedTint
    const next = fill(flatFill, tint)
    if (next !== lastFlatFill) {
      lastFlatFill = next
      document.documentElement.style.setProperty('--interface-tint', next)
    }
    const nextHolo = holoFill(tint, 1.06)
    if (nextHolo !== lastHoloFill) {
      lastHoloFill = nextHolo
      document.documentElement.style.setProperty('--holo-fill', nextHolo)
    }
    const nextHoloFloat = holoFill(tint, 0.94)
    if (nextHoloFloat !== lastHoloFloatFill) {
      lastHoloFloatFill = nextHoloFloat
      document.documentElement.style.setProperty('--holo-float-fill', nextHoloFloat)
    }
  }
  function paintTint() {
    const root = document.documentElement
    paintFlatFill()
    const nextFrost = fill(frostFill, paintedTint)
    if (nextFrost !== lastFrostFill) {
      lastFrostFill = nextFrost
      root.style.setProperty('--interface-frost-tint', nextFrost)
    }
    for (const notify of tintListeners) notify()
  }
  function easeTint() {
    if (frame) cancelAnimationFrame(frame)
    if (typeof requestAnimationFrame === 'undefined') { paintedTint = surfaceCoverage.value; paintTint(); return }
    const from = paintedTint, start = performance.now()
    const rows: { input: HTMLInputElement; output: HTMLOutputElement | null }[] = []
    for (const input of document.querySelectorAll<HTMLInputElement>('.tint-row input[type=range]')) {
      rows.push({ input, output: input.parentElement?.querySelector('output') ?? null })
    }
    let lastShown = -1
    function tick(now: number) {
      const t = Math.min(1, (now - start) / 240)
      paintedTint = from + (surfaceCoverage.value - from) * t * t * (3 - 2 * t)
      paintTint()
      // Range inputs track a direct drag themselves. On a style change or
      // Default action the thumb and readout follow the material together.
      const shown = Math.round(paintedTint)
      if (shown !== lastShown && rows.length) {
        lastShown = shown
        const shownStr = String(shown)
        const shownPct = shownStr + '%'
        const active = document.activeElement
        for (let i = 0; i < rows.length; i++) {
          const { input, output } = rows[i]
          if (active === input) continue
          input.value = shownStr
          input.setAttribute('aria-valuetext', shownPct)
          if (output) output.value = shownPct
        }
      }
      frame = t < 1 ? requestAnimationFrame(tick) : 0
    }
    frame = requestAnimationFrame(tick)
  }
  presentedBy = null
  refreshFlatFill = paintFlatFill
  paintTint(); paintStyle()
  const unsubscribe = params.onChange(id => {
    if (id === glassStyle.def.id) {
      const style = glassStyleChoice(glassStyle.value), changed = style.value !== previousStyle
      previousStyle = style.value
      if (!visitOnly) {
        // A player's choice ends the visit override. Frost and Flat share one effective style.
        visitStyle = null
        if (flashSwitches.uiFlat && flashSwitches.post !== 'off') setFieldSwitch('uiFlat', false)
        if (changed) params.set(surfaceCoverage.def.id, defaultTint(style.value))
        try {
          localStorage.setItem(key, style.label)
          localStorage.setItem(holodeckRolloutKey, '1')
        } catch { /* Session only. */ }
      }
    } else if (id === surfaceCoverage.def.id) {
      easeTint()
      try { localStorage.setItem('mira.surfaceCoverage', String(surfaceCoverage.value)) } catch { /* Session only. */ }
      return
    } else if (id !== qualityLevel.def.id) return
    paintStyle()
    paintFlatFill()
  })
  return () => { unsubscribe(); refreshFlatFill = undefined; presentedBy = null; if (frame) cancelAnimationFrame(frame) }
}
