/**
 * Regression tests for #2085:
 *   1. Strict never-swap-in-view: bots stay hidden until real shell mounts, eliminating the
 *      Vehicle.whenUnseen deadlock while keeping the player vehicle playable.
 *   2. Infinite capped-backoff retries (1s -> 2s -> 4s -> 8s -> 15s cap) with clean dispose()
 *      timer cancellation across Buggy, Cyber, and Omega.
 *   3. Rate-limited smoked-glass warning toast on shell load failure (auto-clearing on recovery)
 *      and Diagnostics telemetry reporting mounted/loading/retrying/failures and last reason.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { diagnosticReport } from '../../src/core/diagnosticReport'
import type { PerformanceSnapshot } from '../../src/core/performance'
import { buildLadder } from '../../src/core/quality'
import {
  beginVehicleShell,
  getVehicleShellSnapshot,
  resetVehicleShellStatusForTests,
  sanitizeShellError,
  SHELL_RETRY_CAP_MS,
  shellRetryDelayMs,
  vehicleShellReportLine,
} from '../../src/core/vehicleShellStatus'
import { bindVehicleShellToast, VEHICLE_SHELL_TOAST_COOLDOWN_MS, VEHICLE_SHELL_TOAST_KEY } from '../../src/ui/ToastStack'
import { Cyber, CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import * as omegaShapes from '../../src/vehicles/omega/stockBase'
import type { BuggySkin } from '../../src/vehicles/skins/BuggySkin'
import { VehicleHidden } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)
beforeEach(() => {
  resetVehicleShellStatusForTests()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetVehicleShellStatusForTests()
})

type MockVehicleSkin = BuggySkin & {
  setSuspensionRestY(y: number): void
  setThrusters(): void
  setSolar(): void
}

function deferredSkin(): { skin: MockVehicleSkin; resolve: () => void; reject: (err: unknown) => void; disposed: () => boolean } {
  let resolve!: () => void
  let reject!: (err: unknown) => void
  let isDisposed = false
  const ready = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  const object = new THREE.Group()
  const skin: MockVehicleSkin = {
    object,
    ready,
    setWheel() {},
    setWings() {},
    setColors() {},
    setLights() {},
    setTyreScale() {},
    setSuspensionRestY() {},
    setPodRock() {},
    setThrusters() {},
    setSolar() {},
    dispose() { isDisposed = true },
  }
  return { skin, resolve, reject, disposed: () => isDisposed }
}

function makeSnapshot(): PerformanceSnapshot {
  const base = buildLadder(3)[0]
  return {
    visible: true,
    quality: { ...base, level: 4, rung: 0, rungs: 4, auto: false, targetFps: 60 },
    levelPinned: false,
    qualityReason: 'start',
    qualityChanges: 0,
    qualityLevelChanges: 0,
    history: [],
    recommendation: null,
    environment: {
      backend: 'webgpu',
      backendReason: 'webgpu',
      adapter: 'apple metal-3',
      adapterVendor: 'apple',
      adapterArchitecture: 'apple-gpu',
      memoryGB: 16,
      maxTextureSize: 8192,
      fallbackReason: null,
      deviceLost: null,
    },
    displayHz: 60,
  }
}

describe('shell retry backoff schedule (#2085)', () => {
  it('uses capped exponential backoff 1s -> 2s -> 4s -> 8s -> 15s cap', () => {
    expect(shellRetryDelayMs(1)).toBe(1000)
    expect(shellRetryDelayMs(2)).toBe(2000)
    expect(shellRetryDelayMs(3)).toBe(4000)
    expect(shellRetryDelayMs(4)).toBe(8000)
    expect(shellRetryDelayMs(5)).toBe(SHELL_RETRY_CAP_MS)
    expect(shellRetryDelayMs(6)).toBe(SHELL_RETRY_CAP_MS)
    expect(shellRetryDelayMs(25)).toBe(SHELL_RETRY_CAP_MS)
  })

  it('sanitizes failure reasons without leaking URLs or em/en dashes', () => {
    const clean = sanitizeShellError(new Error('Failed to fetch https://beta.mira.cc/assets/cyber-base.abc.glb?token=secret -- 503'))
    expect(clean).not.toContain('https://')
    expect(clean).not.toContain('token=secret')
    expect(clean).not.toContain('--')
    expect(clean).toContain('Failed to fetch')
  })
})

describe('strict hide-until-mounted for bots & zero whenUnseen deadlock (#2085)', () => {
  it('keeps a Cyber bot hidden while worldInView is true, mounts off-screen with no deadlock, then reveals cleanly', async () => {
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true
    const stub = deferredSkin()
    const bot = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, () => stub.skin)
    try {
      bot.isLocal = false
      bot.botDriven = true

      // Strictly hidden before mount so translucent fallback boxes never appear on screen.
      expect(bot.bodyReady).toBe(false)
      expect(bot.object.visible).toBe(false)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(VehicleHidden.unmounted)
      expect(bot.seen).toBe(false)

      // Physics still steps cleanly while hidden.
      h.step(bot, 3)
      expect(bot.body.isValid()).toBe(true)

      // Shell finishes loading while worldInView === true: mounts immediately without whenUnseen deadlock.
      stub.resolve()
      expect(await bot.waitForCoveredBody()).toBe(true)
      expect(bot.bodyReady).toBe(true)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(0)
      expect(bot.object.visible).toBe(true)
      expect(stub.skin.object.visible).toBe(true)
      expect(getVehicleShellSnapshot().mounted).toBe(1)
    } finally {
      bot.dispose()
      h.world.free()
    }
  })

  it('keeps a real CyberSkin bot hidden until mounted and reveals cleanly while worldInView is true', async () => {
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true
    const bot = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, () => new CyberSkin(CYBER_WHEELS))
    try {
      bot.isLocal = false
      bot.botDriven = true
      expect(bot.object.visible).toBe(false)
      expect(await bot.waitForCoveredBody()).toBe(true)
      expect(bot.bodyReady).toBe(true)
      expect(bot.object.visible).toBe(true)
      expect(bot.currentSkin?.object.visible).toBe(true)
    } finally {
      bot.dispose()
      h.world.free()
    }
  })

  it('keeps a Buggy bot hidden until its async skin mounts, while keeping the player vehicle visible and playable', async () => {
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true
    const botStub = deferredSkin()
    const playerStub = deferredSkin()
    const bot = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(6, 2, 0), 0, 'buggy', () => botStub.skin)
    const player = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 'buggy', () => playerStub.skin)
    try {
      bot.isLocal = false
      bot.botDriven = true
      player.isLocal = true
      player.botDriven = false

      expect(bot.object.visible).toBe(false)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(VehicleHidden.unmounted)
      // Player vehicle stays visible and playable even while its shell is still loading/retrying.
      expect(player.object.visible).toBe(true)
      expect(player.hiddenBy & VehicleHidden.unmounted).toBe(0)

      botStub.resolve()
      expect(await bot.waitForCoveredBody()).toBe(true)
      expect(bot.bodyReady).toBe(true)
      expect(bot.object.visible).toBe(true)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(0)
    } finally {
      bot.dispose()
      player.dispose()
      h.world.free()
    }
  })
})

describe('infinite capped-backoff retries & clean dispose() cancellation (#2085)', () => {
  it('retries Cyber past the old 5-attempt cap with capped exponential backoff until mounted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true

    let attempts = 0
    const bot = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, () => {
      attempts++
      const stub = deferredSkin()
      if (attempts <= 6) {
        queueMicrotask(() => stub.reject(new Error(`transient HTTP 503 #${attempts}`)))
      } else {
        queueMicrotask(() => stub.resolve())
      }
      return stub.skin
    })
    try {
      bot.isLocal = false
      bot.botDriven = true
      expect(bot.object.visible).toBe(false)

      // Attempt 1 fails -> schedules 1s retry.
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toBe(1)
      expect(getVehicleShellSnapshot().retrying).toBe(1)

      const expectedDelays = [1000, 2000, 4000, 8000, 15000, 15000]
      for (let i = 0; i < expectedDelays.length; i++) {
        await vi.advanceTimersByTimeAsync(expectedDelays[i] - 1)
        expect(attempts).toBe(i + 1)
        await vi.advanceTimersByTimeAsync(1)
        expect(attempts).toBe(i + 2)
      }

      // Attempt 7 succeeds (past the old SKIN_RETRIES = 5 limit).
      expect(await bot.waitForCoveredBody()).toBe(true)
      expect(bot.bodyReady).toBe(true)
      expect(bot.object.visible).toBe(true)
      const snap = getVehicleShellSnapshot()
      expect(snap.mounted).toBe(1)
      expect(snap.retrying).toBe(0)
      expect(snap.totalFailures).toBe(6)
    } finally {
      bot.dispose()
      h.world.free()
    }
  })

  it('cancels pending retry timers cleanly when Buggy or Cyber is disposed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = harness()
    let buggyAttempts = 0
    let cyberAttempts = 0

    const buggy = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 'buggy', () => {
      buggyAttempts++
      const stub = deferredSkin()
      queueMicrotask(() => stub.reject(new Error('offline')))
      return stub.skin
    })
    const cyber = new Cyber(h.game, h.terrain, new THREE.Vector3(6, 2, 0), 0, () => {
      cyberAttempts++
      const stub = deferredSkin()
      queueMicrotask(() => stub.reject(new Error('offline')))
      return stub.skin
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(buggyAttempts).toBe(1)
      expect(cyberAttempts).toBe(1)
      expect(getVehicleShellSnapshot().retrying).toBe(2)

      buggy.dispose()
      cyber.dispose()
      expect(getVehicleShellSnapshot().retrying).toBe(0)

      // Advancing well past several retry intervals must fire zero further attempts.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(buggyAttempts).toBe(1)
      expect(cyberAttempts).toBe(1)
    } finally {
      h.world.free()
    }
  })

  it('retries failed Omega GLB loads with capped backoff, keeps bot hidden until mounted, and cancels cleanly on dispose()', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('window', globalThis)
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true

    const [genBase, genDelta] = omegaShapes.generatedOmegaShape(1)
    const sculpt = genBase.clone()
    sculpt.name = 'omega-hybrid-source'

    let downloadCalls = 0
    vi.spyOn(omegaShapes, 'downloadOmegaShape').mockImplementation(async () => {
      downloadCalls++
      if (downloadCalls <= 3) throw new Error(`omega fetch failed #${downloadCalls}`)
    })
    vi.spyOn(omegaShapes, 'loadOmegaShape').mockImplementation(async () => {
      if (downloadCalls <= 3) throw new Error(`omega load failed #${downloadCalls}`)
      return [sculpt, genDelta]
    })

    const bot = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 1)
    try {
      bot.isLocal = false
      bot.botDriven = true
      expect(bot.object.visible).toBe(false)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(VehicleHidden.unmounted)

      // Initial attempt fails -> enters retry (1s -> 2s -> 4s).
      await vi.advanceTimersByTimeAsync(0)
      expect(downloadCalls).toBe(1)
      expect(bot.bodyReady).toBe(false)
      expect(bot.object.visible).toBe(false)
      expect(getVehicleShellSnapshot().retrying).toBe(1)

      await vi.advanceTimersByTimeAsync(1000)
      expect(downloadCalls).toBe(2)
      expect(bot.bodyReady).toBe(false)

      await vi.advanceTimersByTimeAsync(2000)
      expect(downloadCalls).toBe(3)
      expect(bot.bodyReady).toBe(false)

      await vi.advanceTimersByTimeAsync(4000)
      expect(downloadCalls).toBe(4)
      expect(await bot.waitForCoveredBody()).toBe(true)
      expect(bot.bodyReady).toBe(true)
      expect(bot.object.visible).toBe(true)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(0)
      expect(getVehicleShellSnapshot().retrying).toBe(0)
    } finally {
      bot.dispose()
    }

    // Separate Omega disposed while retrying must cancel its pending timer cleanly.
    let disposedCalls = 0
    vi.spyOn(omegaShapes, 'downloadOmegaShape').mockImplementation(async () => {
      disposedCalls++
      throw new Error('offline')
    })
    vi.spyOn(omegaShapes, 'loadOmegaShape').mockImplementation(async () => {
      throw new Error('offline')
    })
    const doomed = new Omega(h.game, h.terrain, new THREE.Vector3(10, 2, 0), 0, 2)
    await vi.advanceTimersByTimeAsync(0)
    expect(disposedCalls).toBe(1)
    expect(getVehicleShellSnapshot().retrying).toBe(1)
    doomed.dispose()
    expect(getVehicleShellSnapshot().retrying).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disposedCalls).toBe(1)
    h.world.free()
  })

  it('settles waitForCoveredBody() immediately on load failure without hanging while background retries keep running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('window', globalThis)
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true

    let cyberCalls = 0
    const cyberBot = new Cyber(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, () => {
      cyberCalls++
      const stub = deferredSkin()
      if (cyberCalls === 1) queueMicrotask(() => stub.reject(new Error('CDN 503')))
      else queueMicrotask(() => stub.resolve())
      return stub.skin
    })
    let buggyCalls = 0
    const buggyBot = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(6, 2, 0), 0, 'buggy', () => {
      buggyCalls++
      const stub = deferredSkin()
      if (buggyCalls === 1) queueMicrotask(() => stub.reject(new Error('CDN 503')))
      else queueMicrotask(() => stub.resolve())
      return stub.skin
    })

    const [genBase, genDelta] = omegaShapes.generatedOmegaShape(3)
    const sculpt = genBase.clone()
    sculpt.name = 'omega-hybrid-source'
    let omegaCalls = 0
    vi.spyOn(omegaShapes, 'downloadOmegaShape').mockImplementation(async () => {
      omegaCalls++
      if (omegaCalls === 1) throw new Error('CDN 503')
    })
    vi.spyOn(omegaShapes, 'loadOmegaShape').mockImplementation(async () => {
      if (omegaCalls === 1) throw new Error('CDN 503')
      return [sculpt, genDelta]
    })
    const omegaBot = new Omega(h.game, h.terrain, new THREE.Vector3(12, 2, 0), 0, 3)

    try {
      for (const bot of [cyberBot, buggyBot, omegaBot]) {
        bot.isLocal = false
        bot.botDriven = true
      }

      // Initial failure settles waitForCoveredBody() to false right away (no hang for untimed callers).
      const cyberWait = cyberBot.waitForCoveredBody()
      const buggyWait = buggyBot.waitForCoveredBody()
      const omegaWait = omegaBot.waitForCoveredBody()
      await vi.advanceTimersByTimeAsync(0)
      expect(await cyberWait).toBe(false)
      expect(await buggyWait).toBe(false)
      expect(await omegaWait).toBe(false)

      // All three bots stay hidden while retrying in the background.
      for (const bot of [cyberBot, buggyBot, omegaBot]) {
        expect(bot.bodyReady).toBe(false)
        expect(bot.object.visible).toBe(false)
      }
      expect(getVehicleShellSnapshot().retrying).toBe(3)

      // After the 1s backoff retry succeeds, all three mount cleanly off-screen and reveal.
      await vi.advanceTimersByTimeAsync(1000)
      for (const bot of [cyberBot, buggyBot, omegaBot]) {
        expect(bot.bodyReady).toBe(true)
        expect(bot.object.visible).toBe(true)
        expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(0)
        expect(await bot.waitForCoveredBody()).toBe(true)
      }
      expect(getVehicleShellSnapshot().retrying).toBe(0)
    } finally {
      cyberBot.dispose()
      buggyBot.dispose()
      omegaBot.dispose()
      h.world.free()
    }
  })

  it('lets a local player Omega fall back via ensureBody() in view on GLB error while keeping a bot Omega hidden', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('window', globalThis)
    const h = harness()
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true

    vi.spyOn(omegaShapes, 'downloadOmegaShape').mockRejectedValue(new Error('CDN 503'))
    vi.spyOn(omegaShapes, 'loadOmegaShape').mockRejectedValue(new Error('CDN 503'))

    const player = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 0)
    const bot = new Omega(h.game, h.terrain, new THREE.Vector3(10, 2, 0), 0, 0)
    try {
      player.isLocal = true
      player.botDriven = false
      bot.isLocal = false
      bot.botDriven = true

      const playerWait = player.waitForCoveredBody()
      const botWait = bot.waitForCoveredBody()
      await vi.advanceTimersByTimeAsync(0)
      expect(await playerWait).toBe(false)
      expect(await botWait).toBe(false)

      // On the first visible frame in play, the local player Omega mounts generatedOmegaShape cleanly
      // instead of staying stuck on the un-mounted stock box; the bot stays hidden and keeps retrying.
      player.update(1 / 60, 1)
      bot.update(1 / 60, 1)
      expect(player.bodyReady).toBe(true)
      expect(player.object.visible).toBe(true)
      expect(bot.bodyReady).toBe(false)
      expect(bot.object.visible).toBe(false)
      expect(bot.hiddenBy & VehicleHidden.unmounted).toBe(VehicleHidden.unmounted)
      expect(getVehicleShellSnapshot().retrying).toBe(1)
    } finally {
      player.dispose()
      bot.dispose()
      h.world.free()
    }
  })
})

describe('warning toast & Diagnostics telemetry (#2085)', () => {
  it('shows a rate-limited smoked-glass warning toast on failure and clears automatically on recovery', () => {
    let clock = 1000
    const calls: { text: string; key?: string; urgent?: boolean }[] = []
    const dismissed: string[] = []
    const unbind = bindVehicleShellToast(
      {
        show(text, options) {
          calls.push({ text, key: options?.key, urgent: options?.urgent })
          return calls.length
        },
        dismissKey(key) {
          dismissed.push(key)
        },
      },
      { now: () => clock },
    )

    try {
      const a = beginVehicleShell('cyber')
      const b = beginVehicleShell('omega')

      a.markRetrying(new Error('Failed to fetch'))
      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({
        text: 'Vehicle shell failed to load; retrying...',
        key: VEHICLE_SHELL_TOAST_KEY,
        urgent: true,
      })
      // Verify UI copy obeys prose rules (no em/en dashes or double hyphens).
      expect(calls[0].text).not.toMatch(/\u2014|\u2013|--/)

      // Repeat retry failure inside cooldown is rate-limited (no spam).
      clock += 2000
      a.markRetrying(new Error('Failed to fetch'))
      expect(calls).toHaveLength(1)

      // Second vehicle failing updates copy to plural in place.
      b.markRetrying(new Error('HTTP 503'))
      expect(calls).toHaveLength(2)
      expect(calls[1].text).toBe('Vehicle shells failed to load; retrying...')

      // After cooldown passes, a subsequent failure refreshes the active warning toast.
      clock += VEHICLE_SHELL_TOAST_COOLDOWN_MS + 100
      b.markRetrying(new Error('HTTP 503'))
      expect(calls).toHaveLength(3)

      // First vehicle recovers -> still 1 retrying, updates to singular; not dismissed yet.
      a.markMounted()
      expect(dismissed).toHaveLength(0)

      // Last retrying vehicle recovers -> warning toast clears automatically.
      b.markMounted()
      expect(dismissed).toEqual([VEHICLE_SHELL_TOAST_KEY])
    } finally {
      unbind()
    }
  })

  it('includes shell mounted/loading/retrying/failures and last failure reason in Diagnostics', () => {
    const a = beginVehicleShell('buggy')
    const b = beginVehicleShell('cyber')
    a.markMounted()
    b.markRetrying(new Error('HTTP 502 fetching https://beta.mira.cc/assets/cyber.glb'))

    const line = vehicleShellReportLine()
    expect(line).toBe('Vehicle shells: mounted 1, loading 0, retrying 1, failures 1 (last failure: cyber: HTTP 502 fetching asset)')

    const report = diagnosticReport(makeSnapshot(), 'buggy', ['cyber', 'cyber'], 'Rift', 'Rift', undefined, [])
    expect(report).toContain(line)

    b.markMounted()
    expect(vehicleShellReportLine()).toContain('Vehicle shells: mounted 2, loading 0, retrying 0, failures 1')
  })
})
