import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isToastEventLine } from '../../src/ui/Scoreboard'

describe('Scoreboard event toast filtering', () => {
  it('ignores static net/host/mode/hill status headers while allowing real Tag and player events', () => {
    expect(isToastEventLine('net: room alpine.4   ping 12 ms   delay none')).toBe(false)
    expect(isToastEventLine('host: you   shared sliders open to all')).toBe(false)
    expect(isToastEventLine('mode: Tag   ram or beam whoever is it')).toBe(false)
    expect(isToastEventLine('mode: King of the Hill   first to 60')).toBe(false)
    expect(isToastEventLine('hill: held by Glimoo   55 s to win')).toBe(false)

    expect(isToastEventLine('Tag: ram or beam whoever is it')).toBe(true)
    expect(isToastEventLine('Hapiken tagged Glimoo')).toBe(true)
    expect(isToastEventLine('Glimoo is it')).toBe(true)
    expect(isToastEventLine('Alice joined')).toBe(true)
    expect(isToastEventLine('Bob left')).toBe(true)
    expect(isToastEventLine('Sliders locked by host')).toBe(true)
    expect(isToastEventLine('Sliders unlocked')).toBe(true)
    // A friend has to be told that they may build now, and that they may not any more (#542).
    expect(isToastEventLine('Alice opened building to everyone')).toBe(true)
    expect(isToastEventLine('Alice closed building to others')).toBe(true)
  })
})

describe('mobile match HUD and toast placement rules (#714)', () => {
  const root = resolve(import.meta.dirname, '..', '..')
  const matchCss = readFileSync(resolve(root, 'src/ui/match-hud.css'), 'utf8')
  const toastCss = readFileSync(resolve(root, 'src/ui/toast.css'), 'utf8')
  const matchHudTs = readFileSync(resolve(root, 'src/ui/MatchHud.ts'), 'utf8')

  it('imports dedicated match-hud.css and anchors portrait match HUD below --gear-bottom', () => {
    expect(matchHudTs).toContain("import './match-hud.css'")
    expect(matchCss).toContain('top: calc(var(--gear-bottom, 84px) + 10px);')
    expect(matchCss).toContain('max-height: calc(var(--readouts-top, 227px) - var(--gear-bottom, 84px) - 18px);')
  })

  it('keeps landscape match HUD below .fh-top and inside the middle-third readout corridor', () => {
    expect(matchCss).toContain('top: 52px;')
    expect(matchCss).toContain('width: min(260px, calc(100vw / 3 - 18px));')
  })

  it('gives mobile portrait and landscape toast rules higher specificity than base desktop toast placement', () => {
    expect(toastCss).toContain('html .mira-shell.exploration-ui.has-touch > .shell-toast.toast-stack')
    expect(toastCss).toContain('html .mira-shell.exploration-ui.has-touch.has-match > .shell-toast.toast-stack')
  })

  it('keeps desktop in-play toasts below the centred .fh-top heading line', () => {
    expect(toastCss).toContain('.mira-shell.exploration-ui.is-playing:not(.has-touch, .has-match, .has-landmark-race) > .shell-toast.toast-stack')
    expect(toastCss).toContain('top: max(72px, env(safe-area-inset-top));')
  })
})
