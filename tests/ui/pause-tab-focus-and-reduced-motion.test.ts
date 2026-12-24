import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src/ui', rel), 'utf8')

describe('pause Tab focus isolation and reduced-motion transitions', () => {
  it('marks hidden inspector and HUD controls synchronously inert while userPaused in Shell.syncPanels()', () => {
    const shell = readUi('Shell.ts')
    expect(shell).toContain('this.inspector.element.inert = this.userPaused || !this.inspector.open')
    expect(shell).toContain('this.gearSelector.element.inert = this.userPaused')
    expect(shell).toContain("for (const sel of ['.hud-navigation', '.hud-accessories', '.hud-chat'] as const)")
    expect(shell).toContain('if (el) el.inert = this.userPaused')
  })

  it('disables pause and live-photo HUD fade transitions under prefers-reduced-motion: reduce', () => {
    const css = readUi('pause-screen.css')
    const reducedBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reducedBlock).toContain(
      '.mira-shell.is-paused > :not(.shell-minimap, .pause-veil, .bottom-stack, .exit-confirm, .in-play-about, .report-sheet, dialog[open], .wi-tooltip)',
    )
    expect(reducedBlock).toContain(
      '.mira-shell.is-live-photo > :not(.live-photo-bar, .live-photo-restore, .shell-toast, .exit-confirm, .in-play-about, .report-sheet, dialog[open])',
    )
    expect(reducedBlock).toContain('{ transition: none !important; }')
  })
})
