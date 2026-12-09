import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { planetCardById } from '../../src/world/planetFacts'
import { params } from '../../shared/params'
import { curveDrop, curveParam, updateCurve } from '../../src/world/curve'
import { SKY_TOOLTIP_DWELL_MS, SkyPlanetTooltip, type SkyPlanetTooltipFrame } from '../../src/ui/SkyPlanetTooltip'

class Classes extends Set<string> { remove(name: string) { this.delete(name) } }
class ElementStub extends EventTarget {
  className = ''
  classList = new Classes()
  dataset: Record<string, string> = {}
  textContent = ''
  innerHTML = ''
  hidden = false
  parentNode?: ElementStub
  children: ElementStub[] = []
  private readonly slots = new Map<string, ElementStub>()
  offsetWidth = 320
  offsetHeight = 250
  style = {
    transform: '',
    backgroundColor: '',
    vars: {} as Record<string, string>,
    setProperty(k: string, v: string) { this.vars[k] = v },
  }
  setAttribute() {}
  querySelector(sel: string): ElementStub | null {
    if (sel === '.pc-enter') return null
    if (!this.slots.has(sel)) {
      const child = new ElementStub()
      child.className = sel.replace(/^\./, '')
      this.slots.set(sel, child)
    }
    return this.slots.get(sel)!
  }
  append(...nodes: ElementStub[]) { for (const n of nodes) { n.parentNode = this; this.children.push(n) } }
  prepend(n: ElementStub) { this.children.unshift(n); n.parentNode = this }
  replaceChildren(...nodes: ElementStub[]) { this.children = []; this.append(...nodes) }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this) }
  getBoundingClientRect() { return { left: 10, top: 30, width: 800, height: 500 } }
}
function body(id: string, yaw = 0, y = 0, radius = .008, kind = 'neighbour') {
  const d = new Vector3(Math.sin(yaw), y, -Math.cos(yaw)).normalize()
  return { id, kind, radius, direction: d.toArray() }
}
function fixture(railBounds?: () => DOMRect | undefined) {
  const host = new ElementStub(), canvas = new ElementStub()
  const doc = Object.assign(new EventTarget(), {
    createElement: () => new ElementStub(), pointerLockElement: canvas as ElementStub | null,
    elementFromPoint: vi.fn(() => canvas),
  })
  vi.stubGlobal('document', doc)
  const hover = { matches: true }
  vi.stubGlobal('matchMedia', (query: string) => query === '(hover: hover)' ? hover : { matches: false })
  const camera = new PerspectiveCamera(60, 800 / 500, .1, 3000)
  camera.position.set(0, 15, 0); camera.updateMatrixWorld()
  params.set(curveParam.def.id, 0); updateCurve(camera.position, 2000)
  const heightAt = vi.fn((_x: number, _z: number) => 0)
  const frame: SkyPlanetTooltipFrame = { camera, size: 2000, limbY: -.005, submerged: false,
    bodies: [body('desert')], heightAt }
  const tip = new SkyPlanetTooltip(host as unknown as HTMLElement, canvas as unknown as HTMLCanvasElement,
    id => id === 'desert~2' ? 'Aster' : undefined, railBounds)
  return { tip, frame, camera, doc, hover, canvas, host, heightAt, tick: (t: number) => tip.update(frame, t),
    box: () => host.children[0], visible: () => !!host.children[0]?.classList.has('is-visible') && !host.children[0].hidden,
    pointer: (x: number, y: number) => canvas.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: x, clientY: y, pointerType: 'mouse' })) }
}
afterEach(() => { params.set(curveParam.def.id, curveParam.def.default); updateCurve(new Vector3(), 2000); vi.unstubAllGlobals() })

