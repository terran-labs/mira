import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, camDistance, zoomLimits } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { PAUSE_DRAG_SLOP_PX, PAUSE_WHEEL_FADE_MS, PauseOrbitController } from '../../src/ui/pauseOrbit'

function makeController() {
  let now = 1000
  let paused = true
  const orbits: Array<[number, number]> = []
  const zooms: Array<[number, number, string]> = []
  const framingChanges: boolean[] = []
  const dragChanges: boolean[] = []
  let redraws = 0
  let nextRaf = 1
  const rafs = new Map<number, () => void>()
  let nextTimer = 1
  const timers = new Map<number, { fn: () => void; at: number }>()

  const ctrl = new PauseOrbitController({
    isPaused: () => paused,
    onOrbit: (dx, dy) => { orbits.push([dx, dy]); return true },
    onZoom: (dy, mode, src) => { zooms.push([dy, mode, src]); return true },
    onRedraw: () => { redraws++ },
    onFramingChange: f => framingChanges.push(f),
    onDragChange: d => dragChanges.push(d),
    now: () => now,
    scheduleFrame: fn => { const id = nextRaf++; rafs.set(id, fn); return id },
    cancelFrame: id => { rafs.delete(id) },
    setTimeoutFn: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: now + ms }); return id },
    clearTimeoutFn: id => { timers.delete(id) },
  })

  const flushRaf = () => {
    const list = [...rafs.values()]
    rafs.clear()
    for (const fn of list) fn()
  }
  const advance = (ms: number) => {
    now += ms
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) { timers.delete(id); entry.fn() }
    }
  }
  return {
    ctrl,
    setPaused: (v: boolean) => { paused = v },
    setNow: (v: number) => { now = v },
    getNow: () => now,
    orbits,
    zooms,
    framingChanges,
    dragChanges,
    getRedraws: () => redraws,
    pendingRafs: () => rafs.size,
    flushRaf,
    advance,
  }
}

describe('#487 PauseOrbitController', () => {
  it('keeps stationary click/tap resuming without fading the veil or orbiting', () => {
    const h = makeController()
    expect(h.ctrl.onPointerDown(1, 'mouse', 0, 200, 200, 1000)).toBe(true)
    // Micro-jitter within 5 px slop does not enter framing mode.
    expect(h.ctrl.onPointerMove(1, 203, 202, 1016)).toBe(false)
    h.ctrl.onPointerUp(1, 1040)
    expect(h.orbits).toHaveLength(0)
    expect(h.framingChanges).toEqual([])
    expect(h.dragChanges).toEqual([])
    expect(h.pendingRafs()).toBe(0)
    expect(h.ctrl.shouldIgnoreVeilClick(1045)).toBe(false)
  })

  it('fades veil on drag past slop, coalesces redraws to one rAF, restores veil on release, and suppresses click-to-resume', () => {
    const h = makeController()
    h.ctrl.onPointerDown(1, 'mouse', 0, 200, 200, 1000)
    // Drag past PAUSE_DRAG_SLOP_PX
    expect(h.ctrl.onPointerMove(1, 200 + PAUSE_DRAG_SLOP_PX + 15, 210, 1016)).toBe(true)
    expect(h.ctrl.isFraming).toBe(true)
    expect(h.framingChanges).toEqual([true])
    expect(h.orbits).toEqual([[20, 10]])
    expect(h.pendingRafs()).toBe(1)

    // Second pointermove before rAF fires coalesces into the same single rAF (zero wasted redraws).
    h.ctrl.onPointerMove(1, 230, 215, 1020)
    expect(h.orbits).toEqual([[20, 10], [10, 5]])
    expect(h.pendingRafs()).toBe(1)
    h.flushRaf()
    expect(h.getRedraws()).toBe(1)
    expect(h.pendingRafs()).toBe(0)

    // Releasing pointer restores veil and suppresses synthetic click on .pause-veil.
    h.ctrl.onPointerUp(1, 1060)
    expect(h.ctrl.isFraming).toBe(false)
    expect(h.framingChanges).toEqual([true, false])
    expect(h.dragChanges).toEqual([true, false])
    expect(h.ctrl.shouldIgnoreVeilClick(1070)).toBe(true)
    // After suppression window passes, stationary click resumes again.
    expect(h.ctrl.shouldIgnoreVeilClick(1600)).toBe(false)
  })

  it('restores the pause look on loss of focus without discarding the final camera redraw', () => {
    const h = makeController()
    h.ctrl.onPointerDown(1, 'touch', 0, 100, 200, 1000)
    h.ctrl.onPointerMove(1, 130, 210, 1020)
    h.setNow(1040)
    h.ctrl.cancelGesture()
    expect(h.dragChanges).toEqual([true, false])
    expect(h.ctrl.isFraming).toBe(false)
    expect(h.ctrl.shouldIgnoreVeilClick(1050)).toBe(true)
    expect(h.ctrl.onPointerMove(1, 140, 210, 1060)).toBe(false)
    h.flushRaf()
    expect(h.getRedraws()).toBe(1)
    expect(h.orbits).toEqual([[30, 10]])
  })

  it('handles wheel zoom with temporary veil fade and clean restore after scroll settles', () => {
    const h = makeController()
    expect(h.ctrl.onWheel(-120, 0, false, 1000)).toBe(true)
    expect(h.ctrl.isFraming).toBe(true)
    expect(h.zooms).toEqual([[-120, 0, 'wheel']])
    expect(h.dragChanges).toEqual([])
    h.flushRaf()
    expect(h.getRedraws()).toBe(1)

    // Still framing before timer finishes, then fades back in cleanly.
    h.advance(PAUSE_WHEEL_FADE_MS - 50)
    expect(h.ctrl.isFraming).toBe(true)
    h.advance(60)
    expect(h.ctrl.isFraming).toBe(false)
    expect(h.framingChanges).toEqual([true, false])
  })

  it('handles 2-finger touch pinch zoom and yields cleanly to 3+ finger gestures (#481)', () => {
    const h = makeController()
    h.ctrl.onPointerDown(10, 'touch', 0, 100, 200, 1000)
    h.ctrl.onPointerDown(11, 'touch', 0, 200, 200, 1010)
    expect(h.ctrl.isFraming).toBe(true)
    // Spread fingers apart from 100 px -> 150 px (negative deltaY = zoom in)
    h.ctrl.onPointerMove(11, 250, 200, 1025)
    expect(h.zooms).toHaveLength(1)
    expect(h.zooms[0][0]).toBeLessThan(0)
    expect(h.zooms[0][2]).toBe('pinch')
    h.flushRaf()
    expect(h.getRedraws()).toBe(1)

    // 3rd finger joins -> yields framing without unpausing
    h.ctrl.onPointerDown(12, 'touch', 0, 150, 300, 1040)
    expect(h.ctrl.isFraming).toBe(false)
    expect(h.ctrl.shouldIgnoreVeilClick(1050)).toBe(true)

    h.ctrl.reset()
    expect(h.ctrl.isFraming).toBe(false)
    expect(h.pendingRafs()).toBe(0)
  })
})

