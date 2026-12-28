import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SKIN, DEFAULT_TRIM } from '../../shared/protocol'
import type { VehicleKind } from '../../src/vehicles'
import { TintTransition } from '../../src/vehicles/tints'
import { Shell } from '../../src/ui/Shell'
import { sanitizeVehicleChoice } from '../../src/ui/VehicleChoice'

const buggy = { body: '#1768b4', accent: '#49e6ff', trim: DEFAULT_TRIM }
const omega = { body: '#4a6378', accent: '#0c0e11', trim: DEFAULT_TRIM }
const custom = { body: '#25634a', accent: '#975a46', trim: '#292132' }
const resume = { body: '#6a4335', accent: '#317161', trim: '#191d30' }

function entry(activeVehicleKind: VehicleKind, choice = sanitizeVehicleChoice(null)) {
  const tintTransition = new TintTransition(buggy)
  const shell: Shell = Object.assign(Object.create(Shell.prototype), {
    activeVehicleKind, choice, tintTransition, started: true, shownColors: { ...buggy },
  })
  return { shell, choice, tintTransition }
}

describe('entry tint', () => {
  it('keeps one player skin across signature paints and restores the session tone', () => {
    const choice = sanitizeVehicleChoice({ skinColor: '#21BFAD' })
    const { shell } = entry('omega', choice)
    shell.entryTint()
    expect(shell.skinColor).toBe('#21bfad')
    shell.entryTint(resume)
    expect(shell.skinColor).toBe(DEFAULT_SKIN)
    shell.entryTint({ ...resume, skin: '#123abc' })
    expect(shell.skinColor).toBe('#123abc')
    shell['setTint']('skin', '#aa79e6')
    clearTimeout(shell['tintTimer'])
    expect(shell['currentColors']()).toEqual({ ...resume, skin: '#aa79e6' })
    expect(choice.vehicleTints).toBeUndefined()
    expect(entry('buggy', sanitizeVehicleChoice(JSON.parse(JSON.stringify(choice)))).shell.skinColor).toBe('#aa79e6')
  })

  it('uses the explicit Omega for entry swatches and retains the saved Buggy selection', () => {
    const { shell, choice, tintTransition } = entry('omega')
    expect(shell.entryTint()).toEqual(omega)
    expect(tintTransition.current).toEqual({ body: omega.body, accent: omega.accent })
    expect(shell.bodyColor).toBe(omega.body)
    expect(shell.accentColor).toBe(omega.accent)
    expect(shell.vehicleKind).toBe('buggy-syn3h')
    expect(choice).toEqual(sanitizeVehicleChoice(null))
  })

  it('uses the saved Omega customization but gives an accepted resume tint precedence', () => {
    const choice = sanitizeVehicleChoice({ vehicleTints: { omega: custom } })
    const { shell } = entry('omega', choice)
    expect(shell.entryTint()).toEqual(custom)
    expect(shell['currentColors']()).toEqual({ ...custom, skin: DEFAULT_SKIN })
    expect(shell.entryTint(resume)).toEqual(resume)
    expect(shell['currentColors']()).toEqual({ ...resume, skin: DEFAULT_SKIN })
    expect([shell.bodyColor, shell.accentColor, shell.trimColor]).toEqual([resume.body, resume.accent, resume.trim])
    expect(choice.vehicleTints?.omega).toEqual(custom)
    expect(shell.entryTint()).toEqual(custom)
  })

  it('uses default trim for legacy resume swatches rather than leaving the preference trim visible', () => {
    const { shell } = entry('omega', sanitizeVehicleChoice({ vehicleTints: { omega: custom } }))
    shell.entryTint()
    shell.entryTint({ body: resume.body, accent: resume.accent })
    expect(shell['currentColors']()).toEqual({ body: resume.body, accent: resume.accent, trim: DEFAULT_TRIM, skin: DEFAULT_SKIN })
  })

  it('reapplies custom trim when a cross-kind swap copies body and accent but leaves default trim', () => {
    const { shell } = entry('buggy-syn3h', sanitizeVehicleChoice({ trimColor: custom.trim }))
    shell.entryTint()
    const next = { kind: 'jet', config: 0, colors: { ...buggy } }
    const onTint = vi.fn()
    Object.assign(shell, {
      vehicleSwap: () => next, onTint, audio: { cue: vi.fn() },
    })

    shell['switchVehicle']('jet', 0)

    expect(onTint.mock.calls).toEqual([
      [buggy.body, buggy.accent, false, custom.trim],
      [buggy.body, buggy.accent, true, custom.trim],
    ])
  })

  it.each(['buggy', 'omega'] as const)('keeps Rey in the room if the %s will not fit', kind => {
    // Rey is already active. The menu would filter Rey from a non-creator's saved choices.
    const { shell } = entry('rey', { ...sanitizeVehicleChoice(null), vehicleKind: 'rey' })
    const toast = vi.fn()
    Object.assign(shell, { vehicleSwap: () => ({ kind: 'rey' }), toast })
    shell['switchVehicle'](kind, 0)
    expect(shell.vehicleKind).toBe('rey')
    expect(toast).toHaveBeenCalledOnce()
  })

  it('takes the vehicle a link named out of the address when the player changes to another (#1181)', () => {
    const { shell } = entry('hovercraft'), dropVehicle = vi.fn()
    Object.assign(shell, {
      vehicleSwap: (kind: VehicleKind) => ({ kind, config: 0, colors: { ...buggy } }), onTint: vi.fn(), audio: { cue: vi.fn() }, lobbyAddress: { dropVehicle },
    })
    shell['switchVehicle']('hovercraft', 0)
    expect(dropVehicle).not.toHaveBeenCalled()
    shell['switchVehicle']('jet', 0)
    expect(dropVehicle).toHaveBeenCalledTimes(1)
  })

  it.each(['buggy', 'buggy-syn3h', 'buggy-classic', 'jet'] as const)(
    'keeps shared colors for a normal %s entry',
    kind => {
      const choice = sanitizeVehicleChoice({
        vehicleKind: kind, bodyColor: '#112233', accentColor: '#445566', trimColor: '#778899',
      })
      expect(entry(kind, choice).shell.entryTint()).toEqual({ body: '#112233', accent: '#445566', trim: '#778899' })
    },
  )
})
