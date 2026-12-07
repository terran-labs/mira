import { describe, expect, it, vi } from 'vitest'
import { LongFrames } from '../../src/core/longFrames'

describe('long frame diagnostics', () => {
  it('assigns work between callbacks to the interval it delayed and discards hidden time', () => {
    const recorder = new LongFrames()
    recorder.begin(0, 7, 'webgpu', 2, 'buggy')
    recorder.finish(6)
    recorder.event('Swap')
    recorder.end('Vehicle creation', recorder.start())
    recorder.renderContext('playing', 'jet')
    recorder.begin(60, 8, 'webgpu', 2, 'jet')
    recorder.pause()
    recorder.begin(600, 9, 'webgpu', 2, 'jet')
    const { frames, cursor } = recorder.read()
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ frame: 7, intervalMs: 60, callbackMs: 6, events: ['Swap'],
      vehicle: 'buggy', warmVehicle: 'jet', spans: [{ name: 'Vehicle creation', calls: 1 }] })
    expect(recorder.read(cursor).frames).toEqual([])
  })

  it('counts overlapping spans once and separates overlay, background and returning frames', () => {
    const recorder = new LongFrames()
    const now = vi.spyOn(performance, 'now')
    try {
      recorder.begin(0, 1, 'webgpu', 3, 'buggy')
      recorder.renderContext('playing')
      recorder.finish(5)
      now.mockReturnValue(13)
      recorder.end('Nested draw', 10)
      now.mockReturnValue(20)
      recorder.end('Covered work', 8)
      recorder.begin(70, 2, 'webgpu', 3, 'buggy')
      recorder.renderContext('covered')
      recorder.begin(150, 3, 'webgpu', 3, 'buggy')
      recorder.renderContext('playing')
      recorder.focusChanged(false, 160)
      recorder.begin(250, 4, 'webgpu', 3, 'buggy')
      recorder.focusChanged(true, 260)
      recorder.renderContext('playing')
      recorder.begin(350, 5, 'webgpu', 3, 'buggy')
      const frames = recorder.read().frames
      expect(frames[0]).toMatchObject({ accountedMs: 17, unaccountedMs: 53 })
      expect(frames.slice(2).map(f => f.focus)).toEqual(['background', 'returning to foreground'])
      const report = recorder.playReportLines(350).join('\n')
      expect(report).toContain('In play: 1 frames')
      expect(report).toContain('Lobby or entry overlay: 1 frames')
      expect(report).toContain('Excluded background or focus-return long frames: 2')
    } finally { now.mockRestore() }
  })

  it('reports overwritten records to a slow probe without duplicating newer frames', () => {
    const recorder = new LongFrames()
    for (let i = 0; i <= 600; i++) recorder.begin(i * 50, i, 'webgl', 1, 'buggy')
    const report = recorder.read()
    expect(report.lost).toBeGreaterThan(0)
    expect(report.frames.length + report.lost).toBe(report.cursor)
    expect(recorder.read(599).frames.map(f => f.sequence)).toEqual([600])
  })
})

it('keeps five actual predecessors including short frames and never substitutes later work', () => {
  const recorder = new LongFrames()
  let t = 0
  for (let frame = 1; frame <= 10; frame++) {
    recorder.begin(t, frame, 'webgpu', 5, 'buggy')
    recorder.renderContext('playing')
    recorder.resources(frame < 6 ? 1 : 2, 1, 'graph', frame === 6 ? 1 : 0, null)
    if (frame === 6) {
      recorder.event('sky bake')
      recorder.recordSpan('Sky system', t, t + 3)
    }
    t += frame === 7 ? 100 : 12
  }
  const { spikes, ranked } = recorder.hitchReport()
  expect(spikes).toHaveLength(1)
  expect(spikes[0].breadcrumbs.map(b => b.frame)).toEqual([2, 3, 4, 5, 6])
  expect(spikes[0].breadcrumbs.at(-1)).toMatchObject({ intervalMs: 12, captures: 2, pipelinesFresh: 1,
    spans: [{ name: 'Sky system', ms: 3 }], events: ['sky bake'] })
  expect(ranked).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Sky environment capture', relation: 'preceding frame' })]))
  expect(recorder.readHitchIntervals(5).frames.map(f => f.intervalMs)).toEqual([12, 100, 12, 12])
  recorder.pause()
  recorder.begin(t + 5000, 11, 'webgpu', 5, 'buggy')
  recorder.renderContext('playing')
  recorder.begin(t + 6100, 12, 'webgpu', 5, 'buggy')
  expect(recorder.hitchReport()).toMatchObject({ foregroundGameplayFreezesOver1000Ms: 1 })
  expect(recorder.hitchReport().spikes.at(-1)?.breadcrumbs).toEqual([])
})