it('matches the lobby planet card style, stays non-clickable, and reveals snappily after fast dwell (#480)', () => {
  const f = fixture()
  f.frame.bodies = [body('alpine', .010), body('desert~2', .003)]
  f.tick(0); f.tick(SKY_TOOLTIP_DWELL_MS - 1); expect(f.box()).toBeUndefined()
  f.tick(SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)

  const box = f.box()
  const desert = planetCardById('desert')!
  expect(box.className).toBe('planet-card sky-planet-tooltip')
  // Strictly non-clickable: no Enter CTA button in markup and pointer-events: none in CSS.
  expect(box.innerHTML).not.toContain('pc-enter')
  expect(box.querySelector('.pc-enter')).toBeNull()
  const css = readFileSync(new URL('../../src/ui/sky-planet-tooltip.css', import.meta.url), 'utf8')
  expect(css).toMatch(/pointer-events:\s*none/)
  // Name + Type header, lore, all 6 recipe facts, planet theme vars, and seamless tail border match lobby PlanetTooltip.
  expect(box.querySelector('.pc-name')!.textContent).toBe('Aster')
  expect(box.querySelector('.pc-type')!.textContent).toBe('Desert · Neighbour')
  expect(box.querySelector('.pc-history')!.textContent).toBe(desert.history)
  expect(box.querySelector('.pc-facts')!.children).toHaveLength(desert.facts.length)
  expect(box.style.vars['--pc-land']).toBe('#' + desert.swatch[0].toString(16).padStart(6, '0'))
  expect(box.style.vars['--pc-sea']).toBe('#' + desert.swatch[1].toString(16).padStart(6, '0'))
  expect(box.dataset.tail).toMatch(/^(left|right|top|bottom)$/)
  expect(box.style.vars['--pc-tail-border']).toMatch(/^rgb\(/)
  const [x, y] = box.style.transform.match(/-?\d+(?=px)/g)!.map(Number)
  expect(Math.hypot(Math.max(x - 410, 410 - x - 320, 0), Math.max(y - 280, 280 - y - 250, 0))).toBeGreaterThanOrEqual(36)
})

it('places the card clear of the live Game rail, then reclaims space when it narrows or closes', () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect
  let rail: DOMRect | undefined = rect(1060, 32, 360, 850)
  const bounds = vi.fn(() => rail)
  const f = fixture(bounds)
  f.canvas.getBoundingClientRect = () => rect(0, 0, 1440, 900)
  f.camera.aspect = 1440 / 900; f.camera.updateProjectionMatrix()
  f.frame.bodies = [body('alpine', Math.atan((820 - 720) / 450 * Math.tan(Math.PI / 6)))]
  f.doc.pointerLockElement = null; f.pointer(820, 450)
  f.tick(0); expect(bounds).not.toHaveBeenCalled()
  f.tick(SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
  const position = () => f.box().style.transform.match(/-?\d+(?=px)/g)!.map(Number)
  const [x, y] = position()
  expect(x + 320).toBeLessThan(820)
  expect(Math.hypot(Math.max(x - 720, 720 - x - 320, 0), Math.max(y - 450, 450 - y - 250, 0))).toBeGreaterThanOrEqual(36)
  rail = rect(1240, 32, 180, 850); f.tick(SKY_TOOLTIP_DWELL_MS + 1)
  expect(position()[0]).toBeGreaterThan(820)
  rail = undefined; f.tick(SKY_TOOLTIP_DWELL_MS + 2); expect(position()[0]).toBeGreaterThan(820)
  // A short panel below the card must not reserve a whole column.
  rail = rect(1060, 680, 360, 180); f.tick(SKY_TOOLTIP_DWELL_MS + 3); expect(position()[0]).toBeGreaterThan(820)
})

it('requires actual unlocked hover over the canvas and immediately clears on UI entry and blocking', () => {
  const f = fixture()
  f.doc.pointerLockElement = null
  f.tick(0); f.tick(300); expect(f.heightAt).not.toHaveBeenCalled()
  f.frame.bodies = [body('moon', Math.atan(.4 * f.camera.aspect * Math.tan(Math.PI / 6)))]
  f.pointer(570, 280); f.tick(301); f.tick(301 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
  f.doc.elementFromPoint.mockReturnValue(new ElementStub()); f.tick(302 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(false)
  f.doc.elementFromPoint.mockReturnValue(f.canvas); f.tick(600); f.tick(600 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
  f.tip.hide(); expect(f.box().hidden).toBe(true)
  f.tick(610 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(false)
  f.tip.dispose(); expect(f.box()).toBeUndefined()
})

it.each([['parent', 'Parent world'], ['moon', 'Moon world']])('identifies a %s body without duplicating its name', (kind, expectedType) => {
  const f = fixture()
  f.frame.bodies = [body('moon', 0, 0, .02, kind)]
  f.tick(0); f.tick(SKY_TOOLTIP_DWELL_MS)
  expect(f.box().querySelector('.pc-name')!.textContent).toBe('Moon')
  expect(f.box().querySelector('.pc-type')!.textContent).toBe(expectedType)
})

it('avoids duplicating Moon · Moon when a named moon has biome Moon', () => {
  const f = fixture()
  f.frame.bodies = [body('moon', 0, 0, .02, 'moon')]
  const named = new SkyPlanetTooltip(f.host as unknown as HTMLElement, f.canvas as unknown as HTMLCanvasElement, () => 'Orvedor Rise')
  named.update(f.frame, 0); named.update(f.frame, SKY_TOOLTIP_DWELL_MS)
  expect(f.host.children[0].querySelector('.pc-name')!.textContent).toBe('Orvedor Rise')
  expect(f.host.children[0].querySelector('.pc-type')!.textContent).toBe('Moon')
  named.dispose()
})

it('rejects a mouse event without hover capability and a pointer lock owned by another element', () => {
  const f = fixture()
  f.doc.pointerLockElement = null
  f.hover.matches = false
  f.pointer(410, 280); f.tick(0); f.tick(SKY_TOOLTIP_DWELL_MS)
  expect(f.box()).toBeUndefined(); expect(f.heightAt).not.toHaveBeenCalled()
  f.hover.matches = true
  f.pointer(410, 280); f.tick(300); f.tick(300 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
  f.doc.pointerLockElement = new ElementStub()
  f.tick(301 + SKY_TOOLTIP_DWELL_MS); expect(f.box().hidden).toBe(true)
  f.hover.matches = false; f.doc.pointerLockElement = f.canvas
  f.tick(302 + SKY_TOOLTIP_DWELL_MS); f.tick(302 + SKY_TOOLTIP_DWELL_MS * 2); expect(f.visible()).toBe(true)
})

it('reads the current camera orientation before the renderer submits its frame', () => {
  const f = fixture()
  f.frame.bodies = [body('alpine', .45)]
  f.tick(0); expect(f.heightAt).not.toHaveBeenCalled()
  f.camera.rotation.y = -.45
  f.tick(20); f.tick(20 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
})

it('shrinks aim tolerance under zoom, widens it for a large disc and holds through minor aiming jitter', () => {
  const f = fixture()
  f.camera.fov = 20; f.camera.updateProjectionMatrix()
  f.frame.bodies = [body('alpine', .018, 0, .002)]
  f.tick(0); f.tick(300); expect(f.heightAt).not.toHaveBeenCalled()
  f.frame.bodies = [body('alpine', .018, 0, .017)]
  f.tick(301); f.tick(301 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
  f.frame.bodies = [body('alpine', .028, 0, .017)]
  f.tick(1000); expect(f.visible()).toBe(true)
  f.frame.bodies = [body('alpine', .04)]
  f.tick(1179); expect(f.visible()).toBe(true)
  f.tick(1180); expect(f.visible()).toBe(false)
})

it('skips ray walks on submerged, below-limb, moonlet and Trojan targets', () => {
  const f = fixture()
  f.frame.submerged = true; f.tick(0)
  f.frame.submerged = false; f.frame.bodies = [body('desert', 0, -.01), body('moon', 0, 0, .04, 'moonlet'), body('moon', 0, 0, .04, 'trojan')]
  f.tick(1); expect(f.heightAt).not.toHaveBeenCalled()
  f.frame.bodies = [body('desert', 0, .01)]
  f.heightAt.mockReturnValue(25)
  f.tick(2); expect(f.heightAt).toHaveBeenCalled(); expect(f.box()).toBeUndefined()
  // A tall distant ridge drops below the sight line once the planet curves away.
  params.set(curveParam.def.id, 1); updateCurve(f.camera.position, 2000)
  f.heightAt.mockImplementation((x, z) => Math.hypot(x, z) > 800 ? 15 + curveDrop(x, z) - 5 : 0)
  f.tick(3); f.tick(3 + SKY_TOOLTIP_DWELL_MS); expect(f.visible()).toBe(true)
})
