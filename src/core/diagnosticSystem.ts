import type { PerformanceSnapshot } from './performance'
import { LEVELS, frameCapHz, type GovernorReason } from './quality'
import { channel } from './channel'
import { thermalText } from './thermal'
import { params } from '../../shared/params'

declare const __MIRA_BUILD__: string | undefined
declare const __MIRA_FREEZE_ID__: string | null | undefined
declare const __MIRA_COMMIT__: string | null | undefined

const backendReasons = {
  'forced-webgl2': 'WebGL 2 was explicitly requested',
  webgpu: 'WebGPU initialized',
  'adapter-timeout': 'WebGPU adapter probe timed out',
  'adapter-missing': 'No WebGPU adapter was available',
  'webgpu-unsupported': 'WebGPU was unavailable in this browser',
  'webgpu-start-timeout': 'WebGPU startup timed out',
  'webgpu-start-failed': 'WebGPU startup failed',
  'webgpu-device-failed': 'WebGPU device or context failed',
} as const

const qualityReasons: Readonly<Record<GovernorReason | 'start', string>> = {
  start: 'Startup', shed: 'Reduced rendering cost', climb: 'Restored rendering quality',
  'level-drop': 'Moved to a lower level', 'level-climb': 'Moved to a higher level', 'climb-abandoned': 'Higher level not ready in time',
  manual: 'Player selection', 'auto-off': 'Automatic quality disabled',
  'auto-on': 'Automatic quality enabled', display: 'Display budget changed',
  thermal: 'Moved to a lower level: the device is hot',
}

const unavailable = 'Unavailable'

function mapped(labels: Readonly<Record<string, string>>, key: unknown): string | undefined {
  return typeof key === 'string' && Object.hasOwn(labels, key) ? labels[key] : undefined
}

// Check browser-specific tokens before the engines they also advertise.
const BROWSER_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['Edge', /\b(?:Edg|EdgA|EdgiOS|Edge)\/(\d{1,4}(?:\.\d{1,6}){0,3})(?=\s|[;)]|$)/],
  ['Opera', /\b(?:OPR|OPiOS)\/(\d{1,4}(?:\.\d{1,6}){0,3})(?=\s|[;)]|$)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d{1,4}(?:\.\d{1,6}){0,3})(?=\s|[;)]|$)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d{1,4}(?:\.\d{1,6}){0,3})(?=\s|[;)]|$)/],
  ['Chrome', /\b(?:HeadlessChrome|Chrome|CriOS)\/(\d{1,4}(?:\.\d{1,6}){0,3})(?=\s|[;)]|$)/],
  ['Safari', /\bVersion\/(\d{1,4}(?:\.\d{1,6}){0,3})(?=[^\n]*\bSafari\/)/],
]
const APPLE_MOBILE_RE = /\b(iPad|iPhone|iPod)\b/
const APPLE_OS_RE = /\bOS (\d{1,3}(?:_\d{1,3}){0,3})(?=\s|[;)]|$)/
const ANDROID_RE = /\bAndroid\b/
const ANDROID_VER_RE = /\bAndroid (\d{1,3}(?:\.\d{1,3}){0,3})(?=\s|[;)]|$)/
const MOBILE_RE = /\bMobile\b/
const MAC_RE = /\bMacintosh\b/
const MAC_VER_RE = /\bMac OS X (\d{1,3}(?:[_.]\d{1,3}){0,3})(?=\s|[;)]|$)/
const WIN_NT_RE = /\bWindows NT (\d{1,2}\.\d{1,2})(?=\s|[;)]|$)/
const CHROME_OS_RE = /\bCrOS [a-z0-9_]+ (\d{1,6}(?:\.\d{1,6}){0,3})(?=\s|[;)]|$)/i
const LINUX_RE = /\bLinux\b/
const BUILD_VERSION_RE = /^v?\d{1,4}\.\d{1,4}\.\d{1,6}$/
const BUILD_FREEZE_RE = /^\d{8}-\d{6}-[0-9a-f]{7,64}$/
const BUILD_COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const BACKEND_LABELS = { webgpu: 'WebGPU', webgl: 'WebGL 2', initializing: 'Initializing' } as const
const EASING_LABELS = { base: 'None', post: 'Post effects', resolution: 'Resolution', terrain: 'Terrain detail' } as const

function browserLabel(ua: string): string {
  for (let i = 0; i < BROWSER_PATTERNS.length; i++) {
    const [name, pattern] = BROWSER_PATTERNS[i]
    const version = pattern.exec(ua)?.[1]
    if (version) return `${name} ${version}`
  }
  return unavailable
}

