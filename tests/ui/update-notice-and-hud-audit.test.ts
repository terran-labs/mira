import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateNotice } from '../../src/ui/updates/UpdateNotice'
import {
  consumeLocalReloadView,
  consumeUpdateReload,
  hasPendingUpdateReload,
  reloadForUpdate,
  rememberLocalReloadView,
} from '../../src/ui/updates/updateReload'
import { PlayerPanel } from '../../src/ui/players/PlayerPanel'
import { CockpitZoomHud } from '../../src/ui/CockpitZoomHud'
import { bearing, compassPoint } from '../../src/ui/inspector/FocusHud'
import { raceDirection, raceSeconds } from '../../src/ui/raceModel'
import { MatchHud } from '../../src/ui/MatchHud'
import { AccessoryControls } from '../../src/ui/AccessoryControls'
import { camRideFov, opticalFov } from '../../src/core/ChaseCamera'
import { emptyInput } from '../../src/core/Input'
import { params } from '../../shared/params'
import type { RaceState } from '../../shared/protocol'
import type { SessionPlayer } from '../../src/ui/Scoreboard'

class NoticeElement extends EventTarget {
  innerHTML = ''
  textContent = ''
  hidden = false
  classList = { toggle() { return false } }
  setAttribute() {}
  private children = new Map<string, NoticeElement>()
  querySelector(selector: string): NoticeElement {
    if (!this.children.has(selector)) this.children.set(selector, new NoticeElement())
    return this.children.get(selector)!
  }
}

class StubClassList {
  private readonly set = new Set<string>()
  add(...names: string[]) { for (const n of names) this.set.add(n) }
  remove(...names: string[]) { for (const n of names) this.set.delete(n) }
  toggle(name: string, force?: boolean) {
    const on = force === undefined ? !this.set.has(name) : force
    if (on) this.set.add(name); else this.set.delete(name)
    return on
  }
  contains(name: string) { return this.set.has(name) }
}

class StubElement extends EventTarget {
  className = ''
  textContent = ''
  innerHTML = ''
  hidden = false
  id = ''
  title = ''
  max = 0
  value = 0
  type = ''
  isConnected = true
  dataset: Record<string, string> = {}
  style: Record<string, unknown> = {
    left: '',
    top: '',
    bottom: '',
    transform: '',
    setProperty: vi.fn(),
    removeProperty: vi.fn(),
  }
  classList = new StubClassList()
  children: StubElement[] = []
  parentElement: StubElement | null = null
  private attrs = new Map<string, string>()
  private captured = new Set<number>()
  onclick?: () => void
  onpointerdown?: (event: unknown) => void
  onpointermove?: (event: unknown) => void
  onpointerup?: (event: unknown) => void
  onpointercancel?: (event: unknown) => void
  onlostpointercapture?: (event: unknown) => void
  onpointerleave?: (event: unknown) => void
  get firstElementChild(): StubElement | null { return this.children[0] ?? null }
  get lastElementChild(): StubElement | null { return this.children.at(-1) ?? null }
  append(...nodes: (StubElement | string)[]) {
    for (const node of nodes) {
      if (node instanceof StubElement) { node.parentElement = this; this.children.push(node) }
    }
  }
  replaceChildren(...nodes: (StubElement | string)[]) {
    for (const child of this.children) { child.parentElement = null; child.isConnected = false }
    this.children = []
    this.append(...nodes)
  }
  setAttribute(name: string, val: string) { this.attrs.set(name, val) }
  getAttribute(name: string) { return this.attrs.get(name) ?? null }
  removeAttribute(name: string) { this.attrs.delete(name) }
  setPointerCapture(id: number) { this.captured.add(id) }
  releasePointerCapture(id: number) { this.captured.delete(id) }
  hasPointerCapture(id: number) { return this.captured.has(id) }
  getBoundingClientRect() { return { left: 10, right: 90, top: 20, bottom: 50, width: 80, height: 30 } }
  blur() {}
  remove() { this.isConnected = false; this.parentElement = null }
}

