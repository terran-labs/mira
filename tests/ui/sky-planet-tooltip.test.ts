import { afterEach, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { planetCardById } from '../../src/world/planetFacts'
import { params } from '../../shared/params'
import { curveDrop, curveParam, updateCurve } from '../../src/world/curve'
import { SkyPlanetTooltip, type SkyPlanetTooltipFrame } from '../../src/ui/SkyPlanetTooltip'

class Classes extends Set<string> { remove(name: string) { this.delete(name) } }
class ElementStub extends EventTarget {
  className = ''
  classList = new Classes()
  textContent = ''
  hidden = false
  parentNode?: ElementStub
  children: ElementStub[] = []
  offsetWidth = 224
  offsetHeight = 130
  style = { transform: '', backgroundColor: '' }
  setAttribute() {}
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

it('reticle picks the closest angular centre, shows the twin’s own title and three recipe facts after dwelling', () => {
  const f = fixture()
  f.frame.bodies = [body('alpine', .010), body('desert~2', .003)]
  f.tick(0); f.tick(259); expect(f.box()).toBeUndefined()
  f.tick(260); expect(f.visible()).toBe(true)
  const [role, title, biome, facts] = f.box().children
  const desert = planetCardById('desert')!
  expect([role.textContent, title.textContent, biome.textContent]).toEqual(['Neighbour', 'Aster', 'Desert biome'])
  expect(role.children[0].style.backgroundColor).toBe('#' + desert.swatch[0].toString(16).padStart(6, '0'))
  expect(facts.children.filter((_, i) => i % 2 === 0).map(n => n.textContent)).toEqual(['Gravity', 'Temperature', 'Surface'])
  expect(facts.children[3].textContent).toBe(desert.facts.find(fact => fact.key === 'temperature')!.value)
  const [x, y] = f.box().style.transform.match(/-?\d+(?=px)/g)!.map(Number)
  expect(Math.hypot(Math.max(x - 410, 410 - x - 224, 0), Math.max(y - 280, 280 - y - 130, 0))).toBeGreaterThanOrEqual(36)
})

it('places all 224 pixels clear of the live Game rail, then reclaims space when it narrows or closes', () => {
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
  f.tick(260); expect(f.visible()).toBe(true)
  const position = () => f.box().style.transform.match(/-?\d+(?=px)/g)!.map(Number)
  const [x, y] = position()
  expect(x + 224).toBeLessThan(820)
  expect(Math.hypot(Math.max(x - 720, 720 - x - 224, 0), Math.max(y - 450, 450 - y - 130, 0))).toBeGreaterThanOrEqual(36)
  rail = rect(1240, 32, 180, 850); f.tick(261)
  expect(position()[0]).toBeGreaterThan(820)
  rail = undefined; f.tick(262); expect(position()[0]).toBeGreaterThan(820)
  // A short panel below the card must not reserve a whole column.
  rail = rect(1060, 680, 360, 180); f.tick(263); expect(position()[0]).toBeGreaterThan(820)
})

it('requires actual unlocked hover over the canvas and immediately clears on UI entry and blocking', () => {
  const f = fixture()
  f.doc.pointerLockElement = null
  f.tick(0); f.tick(300); expect(f.heightAt).not.toHaveBeenCalled()
  f.frame.bodies = [body('moon', Math.atan(.4 * f.camera.aspect * Math.tan(Math.PI / 6)))]
  f.pointer(570, 280); f.tick(301); f.tick(561); expect(f.visible()).toBe(true)
  f.doc.elementFromPoint.mockReturnValue(new ElementStub()); f.tick(562); expect(f.visible()).toBe(false)
  f.doc.elementFromPoint.mockReturnValue(f.canvas); f.tick(600); f.tick(860); expect(f.visible()).toBe(true)
  f.tip.hide(); expect(f.box().hidden).toBe(true)
  f.tick(890); expect(f.visible()).toBe(false)
  f.tip.dispose(); expect(f.box()).toBeUndefined()
})

it.each([['parent', 'Parent world'], ['moon', 'Moon']])('identifies a %s body and keeps its biome without a custom name', (kind, label) => {
  const f = fixture()
  f.frame.bodies = [body('moon', 0, 0, .02, kind)]
  f.tick(0); f.tick(260)
  expect(f.box().children.slice(0, 3).map(n => n.textContent)).toEqual([label, 'Moon', 'Moon biome'])
})

it('rejects a mouse event without hover capability and a pointer lock owned by another element', () => {
  const f = fixture()
  f.doc.pointerLockElement = null
  f.hover.matches = false
  f.pointer(410, 280); f.tick(0); f.tick(260)
  expect(f.box()).toBeUndefined(); expect(f.heightAt).not.toHaveBeenCalled()
  f.hover.matches = true
  f.pointer(410, 280); f.tick(300); f.tick(560); expect(f.visible()).toBe(true)
  f.doc.pointerLockElement = new ElementStub()
  f.tick(561); expect(f.box().hidden).toBe(true)
  f.hover.matches = false; f.doc.pointerLockElement = f.canvas
  f.tick(562); f.tick(822); expect(f.visible()).toBe(true)
})

it('reads the current camera orientation before the renderer submits its frame', () => {
  const f = fixture()
  f.frame.bodies = [body('alpine', .45)]
  f.tick(0); expect(f.heightAt).not.toHaveBeenCalled()
  f.camera.rotation.y = -.45
  f.tick(20); f.tick(280); expect(f.visible()).toBe(true)
})

it('shrinks aim tolerance under zoom, widens it for a large disc and holds through minor aiming jitter', () => {
  const f = fixture()
  f.camera.fov = 20; f.camera.updateProjectionMatrix()
  f.frame.bodies = [body('alpine', .018, 0, .002)]
  f.tick(0); f.tick(300); expect(f.heightAt).not.toHaveBeenCalled()
  f.frame.bodies = [body('alpine', .018, 0, .017)]
  f.tick(301); f.tick(561); expect(f.visible()).toBe(true)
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
  f.tick(300); expect(f.heightAt).not.toHaveBeenCalled()
  expect(f.box()).toBeUndefined()
})

it('occludes a flat horizon ridge, then sees over the same ridge when the planet bends away', () => {
  const f = fixture()
  f.heightAt.mockImplementation((_x, z) => z < -550 ? 45 : 0)
  f.tick(0); f.tick(260); expect(f.visible()).toBe(false)
  params.set(curveParam.def.id, curveParam.def.max!); updateCurve(f.camera.position, f.frame.size)
  expect(curveDrop(0, -550)).toBeGreaterThan(30)
  f.heightAt.mockClear()
  f.tick(300); expect(f.heightAt).toHaveBeenCalledTimes(14)
  const distances = f.heightAt.mock.calls.map(([, z]) => -z)
  expect(distances[0]).toBe(10); expect(distances.at(-1)).toBeCloseTo(.55 * f.frame.size)
  expect(distances[2] - distances[1]).toBeGreaterThan(distances[1] - distances[0])
  f.tick(560); expect(f.visible()).toBe(true)
  f.heightAt.mockReturnValue(1000); f.tick(561); expect(f.visible()).toBe(false)
})
