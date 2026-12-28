import { defineParam } from '../../../shared/params'

/** The arrow over your own vehicle toward what you picked in Search (#1155). Yours only. */
export const guideArrow = defineParam<boolean>({ id: 'hud.guideArrow', label: 'Guide arrow over my vehicle', group: 'Interface', scope: 'client', default: true })
export const guideArrowSize = defineParam<number>({ id: 'hud.guideArrowSize', label: 'Guide arrow size', group: 'Interface', scope: 'client', default: 1, min: 0.5, max: 2, step: 0.05 })
/** Hue in degrees, shared by the arrow, the minimap's marker and the chip. 38 is amber: Tag's locator is emerald. */
export const guideHue = defineParam<number>({ id: 'hud.guideHue', label: 'Guide marker colour', group: 'Interface', scope: 'client', default: 38, min: 0, max: 360, step: 1 })

/** The guide's colour as '#rrggbb', bright enough to read over any world. */
export function guideColor(hue = guideHue.value): string {
  const f = (n: number) => {
    const k = (n + hue / 30) % 12
    return Math.round(255 * (0.64 - 0.36 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}