describe('#487 ChaseCamera paused orbit and zoom', () => {
  const savedDist = camDistance.value
  afterEach(() => {
    params.set(camDistance.def.id, savedDist)
    vi.unstubAllGlobals()
  })

  it('orbits around the frozen vehicle, clamps zoom within vehicle limits, and keeps ground clearance', () => {
    const listeners = new Map<string, Set<EventListener>>()
    const fakeEl = {
      addEventListener: (t: string, fn: EventListener) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t)!.add(fn) },
      removeEventListener: (t: string, fn: EventListener) => { listeners.get(t)?.delete(fn) },
      dispatchEvent: () => true,
    }
    vi.stubGlobal('window', fakeEl)
    vi.stubGlobal('document', { ...fakeEl, pointerLockElement: null })

    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, canvas: fakeEl, input: { suspended: false } } as unknown as Game
    const terrain = { heightAt: () => 0, liquidHeightAt: () => -50, liquidKindAt: () => null, size: 1000 }
    const chase = new ChaseCamera(game, terrain as never)

    const obj = new THREE.Object3D()
    obj.position.set(10, 2, 10)
    chase.target = obj
    chase.update(0.016)
    const beforePos = camera.position.clone()

    // Pause simulation (no update() calls while paused) and orbit horizontally.
    ;(game.input as { suspended: boolean }).suspended = true
    expect(chase.orbitWhilePaused(180, -30)).toBe(true)
    expect(camera.position.distanceTo(beforePos)).toBeGreaterThan(1)
    // Frozen vehicle position never moved.
    expect(obj.position.x).toBe(10)
    expect(obj.position.z).toBe(10)
    // Camera stays clear of terrain floor (y >= clearance).
    expect(camera.position.y).toBeGreaterThan(1.0)

    // Zoom in and out repeatedly: stays strictly clamped within zoomLimits.
    const [near, far] = zoomLimits(undefined)
    for (let i = 0; i < 40; i++) chase.zoomWhilePaused(-100, 0, 'wheel')
    expect(camDistance.value).toBeGreaterThanOrEqual(near - 1e-6)
    expect(camDistance.value).toBeLessThanOrEqual(near + 0.05)

    for (let i = 0; i < 80; i++) chase.zoomWhilePaused(100, 0, 'wheel')
    expect(camDistance.value).toBeGreaterThanOrEqual(far - 0.05)
    expect(camDistance.value).toBeLessThanOrEqual(far + 1e-6)

    // Framed distance and angle survive into normal resume with zero snap.
    const framedPos = camera.position.clone()
    ;(game.input as { suspended: boolean }).suspended = false
    chase.update(0.016)
    expect(camera.position.distanceTo(framedPos)).toBeLessThan(0.05)

    chase.dispose()
  })
})