function platformLabels(ua: string, touch: number | undefined): [os: string, device: string] {
  const appleMobile = APPLE_MOBILE_RE.exec(ua)?.[1]
  if (appleMobile) {
    const version = APPLE_OS_RE.exec(ua)?.[1].replaceAll('_', '.')
    const tablet = appleMobile === 'iPad'
    return [`${tablet ? 'iPadOS' : 'iOS'}${version ? ' ' + version : ''}`, tablet ? 'Tablet' : 'Phone']
  }
  if (ANDROID_RE.test(ua)) {
    const version = ANDROID_VER_RE.exec(ua)?.[1]
    return [version ? 'Android ' + version : 'Android', MOBILE_RE.test(ua) ? 'Phone' : 'Tablet']
  }
  if (MAC_RE.test(ua)) {
    // Safari on iPad can use a desktop UA which gives no iPadOS version.
    if ((touch ?? 0) > 1) return ['iPadOS (inferred)', 'Tablet']
    const version = MAC_VER_RE.exec(ua)?.[1].replaceAll('_', '.')
    return [version ? 'macOS ' + version : 'macOS', 'Desktop']
  }
  const nt = WIN_NT_RE.exec(ua)?.[1]
  if (nt) return [`Windows (NT ${nt})`, 'Desktop']
  const chromeOS = CHROME_OS_RE.exec(ua)?.[1]
  if (chromeOS) return ['ChromeOS ' + chromeOS, 'Desktop']
  if (LINUX_RE.test(ua)) return ['Linux', 'Desktop']
  return [unavailable, unavailable]
}

const gpuVendors = { amd: 'AMD', apple: 'Apple', arm: 'Arm', intel: 'Intel', nvidia: 'NVIDIA',
  qualcomm: 'Qualcomm', imagination: 'Imagination', mesa: 'Mesa', google: 'Google', microsoft: 'Microsoft' } as const
const gpuArchitectures = { adreno: 'Adreno', ampere: 'Ampere', blackwell: 'Blackwell', gcn: 'GCN',
  mali: 'Mali', rdna: 'RDNA', rdna2: 'RDNA 2', rdna3: 'RDNA 3', rdna4: 'RDNA 4',
  turing: 'Turing', 'ada-lovelace': 'Ada Lovelace', swiftshader: 'SwiftShader', 'apple-gpu': 'Apple GPU',
  geforce: 'GeForce', quadro: 'Quadro', radeon: 'Radeon', arc: 'Arc', iris: 'Iris', uhd: 'UHD Graphics',
  powervr: 'PowerVR', llvmpipe: 'LLVMpipe', softpipe: 'Softpipe', warp: 'WARP' } as const

function safeAdapter(environment: PerformanceSnapshot['environment'] | undefined): string {
  // The old snapshot joins vendor, architecture, device and free-form driver description.
  // Accept a recognized leading vendor only. Architecture needs its own field.
  const candidate = environment?.adapterVendor ?? environment?.adapter?.trim().split(/\s+/, 1)[0]
  const vendor = mapped(gpuVendors, candidate?.trim().toLowerCase())
  const architecture = mapped(gpuArchitectures, environment?.adapterArchitecture?.trim().toLowerCase())
  return vendor && architecture ? `${vendor} / ${architecture}` : vendor || architecture || unavailable
}

function rendererReason(environment: PerformanceSnapshot['environment'] | undefined): string {
  const stated = mapped(backendReasons, environment?.backendReason)
  if (stated) return stated
  if (environment?.backend === 'webgpu') return backendReasons.webgpu
  const fallback = environment?.fallbackReason
  if (environment?.backend !== 'webgl' || !fallback) return unavailable
  // Recognize the renderer's fixed prefixes without including any driver error text.
  if (fallback.startsWith('the WebGPU adapter probe stalled')) return backendReasons['adapter-timeout']
  if (fallback.startsWith('no WebGPU adapter;')) return backendReasons['adapter-missing']
  if (fallback.startsWith('no WebGPU in this browser;')) return backendReasons['webgpu-unsupported']
  if (fallback.startsWith('WebGPU startup took longer')) return backendReasons['webgpu-start-timeout']
  if (fallback.startsWith('WebGPU startup failed:')) return backendReasons['webgpu-start-failed']
  if (fallback.startsWith('WebGPU device or context failed;')) return backendReasons['webgpu-device-failed']
  return unavailable
}

function amount(value: number | undefined | null, minimum: number, maximum: number, precision = 0): string {
  return value != null && Number.isFinite(value) && value >= minimum && value <= maximum
    ? String(Number(value.toFixed(precision))) : unavailable
}

/** A read-only summary of the active values for parameters previewed on beta. */
export function betaPreviewSummary(): string | undefined {
  if (channel() !== 'beta') return undefined
  let out = ''
  for (const { def, value } of params.all()) {
    if (def.betaDefault === undefined) continue
    if (out) out += ' · '
    out += `${def.label} = ${typeof value === 'boolean' ? (value ? 'On' : 'Off') : value}`
  }
  return out || 'None'
}

type PixelSize = { readonly width: number; readonly height: number }
export interface DiagnosticRenderSize {
  canvas: PixelSize | null
  scene: PixelSize | null
}

function pixels(size?: PixelSize | null): string {
  return size && Number.isSafeInteger(size.width) && size.width > 0 && Number.isSafeInteger(size.height) && size.height > 0
    ? `${size.width} × ${size.height} px` : unavailable
}

