/**
 * Build mode's key is nobody else's (#542). It has clashed twice: with Rey's wave on N, then with
 * the horn on T, and a player pressing the key got both.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

it('is used by build mode alone', () => {
  const src = new URL('../../src/', import.meta.url)
  const read = (file: string) => readFileSync(new URL(file, src), 'utf8')
  const key = /BUILD_KEY = '(\w+)'/.exec(read('build/BuildMode.ts'))![1]
  const users = readdirSync(src, { recursive: true }).map(String)
    .filter(file => file.endsWith('.ts') && new RegExp(`['"]${key}['"]`).test(read(file)))
  expect(users).toEqual(['build/BuildMode.ts'])
})
