import { expect, it, vi } from 'vitest'
import { CockpitZoomHud } from '../../src/ui/CockpitZoomHud'
import { camRideFov, opticalFov } from '../../src/core/ChaseCamera'
import { params } from '../../shared/params'

it('shows the rendered cockpit zoom during play and selects optical stops', () => {
  class Element {
    hidden = false
    style = { left: '', transform: '' }
    children: Element[] = []
    classList = { add: vi.fn(), remove: vi.fn() }
    textContent = ''
    onclick?: () => void
    append(...children: Element[]) { this.children.push(...children) }
    setAttribute() {}
  }
  class Button extends Element {}
  vi.stubGlobal('HTMLButtonElement', Button)
  vi.stubGlobal('document', { createElement: (name: string) => name === 'button' ? new Button() : new Element() })
  const previous = camRideFov.value
  try {
    const hud = new CockpitZoomHud()
    const root = hud.element as unknown as Element
    for (const mode of [0, 2, 3, 4]) {
      hud.update(true, mode, 70)
      expect(root.hidden).toBe(true)
    }
    hud.update(true, 1, 70)
    expect(root.hidden).toBe(false)
    const [readout, tape] = root.children
    expect(readout.textContent).toBe('1.0×')
    const position = tape.style.transform
    hud.update(true, 1, opticalFov(2.4))
    expect(readout.textContent).toBe('2.4×')
    expect(tape.style.transform).not.toBe(position)
    tape.children.find(child => child.textContent === '4×')!.onclick!()
    expect(camRideFov.value).toBe(opticalFov(4))
    hud.update(false, 1, 70)
    expect(root.hidden).toBe(true)
  } finally {
    params.set(camRideFov.def.id, previous)
    vi.unstubAllGlobals()
  }
})
