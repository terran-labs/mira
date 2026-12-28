import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error The rule checker is also a standalone Node script.
import { checkRules } from '../../tools/check-rules.mjs'
import { assertOutward, signedArea2D, signedArea3D } from '../helpers/signedArea'

function check(files: Record<string, string>): string[] {
  const root = mkdtempSync(join(tmpdir(), 'mira-rules-'))
  try {
    const write = (file: string, contents: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), contents)
    }
    write('AGENTS.md', 'Guide')
    write('llms.txt', 'Read AGENTS.md')
    for (const [file, contents] of Object.entries(files)) write(file, contents)
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '.'], { cwd: root })
    write('public/local.glb', '')
    return checkRules(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('repository rules', () => {
  it('checks the real repository map on every tool suite', () => {
    expect(checkRules()).toEqual([])
  })

  it('checks paths and exports in prose, links, inline code and commands', () => {
    const errors = check({
      'llms.txt': 'src/ src/a.ts#ok src/a.ts#gone [read](ops/lost.md) `ghost.js` node tools/missing.mjs',
      'src/a.ts': 'export const ok = true // export const gone = false',
    })
    expect(errors).toHaveLength(4)
    for (const name of ['src/a.ts#gone', 'ops/lost.md', 'ghost.js', 'tools/missing.mjs']) {
      expect(errors.join('\n')).toContain(name)
    }
  })

  it('allows documented catches and ignores strings, comments and unrelated tools', () => {
    expect(check({
      'src/core/a.ts': 'try {} catch { /* already disposed */ }',
      'tools/lib/a.mjs': 'const example = "catch {}" // catch {}',
      'tools/legacy.mjs': 'try {} catch {}',
    })).toEqual([])
    expect(check({
      'src/core/a.ts': 'try {} catch (error) {\n }',
      'tools/lib/a.mjs': 'try {} catch {}',
    })).toEqual(['src/core/a.ts:1: empty catch needs an explanation', 'tools/lib/a.mjs:1: empty catch needs an explanation'])
  })

  it('rejects tracked models and movies even next to approved meshes', () => {
    const files = ['src/vehicles/omega/meshes/omega-other.glb', 'public/a.FBX', 'src/a.blend',
      'public/a.mp4', 'src/a.mov', 'public/a.webm', 'src/a.GIF', 'public/a.avi']
    const errors = check(Object.fromEntries(files.map(file => [file, ''])))
    expect(errors.sort()).toEqual(files.map(file => file + ': forbidden tracked asset').sort())
  })

  it.each([
    ['AGENTS.md', 4 * 1024],
    ['src/ui/AGENTS.md', 8192],
    ['llms.txt', 8192],
  ] as const)('accepts %s at its byte limit and rejects one byte more', (file, limit) => {
    const prefix = 'AGENTS.md '
    const exact = prefix + 'é'.repeat((limit - Buffer.byteLength(prefix)) / 2)
    expect(check({ [file]: exact })).toEqual([])
    expect(check({ [file]: exact + 'x' })).toEqual([`${file}: exceeds ${limit} bytes`])
  })
})

describe('triangle orientation', () => {
  it('detects inversions, collapses and invalid points on the plane', () => {
    expect(signedArea2D([1, 1], [3, 1], [1, 4])).toBe(3)
    expect(() => assertOutward(signedArea2D([1, 1], [1, 4], [3, 1]))).toThrow()
    expect(() => assertOutward(signedArea2D([0, 0], [1, 1], [2, 2]))).toThrow()
    expect(() => assertOutward(NaN)).toThrow()
  })

  it('projects onto a supplied outward normal independent of its length', () => {
    const a = [0, 2, 0] as const, b = [0, 2, 2] as const, c = [3, 2, 0] as const
    expect(signedArea3D(a, b, c, [0, 8, 0])).toBe(3)
    expect(() => assertOutward(signedArea3D(a, c, b, [0, 1, 0]))).toThrow()
    expect(() => signedArea3D(a, b, c, [0, 0, 0])).toThrow()
  })
})
