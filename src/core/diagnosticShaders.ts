type ShaderWork = 'Node build' | 'Render pipeline' | 'Compute pipeline'
type Phase = 0 | 1 | 2

type ShaderMaterial = {
  type?: string
  isShadowPassMaterial?: boolean
  transparent?: boolean
  userData?: { sharedShowroom?: boolean; glass?: boolean }
}
type ShaderObject = {
  parent?: ShaderObject | null
  isQuadMesh?: boolean
  isInstancedMesh?: boolean
  isSkinnedMesh?: boolean
  isSprite?: boolean
  geometry?: { attributes?: Record<string, unknown> }
  userData?: { vehicleColors?: unknown; clipmap?: unknown }
}
export type ShaderSource = {
  object?: ShaderObject | null
  material?: ShaderMaterial | null
  context?: { fullscreenPass?: boolean }
  compute?: unknown
}

const work: readonly ShaderWork[] = ['Node build', 'Render pipeline', 'Compute pipeline']
const topCount = 4

type Total = { calls: number; ms: number }
type SlowCall = { kind: ShaderWork; family: string; ms: number }
type PhaseStats = {
  totals: Record<ShaderWork, Total>
  wallMs: number
  slow: SlowCall[]
  smallest: number
}

function stats(): PhaseStats {
  return {
    totals: {
      'Node build': { calls: 0, ms: 0 },
      'Render pipeline': { calls: 0, ms: 0 },
      'Compute pipeline': { calls: 0, ms: 0 },
    },
    wallMs: 0,
    slow: Array.from({ length: topCount }, (): SlowCall => ({ kind: 'Node build', family: '', ms: 0 })),
    smallest: 0,
  }
}

const phases = [stats(), stats(), stats()] as const

function phaseCalls(row: PhaseStats): number {
  const t = row.totals
  return t['Node build'].calls + t['Render pipeline'].calls + t['Compute pipeline'].calls
}

/** Number of completed synchronous graph builds and pipeline requests since startup. */
export function shaderWorkCount(): number {
  return phaseCalls(phases[0]) + phaseCalls(phases[1]) + phaseCalls(phases[2])
}

/** Completed CPU build calls made in view since the first gameplay overlay faded (#719). */
export function lateShaderWorkCount(): number {
  return phaseCalls(phases[1])
}

/** Completed CPU build calls made behind the quality-change veil since the first gameplay overlay faded (#719). */
export function coveredShaderWorkCount(): number {
  return phaseCalls(phases[2])
}

let revealAt = Infinity
let depth = 0
let outerPhase: Phase = 0
let coveredPredicate: (() => boolean) | null = null

/**
 * Register the active scene-covered check matching tools/gl-error-probe.mjs
 * (`game.isApplyingQuality && qualityVeil mounted`), so builds prepared behind
 * the veil are tracked apart from in-view post-reveal builds (#719).
 */
export function setShaderCoveredPredicate(predicate: (() => boolean) | null): void {
  coveredPredicate = predicate
}

/** Clear the covered predicate only if `predicate` is still the registered one. */
export function clearShaderCoveredPredicate(predicate: () => boolean): void {
  if (coveredPredicate === predicate) coveredPredicate = null
}

/** Reset all counters and reveal state (used by unit tests). */
export function resetShaderDiagnostics(): void {
  for (const row of phases) {
    for (const kind of work) { row.totals[kind].calls = 0; row.totals[kind].ms = 0 }
    row.wallMs = 0
    row.smallest = 0
    for (const item of row.slow) { item.kind = 'Node build'; item.family = ''; item.ms = 0 }
  }
  revealAt = Infinity
  depth = 0
  outerPhase = 0
  coveredPredicate = null
}

/** The first gameplay overlay fade in this page session. Subsequent entries keep the split. */
export function markShaderReveal(): void {
  if (revealAt === Infinity) revealAt = performance.now()
}

export function beginShaderTiming(): Phase {
  const phase: Phase = revealAt === Infinity ? 0 : coveredPredicate?.() ? 2 : 1
  if (depth++ === 0) outerPhase = phase
  return phase
}

