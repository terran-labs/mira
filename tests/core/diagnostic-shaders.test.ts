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
import { Shell } from '../../src/ui/Shell'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'
import '../../src/fx/post/params'

function recordBuild(kind: 'Node build' | 'Render pipeline' | 'Compute pipeline', start: number, durationMs: number): void {
  const phase = beginShaderTiming()
  endShaderTiming(kind, phase, start, start + durationMs)
}

afterEach(() => {
  vi.useRealTimers()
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

    // Report splits "After first overlay fade" into "(in view)" and "(behind cover)",
    // while "Whole session" sums all three buckets.
    const report = shaderReportLines()
    const whole = report.find(l => l.startsWith('Whole session')) ?? ''
    const pre = report.find(l => l.startsWith('Before first overlay fade')) ?? ''
    const inView = report.find(l => l.startsWith('After first overlay fade (in view)')) ?? ''
    const covered = report.find(l => l.startsWith('After first overlay fade (behind cover)')) ?? ''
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

    // Bugshot / Diagnostics panel line reports in-view count apart from behind-cover count.
    vi.stubGlobal('window', {})
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 900)
    vi.stubGlobal('devicePixelRatio', 2)
    const rows = bugshotSections(null, ['Seed 7'], new Date(0)).flat()
    expect(rows).toContain('Builds in view after reveal: 4 (3 behind cover)')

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

describe('second world loading screen counts as behind cover (#1079)', () => {
  // Bug it catches: entering a second world in the same tab (with flight or without flight)
  // counted every shader and pipeline compiled behind its loading screen as "Builds in view",
  // inflating the Diagnostics and Copy diagnostics readouts from ~2 to 450+.
  function loadingAudio() {
    const release = vi.fn()
    return {
      release,
      holdLoadingAudio: vi.fn((_options?: { descentSeconds?: number }) => release),
      cutLoadingFade: vi.fn(),
      roomArrival: vi.fn((reveal: () => void) => reveal()),
    }
  }

  function makeShell() {
    const overlay = Object.assign(new EventTarget(), { hidden: false, inert: false, style: { opacity: '', transition: '', removeProperty(prop: string) { if (prop === 'opacity') this.opacity = ''; if (prop === 'transition') this.transition = '' } } })
    const galaxy = Object.assign(Object.create(Galaxy.prototype), {
      active: true,
      gl: { isContextLost: () => false },
      options: { worlds: [{ id: 'alpine' }] },
      setSurfaceWorld: vi.fn(),
      choose: vi.fn(),
      lookOf: vi.fn(),
      present: { now: 600 },
      target: [0, 0, 0],
      startReturn: vi.fn(),
      home: vi.fn(),
    })
    const shell = Object.assign(Object.create(Shell.prototype), {
      started: true,
      menuVisible: true,
      roomInput: { value: '' },
      game: { holdDraws: false, isApplyingQuality: false },
      ground: { staged: false },
      overlay,
      qualityVeil: null,
      audio: loadingAudio(),
      element: { classList: { add: vi.fn(), remove: vi.fn() } },
      galaxy,
      abort: new AbortController(),
      descentPose: vi.fn(() => vi.fn()),
      waitForEntryWorld: vi.fn(async () => {}),
      warmEntryGraphics: vi.fn(async () => {}),
      releaseCursor: vi.fn(),
      closeMenu: vi.fn(() => {
        shell.menuVisible = false
        shell.overlay.hidden = true
      }),
      showHelp: vi.fn(),
    })
    return { shell, galaxy }
  }

  it('keeps second-world descent loading builds out of in-view and counts post-reveal builds in view', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16))
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { hidden: false, getElementById: () => null })
    const input = new EventTarget()
    vi.stubGlobal('addEventListener', input.addEventListener.bind(input))
    vi.stubGlobal('window', {})
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 900)
    vi.stubGlobal('devicePixelRatio', 2)

    const { shell, galaxy } = makeShell()
    vi.spyOn(galaxy, 'descend').mockResolvedValue(true)
    setShaderCoveredPredicate(() => Boolean((shell as { isShaderCovered?: () => boolean }).isShaderCovered?.()))

    // First world already revealed earlier in this tab.
    markShaderReveal()
    recordBuild('Render pipeline', 100, 3)
    expect(lateShaderWorkCount()).toBe(1)
    expect(coveredShaderWorkCount()).toBe(0)

    // Enter second world with flight: builds during warmEntryGraphics run behind cover.
    shell.warmEntryGraphics.mockImplementation(async () => {
      recordBuild('Node build', 200, 5)
      recordBuild('Render pipeline', 210, 4)
      recordBuild('Compute pipeline', 220, 2)
    })
    const entering = shell.descent('alpine', () => true)
    await vi.runAllTimersAsync()
    await entering

    expect(lateShaderWorkCount()).toBe(1)
    expect(coveredShaderWorkCount()).toBe(3)

    // Work after the second world appears still counts as in view.
    recordBuild('Node build', 500, 6)
    expect(lateShaderWorkCount()).toBe(2)
    expect(coveredShaderWorkCount()).toBe(3)

    // Copy diagnostics and Bugshot split the numbers identically.
    const report = shaderReportLines()
    const inView = report.find(l => l.startsWith('After first overlay fade (in view)')) ?? ''
    const behindCover = report.find(l => l.startsWith('After first overlay fade (behind cover)')) ?? ''
    expect(inView).toContain('Node build ×1')
    expect(inView).toContain('Render pipeline ×1')
    expect(behindCover).toContain('Node build ×1')
    expect(behindCover).toContain('Render pipeline ×1')
    expect(behindCover).toContain('Compute pipeline ×1')

    const rows = bugshotSections(null, ['Alpine'], new Date(0)).flat()
    expect(rows).toContain('Builds in view after reveal: 2 (3 behind cover)')
    vi.useRealTimers()
  })

  it('keeps second-world non-flight loading builds out of in-view and counts post-reveal builds in view', async () => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 900)
    vi.stubGlobal('devicePixelRatio', 2)

    const { shell } = makeShell()
    setShaderCoveredPredicate(() => Boolean((shell as { isShaderCovered?: () => boolean }).isShaderCovered?.()))

    markShaderReveal()
    shell.warmEntryGraphics.mockImplementation(async () => {
      recordBuild('Node build', 200, 4)
      recordBuild('Render pipeline', 210, 3)
    })

    await shell.enterWithoutFlight(() => true)
    expect(lateShaderWorkCount()).toBe(0)
    expect(coveredShaderWorkCount()).toBe(2)

    // After closeMenu reveals the second world, new builds count as in view.
    recordBuild('Render pipeline', 300, 5)
    expect(lateShaderWorkCount()).toBe(1)
    expect(coveredShaderWorkCount()).toBe(2)

    const report = shaderReportLines()
    const inView = report.find(l => l.startsWith('After first overlay fade (in view)')) ?? ''
    const behindCover = report.find(l => l.startsWith('After first overlay fade (behind cover)')) ?? ''
    expect(inView).toContain('Render pipeline ×1')
    expect(behindCover).toContain('Node build ×1')
    expect(behindCover).toContain('Render pipeline ×1')
    expect(bugshotSections(null, ['Alpine'], new Date(0)).flat()).toContain('Builds in view after reveal: 1 (2 behind cover)')
  })

  it('never treats half-covered loading states as covered', () => {
    const { shell } = makeShell()
    setShaderCoveredPredicate(() => Boolean((shell as { isShaderCovered?: () => boolean }).isShaderCovered?.()))
    markShaderReveal()

    // holdDraws true while overlay is hidden: not covered.
    shell.game.holdDraws = true
    shell.overlay.hidden = true
    recordBuild('Node build', 100, 2)

    // holdDraws true while overlay has faded transparent: not covered.
    shell.overlay.hidden = false
    shell.overlay.style.opacity = '0'
    recordBuild('Render pipeline', 110, 2)

    // overlay visible while holdDraws is false: not covered.
    shell.game.holdDraws = false
    shell.overlay.style.opacity = ''
    recordBuild('Compute pipeline', 120, 2)

    expect(lateShaderWorkCount()).toBe(3)
    expect(coveredShaderWorkCount()).toBe(0)
  })
})