/** Read-only diagnostics suitable for copying. Reads only local browser and shipped build data. */
export function systemReportLines(snapshot: PerformanceSnapshot | null, renderSize?: DiagnosticRenderSize): string[] {
  const environment = snapshot?.environment
  const nav = typeof navigator === 'undefined' ? undefined : navigator as Navigator & { deviceMemory?: number }
  const display = typeof screen === 'undefined' ? undefined : screen
  const ua = nav?.userAgent ?? ''
  const [os, device] = platformLabels(ua, nav?.maxTouchPoints)
  const media = (query: string) => typeof matchMedia === 'function' && matchMedia(query).matches
  const pointer = media('(pointer: fine)') ? 'Fine'
    : media('(pointer: coarse)') ? 'Coarse' : media('(pointer: none)') ? 'None' : unavailable
  const motion = media('(prefers-reduced-motion: reduce)') ? 'Reduced'
    : media('(prefers-reduced-motion: no-preference)') ? 'No preference' : unavailable
  const width = amount(display?.width, 1, 32768)
  const height = amount(display?.height, 1, 32768)
  const dimensions = width !== unavailable && height !== unavailable ? `${width} × ${height} CSS px` : unavailable
  const dpr = amount(typeof devicePixelRatio === 'number' ? devicePixelRatio : undefined, 0.1, 16, 2)
  const buildLabel = typeof __MIRA_BUILD__ === 'string' ? __MIRA_BUILD__.trim() : ''
  const buildFreeze = typeof __MIRA_FREEZE_ID__ === 'string' ? __MIRA_FREEZE_ID__.trim() : ''
  const buildCommit = typeof __MIRA_COMMIT__ === 'string' ? __MIRA_COMMIT__.trim() : ''
  const version = BUILD_VERSION_RE.test(buildLabel) ? buildLabel : unavailable
  const freezeId = BUILD_FREEZE_RE.test(buildFreeze) ? buildFreeze : unavailable
  const commit = BUILD_COMMIT_RE.test(buildCommit) ? buildCommit : unavailable
  const backend = mapped(BACKEND_LABELS, environment?.backend) ?? unavailable
  const memory = amount(environment?.memoryGB ?? nav?.deviceMemory, 0.1, 1024, 2)
  const lines = [
    `Version: ${version}${channel() === 'beta' ? ' (beta)' : ''}`, `Freeze build ID: ${freezeId}`, `Source commit: ${commit}`,
    `Browser: ${browserLabel(ua)}`, `OS: ${os} (as reported by the browser)`, `Device class: ${device}`,
    `Input: primary pointer ${pointer}; touch points ${amount(nav?.maxTouchPoints, 0, 128)}; motion ${motion}`,
    `Screen: ${dimensions}; DPR ${dpr}`,
    `Output canvas: ${pixels(renderSize?.canvas)}`, `World scene: ${pixels(renderSize?.scene)}`,
    `Logical cores: ${amount(nav?.hardwareConcurrency, 1, 4096)}`,
    `Memory estimate: ${memory === unavailable ? unavailable : memory + ' GB'} (as reported by the browser)`,
    `Renderer: ${backend}; reason: ${rendererReason(environment)}`,
    `Adapter: ${safeAdapter(environment)}; max texture dimension: ${amount(environment?.maxTextureSize, 1, 131072)}`,
  ]
  // Seasons (#602): off by default; named when on, since they move the sun at a fixed hour.
  const yearDays = Number(params.get('sun.yearDays')?.value ?? 0)
  if (yearDays > 0) lines.push(`Seasons: on, a year of ${Math.round(yearDays)} game days (sun.yearDays)`)
  const previews = betaPreviewSummary()
  if (previews !== undefined) lines.push(`In preview on beta: ${previews}`)
  if (environment?.deviceLost) lines.push('Graphics device or context loss recorded')
  if (snapshot) {
    const quality = snapshot.quality
    const level = LEVELS[quality.level]?.name ?? unavailable
    const easing = mapped(EASING_LABELS, quality.kind) ?? unavailable
    const reason = mapped(qualityReasons, snapshot.qualityReason) ?? unavailable
    lines.push(`Graphics quality: ${level} (level ${quality.level}); auto ${quality.auto ? 'on' : 'off'}; level ${snapshot.levelPinned ? 'pinned' : 'unpinned'}`)
    lines.push(`Quality easing: ${easing}; rung ${quality.rung + 1} of ${quality.rungs}; target ${quality.targetFps} FPS`)
    lines.push(`Display refresh: ${snapshot.displayHz ? `${snapshot.displayHz} Hz` : 'Measuring'}; frame rate cap ${frameCapHz() > 0 ? `${frameCapHz()} FPS` : 'none'}`)
    lines.push(`Thermal (host): ${thermalText()}`)
    lines.push(`Quality reason: ${reason}; automatic changes ${amount(snapshot.qualityChanges, 0, Number.MAX_SAFE_INTEGER)}; level changes ${amount(snapshot.qualityLevelChanges, 0, Number.MAX_SAFE_INTEGER)}`)
  } else {
    lines.push('Graphics quality: Unavailable')
  }
  return lines
}
