import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('FocusHud altitude label', () => {
  it('places each unit above its caption beside the number and thrust after the altitude row', () => {
    const source = readFileSync(new URL('../../src/ui/inspector/FocusHud.ts', import.meta.url), 'utf8')
    expect(source).toMatch(/data-t="speed"><\/span><span class="fh-caption"><i data-t="speedUnit"><\/i><small>SPEED<\/small><\/span><\/b>/)
    expect(source).toMatch(/data-t="altitude"><\/span><span class="fh-caption"><i data-t="heightUnit"><\/i><small[^>]*>ALT<\/small><\/span><\/b><small data-thrust/)
    expect(source).not.toContain('ALT ASL')
  })
})
