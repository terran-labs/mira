import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Object3D, PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import {
  CAMERA_MODE,
  ChaseCamera,
  RIDE_ENTRY_MAX_ZOOM,
  RIDE_ENTRY_MIN_FOV,
  camMode,
  camRideFov,
  opticalFov,
  opticalZoom,
} from '../../src/core/ChaseCamera'
import { CockpitZoomHud } from '../../src/ui/CockpitZoomHud'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const DT = 1 / 60

beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) {
    params.set(p.def.id, p.def.default)
  }
})

function harness() {
  const camera = new PerspectiveCamera(80)
  const target = new Object3D()
  target.position.set(0, 1, 0)
  const canvas = new EventTarget()
  const game = { camera, canvas, input: { suspended: false, typing: false } } as unknown as Game
  const terrain = { heightAt: () => 0 } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  chase.target = target
  return { camera, target, canvas, chase }
}

function stubHudDom() {
  class Element {
    hidden = false
    style = { left: '', transform: '' }
    children: Element[] = []
    classList = {
      classes: new Set<string>(),
      add(name: string) { this.classes.add(name) },
      remove(name: string) { this.classes.delete(name) },
    }
    textContent = ''
    onclick?: () => void
    append(...children: Element[]) { this.children.push(...children) }
    setAttribute() {}
  }
  class Button extends Element {}
  vi.stubGlobal('HTMLButtonElement', Button)
  vi.stubGlobal('document', {
    createElement: (name: string) => (name === 'button' ? new Button() : new Element()),
    addEventListener: () => {},
    pointerLockElement: null,
    hidden: false,
  })
  return { Element, Button }
}

