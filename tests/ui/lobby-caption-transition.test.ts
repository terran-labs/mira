import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('lobby caption arrival transition rules', () => {
  const root = resolve(import.meta.dirname, '..', '..')
  const shellCss = readFileSync(resolve(root, 'src/ui/shell.css'), 'utf8')
  const shellTs = readFileSync(resolve(root, 'src/ui/Shell.ts'), 'utf8')

  it('fades reanchored captions in with an opacity transition rather than keyframes so interruptions reverse smoothly', () => {
    expect(shellCss).toContain('.is-caption-arriving:not(.is-card-open):not(.is-reanchoring):not(.is-reflowing):not(.is-suppressed)')
    expect(shellCss).toContain('transition: opacity .35s ease-in-out, color .35s ease-out, visibility 0s linear 0s;')
    expect(shellCss).not.toContain('galaxy-caption-arrival')
    expect(shellTs).toContain("event.propertyName === 'opacity'")
    expect(shellTs).not.toContain('galaxy-caption-arrival')
  })
})
