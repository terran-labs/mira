import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('FocusHud altitude label', () => {
  it('renders ALT without the redundant ASL suffix', () => {
    const source = readFileSync(new URL('../../src/ui/inspector/FocusHud.ts', import.meta.url), 'utf8')
    expect(source).toContain('>ALT</small>')
    expect(source).not.toContain('ALT ASL')
  })
})