describe('ride camera 2x entry zoom cap (#2096)', () => {
  it('clamps stored ride zoom > 2x back to 2x when transitioning from orbit, stationary, or roam/build into ride', () => {
    for (const outsideMode of [CAMERA_MODE.orbit, CAMERA_MODE.stationary, CAMERA_MODE.roam] as const) {
      for (const deepZoom of [2.05, 4, 8]) {
        params.set(camMode.def.id, CAMERA_MODE.ride)
        params.set(camRideFov.def.id, opticalFov(deepZoom))
        expect(opticalZoom(camRideFov.value)).toBeCloseTo(deepZoom, 6)

        params.set(camMode.def.id, outsideMode)
        expect(opticalZoom(camRideFov.value)).toBeCloseTo(deepZoom, 6)

        params.set(camMode.def.id, CAMERA_MODE.ride)
        expect(camRideFov.value).toBe(RIDE_ENTRY_MIN_FOV)
        expect(opticalZoom(camRideFov.value)).toBeCloseTo(RIDE_ENTRY_MAX_ZOOM, 10)
      }
    }
  })

  it('preserves ride zoom <= 2x (0.5x, 1x, 1.5x, 2x) untouched when leaving and re-entering ride camera', () => {
    for (const keptZoom of [0.5, 1, 1.5, 2]) {
      params.set(camMode.def.id, CAMERA_MODE.ride)
      const expectedFov = opticalFov(keptZoom)
      params.set(camRideFov.def.id, expectedFov)

      params.set(camMode.def.id, CAMERA_MODE.orbit)
      params.set(camMode.def.id, CAMERA_MODE.ride)

      expect(camRideFov.value).toBeCloseTo(expectedFov, 10)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(keptZoom, 10)
    }
  })

  it('still allows zooming freely back up to 8x once inside ride camera after a 2x entry clamp', () => {
    const { chase } = harness()
    try {
      params.set(camMode.def.id, CAMERA_MODE.ride)
      params.set(camRideFov.def.id, opticalFov(8))
      params.set(camMode.def.id, CAMERA_MODE.orbit)
      params.set(camMode.def.id, CAMERA_MODE.ride)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(2, 10)

      for (let i = 0; i < 40; i++) chase.zoom(-100, 0, 'wheel')
      expect(camRideFov.value).toBe(camRideFov.def.min)
      expect(opticalZoom(camRideFov.value)).toBeGreaterThanOrEqual(8)

      params.set(camMode.def.id, CAMERA_MODE.orbit)
      params.set(camMode.def.id, CAMERA_MODE.ride)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(2, 10)

      for (let i = 0; i < 40; i++) chase.zoom(-100, 0, 'pinch')
      expect(camRideFov.value).toBe(camRideFov.def.min)
      expect(opticalZoom(camRideFov.value)).toBeGreaterThanOrEqual(8)
    } finally {
      chase.dispose()
    }
  })

  it('keeps camera.fov and CockpitZoomHud in sync with zero 1-frame >2x flash on normal and rapid re-entry', () => {
    stubHudDom()
    const { camera, chase } = harness()
    const hud = new CockpitZoomHud()
    const root = hud.element as unknown as { hidden: boolean; children: { textContent: string; style: { transform: string }; children: { textContent: string; classList: { classes: Set<string> } }[] }[] }
    try {
      // Enter ride, zoom to 8x, and settle both camera FOV and HUD.
      params.set(camMode.def.id, CAMERA_MODE.ride)
      params.set(camRideFov.def.id, opticalFov(8))
      for (let i = 0; i < 120; i++) chase.update(DT)
      hud.update(true, CAMERA_MODE.ride, camera.fov)
      expect(opticalZoom(camera.fov)).toBeCloseTo(8, 2)
      expect(root.children[0].textContent).toBe('8.0×')

      // Rapid toggle: leave ride for only 1 frame (camera.fov still deeply zoomed) then re-enter ride.
      params.set(camMode.def.id, CAMERA_MODE.orbit)
      chase.update(DT)
      hud.update(true, CAMERA_MODE.orbit, camera.fov)
      expect(root.hidden).toBe(true)
      expect(opticalZoom(camera.fov)).toBeGreaterThan(2)

      params.set(camMode.def.id, CAMERA_MODE.ride)
      chase.update(DT)
      hud.update(true, CAMERA_MODE.ride, camera.fov)
      expect(camRideFov.value).toBe(RIDE_ENTRY_MIN_FOV)
      expect(camera.fov).toBeGreaterThanOrEqual(RIDE_ENTRY_MIN_FOV - 1e-6)
      expect(opticalZoom(camera.fov)).toBeLessThanOrEqual(2 + 1e-6)
      expect(root.hidden).toBe(false)
      expect(root.children[0].textContent).toBe('2.0×')

      // Normal re-entry after settling in orbit (80 deg FOV): eases smoothly from 80 deg to 2x without ever exceeding 2x.
      params.set(camRideFov.def.id, opticalFov(8))
      for (let i = 0; i < 120; i++) chase.update(DT)
      params.set(camMode.def.id, CAMERA_MODE.orbit)
      for (let i = 0; i < 120; i++) chase.update(DT)
      expect(camera.fov).toBeCloseTo(80, 1)

      params.set(camMode.def.id, CAMERA_MODE.ride)
      for (let i = 0; i < 120; i++) {
        chase.update(DT)
        hud.update(true, CAMERA_MODE.ride, camera.fov)
        expect(opticalZoom(camera.fov)).toBeLessThanOrEqual(2 + 1e-6)
      }
      expect(opticalZoom(camera.fov)).toBeCloseTo(2, 2)
      expect(root.children[0].textContent).toBe('2.0×')
      const stop2x = root.children[1].children.find(child => child.textContent === '2×')
      expect(stop2x?.classList.classes.has('active')).toBe(true)
    } finally {
      hud.dispose()
      chase.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('clamps across KeyC, right-click, mira:toggleRide, and KeyO transitions into ride camera', () => {
    const win = new EventTarget()
    vi.stubGlobal('window', win)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('document', {
      addEventListener: () => {},
      removeEventListener: () => {},
      pointerLockElement: null,
      hidden: false,
    })
    const { camera, canvas, chase } = harness()
    try {
      const prime8xInOrbit = () => {
        params.set(camMode.def.id, CAMERA_MODE.ride)
        params.set(camRideFov.def.id, opticalFov(8))
        for (let i = 0; i < 90; i++) chase.update(DT)
        params.set(camMode.def.id, CAMERA_MODE.orbit)
      }

      // KeyC orbit -> ride
      prime8xInOrbit()
      win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyC', repeat: false }))
      expect(camMode.value).toBe(CAMERA_MODE.ride)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(2, 10)
      expect(opticalZoom(camera.fov)).toBeLessThanOrEqual(2 + 1e-6)

      // Right-click toggleRide
      prime8xInOrbit()
      canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 2, pointerType: 'mouse' }))
      expect(camMode.value).toBe(CAMERA_MODE.ride)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(2, 10)
      expect(opticalZoom(camera.fov)).toBeLessThanOrEqual(2 + 1e-6)

      // Touch double-tap / two-finger tap (mira:toggleRide)
      prime8xInOrbit()
      win.dispatchEvent(new Event('mira:toggleRide'))
      expect(camMode.value).toBe(CAMERA_MODE.ride)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(2, 10)
      expect(opticalZoom(camera.fov)).toBeLessThanOrEqual(2 + 1e-6)

      // Interacting leaves the stored zoom untouched. Only Scope enters ride.
      prime8xInOrbit()
      win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyT', repeat: false }))
      expect(chase.isScopeHeld).toBe(false)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(8, 10)
      win.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyT' }))
      win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyO', repeat: false }))
      expect(chase.isScopeHeld).toBe(true)
      expect(opticalZoom(camRideFov.value)).toBeCloseTo(2, 10)
      win.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyO' }))
      expect(chase.isScopeHeld).toBe(false)
    } finally {
      chase.dispose()
      vi.unstubAllGlobals()
    }
  })
})
