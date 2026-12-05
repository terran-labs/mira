import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const source = (path: string) => readFileSync(new URL('../../src/ui/' + path, import.meta.url), 'utf8')

it('uses the shared card, close glyph and vehicle choices in the switcher', () => {
  const dialog = source('Shell.ts').split('private openVehicleSwitcher(): void {')[1].split('private helpAction')[0]
  expect(dialog).toContain('modal-card wi-glass')
  expect(dialog).toContain('class="card-close" aria-label="Close">${CARD_CLOSE}')
  expect(dialog).toContain('class="wi-vehicle-picker"')
  expect(dialog).toContain('for (const vehicle of PLAY_VEHICLES)')
  expect(dialog).toContain('vehicleOption(vehicle, vehicle.id === current)')
  const option = source('VehicleChoice.ts')
  expect(option).toContain('viewBox="0 0 24 14"')
  expect(option).toContain('d="${option.glyph}"')
  expect(option).toContain("button.setAttribute('aria-checked', String(selected))")
  expect(dialog).toContain('dialog.close(); this.switchVehicle(vehicle.id)')
})

it('withdraws the inspector behind native dialogs and the exit confirmation', () => {
  expect(source('inspector/inspector.css')).toMatch(/:has\(dialog\[open\], \.exit-confirm:not\(\[hidden\]\)[^{]+\.world-inspector[^{]+\{\s*opacity: 0; translate: 24px 0; pointer-events: none;/)
})