it('excludes hidden and focus-return frames from the raw benchmark cursor and freeze count', () => {
  const recorder = new LongFrames()
  recorder.begin(0, 1, 'webgl', 2, 'buggy')
  recorder.renderContext('playing')
  recorder.focusChanged(false, 3)
  recorder.begin(2000, 2, 'webgl', 2, 'buggy')
  recorder.renderContext('playing')
  recorder.focusChanged(true, 2100)
  recorder.begin(3200, 3, 'webgl', 2, 'buggy')
  recorder.renderContext('playing')
  recorder.begin(3216, 4, 'webgl', 2, 'buggy')
  expect(recorder.readHitchIntervals()).toEqual({ cursor: 1, lost: 0, frames: [{ sequence: 1, frame: 3, startMs: 3200, intervalMs: 16 }] })
  expect(recorder.hitchReport().foregroundGameplayFreezesOver1000Ms).toBe(0)
})

it.each([false, true])('chooses a single browser observer when LoAF registration rejects = %s', rejectLoaf => {
  const attempts: string[] = []
  const disconnect = vi.fn()
  class Observer {
    static supportedEntryTypes = ['long-animation-frame', 'longtask']
    disconnect = disconnect
    observe({ type }: { type: string }) {
      attempts.push(type)
      if (rejectLoaf && type === 'long-animation-frame') throw new Error('Unsupported entry type')
    }
    takeRecords() { return [] }
  }
  vi.stubGlobal('PerformanceObserver', Observer)
  try {
    const recorder = new LongFrames(true)
    expect(attempts).toEqual(rejectLoaf ? ['long-animation-frame', 'longtask'] : ['long-animation-frame'])
    expect(disconnect).toHaveBeenCalledTimes(rejectLoaf ? 1 : 0)
    expect(recorder.hitchReport().coverage.observedTypes).toEqual([rejectLoaf ? 'longtask' : 'long-animation-frame'])
  } finally { vi.unstubAllGlobals() }
})

it('joins late browser delivery and queue completion to the original frame without overlapping probes', async () => {
  let deliver!: () => void
  class Observer {
    static supportedEntryTypes = ['longtask']
    constructor(cb: (list: { getEntries(): unknown[] }) => void) {
      deliver = () => cb({ getEntries: () => [{ entryType: 'longtask', startTime: 10, duration: 85 }] })
    }
    observe() {}
    takeRecords() { return [] }
  }
  vi.stubGlobal('PerformanceObserver', Observer)
  let done!: () => void
  const wait = vi.fn(() => new Promise<void>(resolve => { done = resolve }))
  const clock = vi.spyOn(performance, 'now').mockReturnValue(5)
  try {
    const recorder = new LongFrames(true)
    recorder.begin(0, 1, 'webgpu', 5, 'buggy')
    recorder.renderContext('playing')
    recorder.probeQueue({ onSubmittedWorkDone: wait } as unknown as GPUQueue)
    recorder.begin(300, 2, 'webgpu', 5, 'buggy')
    recorder.renderContext('playing')
    recorder.probeQueue({ onSubmittedWorkDone: wait } as unknown as GPUQueue)
    expect(wait).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(310)
    deliver()
    done()
    await Promise.resolve()
    expect(recorder.hitchReport().spikes[0]).toMatchObject({ frame: 1, gpuQueueMs: 305, gpuQueueFrame: 1,
      browserEntries: [{ type: 'longtask', startMs: 10, durationMs: 85, deliveredFrame: 2, deliveredMs: 310 }] })
  } finally { clock.mockRestore(); vi.unstubAllGlobals() }
})
