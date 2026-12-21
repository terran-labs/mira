import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginShaderTiming,
  clearShaderCoveredPredicate,
  coveredShaderWorkCount,
  endShaderTiming,
  lateShaderWorkCount,
  markShaderReveal,
  resetShaderDiagnostics,
  setShaderCoveredPredicate,
  shaderReportLines,
  shaderWorkCount,
} from '../../src/core/diagnosticShaders'
import { bugshotSections } from '../../src/ui/bugshot'
import '../../src/fx/post/params'

function recordBuild(kind: 'Node build' | 'Render pipeline' | 'Compute pipeline', start: number, durationMs: number): void {
  const phase = beginShaderTiming()
  endShaderTiming(kind, phase, start, start + durationMs)
}

afterEach(() => {
  resetShaderDiagnostics()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('post-reveal shader work split (#719)', () => {
  it('separates builds behind the quality veil from in-view post-reveal builds', () => {
    let now = 100
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    let applyingQuality = false
    let veilMounted = false
    const predicate = () => applyingQuality && veilMounted
    setShaderCoveredPredicate(predicate)

    // Pre-reveal startup builds belong to phase 0 only.
    recordBuild('Node build', 10, 4)
    recordBuild('Render pipeline', 20, 6)
    expect(shaderWorkCount()).toBe(2)
    expect(lateShaderWorkCount()).toBe(0)
    expect(coveredShaderWorkCount()).toBe(0)
    expect(shaderReportLines().some(line => line.startsWith('After first overlay fade (pending)'))).toBe(true)

    // Reveal the world.
    now = 100
    markShaderReveal()

    // Quality/vehicle preparation behind the veil: both flags must hold to count as covered.
    applyingQuality = true
    veilMounted = true
    recordBuild('Node build', 120, 8)
    recordBuild('Render pipeline', 130, 5)
    recordBuild('Compute pipeline', 140, 2)
    expect(lateShaderWorkCount()).toBe(0)
    expect(coveredShaderWorkCount()).toBe(3)
    expect(shaderWorkCount()).toBe(5)

    // Half-covered states (veil missing or applyingQuality false) match gl-error-probe: counted as in view.
    veilMounted = false
    recordBuild('Render pipeline', 200, 3)
    applyingQuality = false
    veilMounted = true
    recordBuild('Node build', 210, 4)
    expect(lateShaderWorkCount()).toBe(2)
    expect(coveredShaderWorkCount()).toBe(3)

    // Genuine build in open play after the veil closes.
    veilMounted = false
    const outerPhase = beginShaderTiming()
    const innerPhase = beginShaderTiming()
    endShaderTiming('Node build', innerPhase, 300, 305)
    endShaderTiming('Render pipeline', outerPhase, 298, 308)

    expect(lateShaderWorkCount()).toBe(4)
    expect(coveredShaderWorkCount()).toBe(3)
    expect(shaderWorkCount()).toBe(9)

    // Report splits "After first overlay fade" into "(in view)" and "(under the veil)",
    // while "Whole session" sums all three buckets.
    const report = shaderReportLines()
    const whole = report.find(l => l.startsWith('Whole session')) ?? ''
    const pre = report.find(l => l.startsWith('Before first overlay fade')) ?? ''
    const inView = report.find(l => l.startsWith('After first overlay fade (in view)')) ?? ''
    const covered = report.find(l => l.startsWith('After first overlay fade (under the veil)')) ?? ''
    expect(whole).toContain('Node build ×4')
    expect(whole).toContain('Render pipeline ×4')
    expect(whole).toContain('Compute pipeline ×1')
    expect(pre).toContain('Node build ×1')
    expect(pre).toContain('Render pipeline ×1')
    expect(inView).toContain('17.0 ms tracked wall time')
    expect(inView).toContain('Node build ×2')
    expect(inView).toContain('Render pipeline ×2')
    expect(covered).toContain('15.0 ms tracked wall time')
    expect(covered).toContain('Node build ×1')
    expect(covered).toContain('Render pipeline ×1')
    expect(covered).toContain('Compute pipeline ×1')

    // Bugshot / Diagnostics panel line reports in-view count apart from under-the-veil count.
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 900)
    vi.stubGlobal('devicePixelRatio', 2)
    const rows = bugshotSections(null, ['Seed 7'], new Date(0)).flat()
    expect(rows).toContain('Builds in view after reveal: 4 (3 under the veil)')

    // Clearing a non-matching predicate leaves the active one intact; clearing the active one removes it.
    clearShaderCoveredPredicate(() => false)
    applyingQuality = true
    veilMounted = true
    recordBuild('Node build', 400, 1)
    expect(coveredShaderWorkCount()).toBe(4)

    clearShaderCoveredPredicate(predicate)
    recordBuild('Node build', 410, 1)
    expect(lateShaderWorkCount()).toBe(5)
    expect(coveredShaderWorkCount()).toBe(4)
  })
})