class StubButton extends StubElement {}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('UpdateNotice & updateReload dev/reload coordination (about-updates + #753)', () => {
  it('queues What\'s New on explicit versioned update reload in DEV without breaking #753 F5/HMR reloads', async () => {
    vi.stubEnv('DEV', true)
    const storage = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      setItem: (k: string, v: string) => storage.set(k, v),
      getItem: (k: string) => storage.get(k) ?? null,
      removeItem: (k: string) => storage.delete(k),
    })
    vi.stubGlobal('document', { createElement: () => new NoticeElement() })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')))

    // 1. Ordinary dev reload (#753): rememberLocalReloadView survives consumeUpdateReload() and restores once.
    const href = 'http://127.0.0.1:5173/?room=test'
    const view = { destination: 'alpine', panel: 'settings' as const }
    rememberLocalReloadView(href, view)
    expect(hasPendingUpdateReload()).toBe(false)
    expect(consumeUpdateReload()).toBe(false)
    expect(consumeLocalReloadView(href, true)).toEqual(view)
    expect(consumeLocalReloadView(href, true)).toBeUndefined()

    // 2. Explicit versioned update banner click in DEV records SHOW_UPDATES = '1' and survives pagehide guard.
    const reload = vi.fn()
    const notice = new UpdateNotice(new AbortController().signal, undefined, reload)
    await notice.show('26.12.2209')
    notice.banner.querySelector('.update-reload')!.dispatchEvent(new Event('click'))
    expect(reload).toHaveBeenCalledOnce()
    expect(hasPendingUpdateReload()).toBe(true)
    expect(consumeUpdateReload()).toBe(true)
    expect(hasPendingUpdateReload()).toBe(false)
    expect(consumeUpdateReload()).toBe(false)
  })

  it('guards DEV pagehide and main.ts boot ordering so explicit updates open What\'s New while F5 keeps #753', () => {
    const shell = readFileSync('src/ui/Shell.ts', 'utf8')
    const main = readFileSync('src/main.ts', 'utf8')
    expect(shell).toContain('if (event.persisted || hasPendingUpdateReload()) return')
    expect(main).toContain('const showUpdates = consumeUpdateReload()')
    expect(main).toContain('const localView = !showUpdates && import.meta.env.DEV ? consumeLocalReloadView(location.href, reloaded) : undefined')
  })
})

