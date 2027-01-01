/** The row of brush shapes in the Build card's Land fold (#1822). Each picture is painted from the shape itself (stencils.ts). */
import { STENCILS, type Stencil } from '../world/terrain/stencils'

const SIDE = 68
/** The hill the shape makes, seen from above with the light from the upper left. */
function paint(shape: Stencil): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIDE
  canvas.setAttribute('aria-hidden', 'true')
  const pen = canvas.getContext?.('2d')
  if (!pen) return canvas
  const picture = pen.createImageData(SIDE, SIDE), step = 2.1 / SIDE, at = (i: number): number => (i + 0.5) * step - 1.05
  for (let iz = 0, i = 0; iz < SIDE; iz++) {
    for (let ix = 0; ix < SIDE; ix++, i += 4) {
      // Turned a little, so a ridge and a ramp are seen from their side.
      const u = at(ix) * 0.9 - at(iz) * 0.44, v = at(ix) * 0.44 + at(iz) * 0.9
      const w = shape.weight(u, v), lit = (shape.weight(u + 0.09, v + 0.09) - shape.weight(u - 0.09, v - 0.09)) * 1.5
      const shade = Math.max(0.16, Math.min(1, 0.5 + 0.2 * w + lit))
      picture.data[i] = 205 * shade; picture.data[i + 1] = 255 * shade; picture.data[i + 2] = 232 * shade
      picture.data[i + 3] = 255 * Math.max(0, Math.min(1, -shape.edge(u, v) * 14)) * (0.25 + 0.75 * Math.min(1, w * 3))
    }
  }
  pen.putImageData(picture, 0, 0)
  return canvas
}

export interface ShapeRow { readonly element: HTMLElement; show(chosen: number | null): void }

export function shapeRow(choose: (shape: number) => void): ShapeRow {
  const element = document.createElement('div')
  element.className = 'mb-shapes'
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', 'Brush shape')
  element.dataset.search = 'brush shape stencil land build'
  const buttons = STENCILS.map((shape, i) => {
    const b = document.createElement('button'), name = document.createElement('span')
    b.type = 'button'
    b.className = 'mb-shape'
    b.setAttribute('aria-label', `Brush shape: ${shape.name}`)
    name.textContent = shape.name
    b.append(paint(shape), name)
    b.addEventListener('click', e => { choose(i); if (e.detail) b.blur() })
    return b
  })
  element.append(...buttons)
  return { element, show: chosen => buttons.forEach((b, i) => { b.classList.toggle('is-on', i === chosen); b.setAttribute('aria-pressed', String(i === chosen)) }) }
}