function shaderFamily(kind: ShaderWork, source?: ShaderSource): string {
  const material = source?.material
  const object = source?.object
  if (kind === 'Compute pipeline' || source?.compute) return 'Compute shader'
  if (material?.isShadowPassMaterial) return 'Shadow pass'
  if (object?.isQuadMesh || source?.context?.fullscreenPass) return 'Fullscreen pass'
  if (material?.userData?.sharedShowroom) return 'Shared vehicle showroom'

  const attributes = object?.geometry?.attributes
  if (attributes?.aPlantTint && attributes.aGround) return 'Ground cover'
  if (attributes?.volcanic && attributes.road) return 'Terrain surface'
  if (object?.userData?.clipmap) return 'Liquid surface'
  // The vehicle and its generated assemblies publish their paint through this marker.
  // Read its presence only, and cap the walk for unexpectedly deep object trees.
  for (let parent = object, levels = 0; parent && levels < 16; parent = parent.parent, levels++) {
    if (!parent.userData?.vehicleColors) continue
    if (material?.userData?.glass || material?.transparent) return 'Vehicle transparent material'
    if (object?.isInstancedMesh) return 'Vehicle instanced mesh'
    if (attributes?.surfaceId) return 'Vehicle packed surfaces'
    return 'Vehicle mesh'
  }

  if (object?.isInstancedMesh) return 'Instanced mesh'
  if (object?.isSkinnedMesh) return 'Skinned mesh'
  if (object?.isSprite) return 'Sprite'
  // Only fixed allowlisted output strings. Never retain scene objects or use any object's name.
  switch (material?.type) {
    case 'MeshPhysicalMaterial':
    case 'MeshPhysicalNodeMaterial': return 'Physical material'
    case 'MeshStandardMaterial':
    case 'MeshStandardNodeMaterial': return 'Standard material'
    case 'MeshBasicMaterial':
    case 'MeshBasicNodeMaterial': return 'Unlit material'
    case 'NodeMaterial': return 'Node material'
    default: return 'Other render material'
  }
}

export function endShaderTiming(kind: ShaderWork, phase: Phase, start: number, end: number, source?: ShaderSource): void {
  const valid = Number.isFinite(start) && Number.isFinite(end)
  // Calls are synchronous and paired in finally. Only the outer span contributes to
  // wall time. Counts and inclusive totals belong to the phase in which a call started.
  if (depth > 0 && --depth === 0 && valid) {
    if (revealAt === Infinity) {
      if (end > start) phases[0].wallMs += end - start
    } else if (start >= revealAt) {
      const postPhase: 1 | 2 = outerPhase === 2 ? 2 : 1
      if (end > start) phases[postPhase].wallMs += end - start
    } else {
      const preEnd = end < revealAt ? end : revealAt
      if (preEnd > start) phases[0].wallMs += preEnd - start
      if (end > revealAt) phases[coveredPredicate?.() ? 2 : 1].wallMs += end - revealAt
    }
  }

  const row = phases[phase]
  const ms = valid ? Math.max(0, end - start) : 0
  const total = row.totals[kind]
  total.calls++
  total.ms += ms

  const entry = row.slow[row.smallest]
  if (ms <= entry.ms) return
  entry.kind = kind
  entry.family = shaderFamily(kind, source)
  entry.ms = ms
  for (let i = 0; i < row.slow.length; i++) {
    if (row.slow[i].ms < row.slow[row.smallest].ms) row.smallest = i
  }
}

function summaryLine(title: string, ...rows: PhaseStats[]): string {
  let wallMs = 0
  for (let i = 0; i < rows.length; i++) wallMs += rows[i].wallMs
  const totals = work.map(kind => {
    let calls = 0, ms = 0
    for (let i = 0; i < rows.length; i++) {
      calls += rows[i].totals[kind].calls
      ms += rows[i].totals[kind].ms
    }
    return `${kind} ×${calls} / ${ms.toFixed(1)} ms`
  })
  return `${title} · ${wallMs.toFixed(1)} ms tracked wall time · ${totals.join(' · ')}`
}

function pushPhaseSection(lines: string[], title: string, row: PhaseStats): void {
  lines.push(summaryLine(title, row))
  for (const item of row.slow.slice().sort((a, b) => b.ms - a.ms)) {
    if (item.ms > 0) lines.push(`  Slow call · ${item.kind} · ${item.family} · ${item.ms.toFixed(1)} ms`)
  }
}

/** Allocate report text only when Copy diagnostics asks for it. */
export function shaderReportLines(): string[] {
  const lines = [
    'Shader work since renderer hooks were installed (CPU elapsed)',
    'Per-kind totals are inclusive and assigned by call start. Tracked wall time counts nested calls once.',
    'Async graph builds, deferred compile completion, and GPU execution are excluded.',
    summaryLine('Whole session', phases[0], phases[1], phases[2]),
  ]
  pushPhaseSection(lines, 'Before first overlay fade', phases[0])
  if (revealAt === Infinity) {
    pushPhaseSection(lines, 'After first overlay fade (pending)', phases[1])
  } else {
    pushPhaseSection(lines, 'After first overlay fade (in view)', phases[1])
    pushPhaseSection(lines, 'After first overlay fade (under the veil)', phases[2])
  }
  return lines
}