describe('PlayerPanel resilience across transient WebSocket reconnects', () => {
  it('stays open across transient disconnect, refreshes on reconnect, and closes on real leave or world exit', () => {
    const panel = Object.create(PlayerPanel.prototype) as Record<string, unknown>
    const close = vi.fn(() => { (panel.element as { hidden: boolean }).hidden = true; panel.id = null })
    const render = vi.fn()
    const place = vi.fn()
    const p2: SessionPlayer = { id: 2, name: 'Scout', bot: false, self: false, king: false, host: false, score: 0, it: false, paused: false, muted: false }
    const p3: SessionPlayer = { id: 3, name: 'Nova', bot: false, self: false, king: false, host: false, score: 0, it: false, paused: false, muted: false }
    const anchorOld = {} as HTMLButtonElement
    const anchorNew = {} as HTMLButtonElement
    Object.assign(panel, {
      id: 2,
      element: { hidden: false },
      player: p2,
      anchor: anchorOld,
      close,
      render,
      place,
    })

    // Brief WS drop while still in world: preserveOnDisconnect = true keeps panel open.
    ;(panel as unknown as PlayerPanel).update(undefined, () => null, true)
    expect(close).not.toHaveBeenCalled()
    expect(panel.id).toBe(2)

    // Reconnect with player 2 still present: refreshes in place with new anchor.
    const updatedP2 = { ...p2, paused: true }
    ;(panel as unknown as PlayerPanel).update([updatedP2, p3], id => id === 2 ? anchorNew : null, false)
    expect(close).not.toHaveBeenCalled()
    expect(panel.player).toBe(updatedP2)
    expect(panel.anchor).toBe(anchorNew)
    expect(render).toHaveBeenCalledTimes(1)
    expect(place).toHaveBeenCalledTimes(1)

    // Player 2 genuinely leaves once connected: closes cleanly.
    ;(panel as unknown as PlayerPanel).update([p3], () => null, false)
    expect(close).toHaveBeenCalledWith(false)

    // World exit / detached (preserveOnDisconnect = false) with undefined roster closes immediately.
    panel.id = 3
    ;(panel.element as { hidden: boolean }).hidden = false
    close.mockClear()
    ;(panel as unknown as PlayerPanel).update(undefined, () => null, false)
    expect(close).toHaveBeenCalledWith(false)
  })

  it('closes PlayerPanel on hidePlayControls (world exit) and passes reconnecting in refreshSessionPlayers', () => {
    const shell = readFileSync('src/ui/Shell.ts', 'utf8')
    expect(shell).toMatch(/private hidePlayControls\(\): void \{\s*this\.skyTooltip\?\.hide\(\)\s*this\.playerPanel\?\.close\(false\)/)
    expect(shell).toContain('const reconnecting = Boolean(net && !net.connected && this.started && !this.menuVisible)')
    expect(shell).toContain('this.playerPanel?.update(players, id => this.hudBoard.nameButton(id), reconnecting)')
  })
})

describe('Controls & HUD edge-case audit guards', () => {
  it('CockpitZoomHud ignores non-finite FOV and cancels drag/capture on lostpointercapture, blur, hide, and dispose', () => {
    const win = new EventTarget()
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      pointerLockElement: null,
      createElement: (name: string) => name === 'button' ? new StubButton() : new StubElement(),
    })
    vi.stubGlobal('HTMLButtonElement', StubButton)
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    const prevFov = camRideFov.value
    try {
      const hud = new CockpitZoomHud()
      const root = hud.element as unknown as StubElement
      const [readout, tape] = root.children
      hud.update(true, 1, 70)
      expect(readout.textContent).toBe('1.0×')
      const validTransform = tape.style.transform

      // Non-finite or non-positive FOV never corrupts readout or transform.
      for (const bad of [NaN, Infinity, -Infinity, 0, -10]) {
        hud.update(true, 1, bad)
        expect(readout.textContent).toBe('1.0×')
        expect(tape.style.transform).toBe(validTransform)
      }

      // Start drag -> capture acquired -> lostpointercapture releases and stops subsequent moves.
      const stopPropagation = vi.fn()
      root.onpointerdown?.({ isPrimary: true, button: 0, pointerId: 7, clientX: 100, stopPropagation })
      root.onpointermove?.({ pointerId: 7, clientX: 48 })
      expect(root.hasPointerCapture(7)).toBe(true)
      const zoomedFov = camRideFov.value
      expect(zoomedFov).not.toBe(70)
      root.onlostpointercapture?.({ pointerId: 7 })
      expect(root.hasPointerCapture(7)).toBe(false)
      root.onpointermove?.({ pointerId: 7, clientX: 200 })
      expect(camRideFov.value).toBe(zoomedFov)

      // Start drag again -> window blur releases capture and cancels drag.
      params.set(camRideFov.def.id, opticalFov(1))
      root.onpointerdown?.({ isPrimary: true, button: 0, pointerId: 8, clientX: 100, stopPropagation })
      root.onpointermove?.({ pointerId: 8, clientX: 60 })
      expect(root.hasPointerCapture(8)).toBe(true)
      const afterDrag2 = camRideFov.value
      win.dispatchEvent(new Event('blur'))
      expect(root.hasPointerCapture(8)).toBe(false)
      root.onpointermove?.({ pointerId: 8, clientX: 200 })
      expect(camRideFov.value).toBe(afterDrag2)

      // Start drag again -> hiding HUD cancels drag and releases capture.
      root.onpointerdown?.({ isPrimary: true, button: 0, pointerId: 9, clientX: 100, stopPropagation })
      root.onpointermove?.({ pointerId: 9, clientX: 60 })
      expect(root.hasPointerCapture(9)).toBe(true)
      hud.update(false, 1, 70)
      expect(root.hasPointerCapture(9)).toBe(false)

      hud.dispose()
      expect(root.isConnected).toBe(false)
    } finally {
      params.set(camRideFov.def.id, prevFov)
    }
  })

  it('FocusHud bearing() and compassPoint() always return finite numbers and valid cardinal points', () => {
    expect(bearing(NaN)).toBe(0)
    expect(bearing(Infinity)).toBe(0)
    expect(bearing(-Infinity)).toBe(0)
    expect(compassPoint(NaN)).toBe('N')
    expect(compassPoint(Infinity)).toBe('N')
    expect(compassPoint(-45)).toBe('NW')
    expect(compassPoint(-90)).toBe('W')
    expect(compassPoint(0)).toBe('N')
  })

  it('raceSeconds() and raceDirection() never emit Infinity or NaN on malformed state', () => {
    const race: RaceState = {
      id: 'race-edge',
      revision: 1,
      phase: 'running',
      remainingMs: Infinity,
      updatedAt: 100,
      destination: { label: 'Ridge', x: 50, y: 2, z: -30, radius: 12 },
      participants: [],
      winnerId: null,
      winnerName: null,
    }
    expect(raceSeconds(race, 101)).toBe(0)
    expect(raceSeconds({ ...race, remainingMs: NaN }, 101)).toBe(0)
    expect(raceDirection(race, { x: NaN, z: 0, heading: 0 }, 1024)).toEqual({ metres: 0, degrees: 0 })
    expect(raceDirection(race, { x: 0, z: 0, heading: NaN }, 1024)).toEqual({ metres: 0, degrees: 0 })
    expect(raceDirection(race, { x: 0, z: 0, heading: 0 }, 0)).toEqual({ metres: 0, degrees: 0 })
  })

  it('MatchHud never renders NaNs to win when a holder score is non-finite', () => {
    const parent = new StubElement()
    vi.stubGlobal('document', { createElement: () => new StubElement(), createTextNode: (t: string) => t })
    vi.stubGlobal('CSS', { supports: () => true })
    const hud = new MatchHud(parent as unknown as HTMLElement)
    hud.setState({
      mode: 'koth',
      holderName: 'Nova',
      holderIsYou: false,
      contested: false,
      scores: [{ name: 'Nova', score: Number.NaN }],
      target: 60,
      winner: null,
    })
    const timer = (hud.element as unknown as StubElement).children[2]
    expect(timer.textContent).toBe('60s to win')
    hud.dispose()
  })

  it('AccessoryControls cancels pending hover tooltip on vehicle switch and clears hover state on blur', () => {
    vi.useFakeTimers()
    const win = new EventTarget()
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      createElement: (name: string) => name === 'button' ? new StubButton() : new StubElement(),
    })
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    vi.stubGlobal('innerHeight', 800)
    const parent = new StubElement()
    const input = { state: emptyInput(), toggleZorb: vi.fn(), pressSpecial: vi.fn(), requestFlip: vi.fn() } as unknown as import('../../src/core/Input').Input
    const controls = new AccessoryControls(parent as unknown as HTMLElement, input)
    controls.update({ kind: 'buggy', wingState: 0, canFlip: false } as unknown as import('../../src/vehicles/accessories').AccessoryVehicle, 100)
    const firstBtn = (controls.element as unknown as StubElement).children[0]
    ;(controls.element as unknown as StubElement).dispatchEvent(new Event('pointerenter'))
    firstBtn.dispatchEvent(new Event('pointerenter'))
    // Switch vehicle before the 450 ms tooltip delay elapses.
    controls.update({ kind: 'hovercraft', canFlip: false } as unknown as import('../../src/vehicles/accessories').AccessoryVehicle, 200)
    vi.advanceTimersByTime(600)
    const tip = parent.children[1]
    expect(tip.hidden).toBe(true)

    // Window blur clears hovered state so the column sleeps again once awakeUntil expires.
    win.dispatchEvent(new Event('blur'))
    controls.update({ kind: 'hovercraft', canFlip: false } as unknown as import('../../src/vehicles/accessories').AccessoryVehicle, 5000)
    expect((controls.element as unknown as StubElement).classList.contains('is-awake')).toBe(false)
    controls.dispose()
  })

  it('TouchControls aim releases capture and handles lostpointercapture, and Shell disposes accessories and cockpitZoom', () => {
    const touch = readFileSync('src/ui/TouchControls.ts', 'utf8')
    expect(touch).toContain("for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) addEventListener(name, end, { capture: true, signal })")
    expect(touch).toContain('capturedEl.releasePointerCapture(capturedId)')
    expect(touch).toContain('const first = pointers.size === 0')
    const shell = readFileSync('src/ui/Shell.ts', 'utf8')
    expect(shell).toContain('this.accessories?.dispose(); this.cockpitZoom?.dispose();')
  })
})
