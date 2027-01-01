/**
 * #1011: every collision bit means one thing.
 *
 * The wheel probes were once given the bit the space base guard rails already had, declared
 * privately in another file. Whoever next filters for one of two such meanings gets the other as
 * well: a wheel that stands on a rail, or a trunk that lets a rail through. So this reads the
 * source, where a private bit shows too.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = join(__dirname, '../..')
const FILES = ['src', 'server', 'shared'].flatMap(dir =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.ts$/.test(file) && !file.includes('node_modules'))
    .map(file => join(ROOT, dir, file)))
const SOURCES = FILES.map(file => ({ file: relative(ROOT, file), text: readFileSync(file, 'utf8') }))

/** Every `const GROUP_X = value` but the one that means all of them. */
const BITS = SOURCES.flatMap(({ file, text }) =>
  [...text.matchAll(/^[ \t]*(?:export )?const (GROUP_[A-Z0-9_]+)(?:: *number)? *= *([^\n;/]+)/gm)]
    .filter(([, name]) => name !== 'GROUP_ALL')
    .map(([, name, value]) => ({ name, value: value.trim(), file })))

/** A plain number or a shift of one, or NaN. */
function bitOf(value: string): number {
  const shift = /^1 *<< *(\d+)$/.exec(value)
  return shift ? 2 ** Number(shift[1]) : Number(value)
}

it('gives every collision group one bit of its own', () => {
  // The search itself works: it finds the shared bits and the private one.
  expect(BITS.map(bit => bit.name)).toEqual(expect.arrayContaining(['GROUP_TERRAIN', 'GROUP_WHEEL', 'GROUP_WALKER', 'GROUP_BASE_GUARD']))
  const owners = new Map<number, string[]>()
  for (const { name, value, file } of BITS) {
    const bit = bitOf(value)
    expect(Number.isInteger(Math.log2(bit)) && bit <= 0x8000, `${name} in ${file} is ${value}, not one of the sixteen bits`).toBe(true)
    owners.set(bit, [...owners.get(bit) ?? [], `${name} (${file})`])
  }
  const shared = [...owners].filter(([, names]) => names.length > 1)
    .map(([bit, names]) => `0x${bit.toString(16).padStart(4, '0')}: ${names.join(' and ')}`)
  expect(shared, 'two meanings on one collision bit').toEqual([])
})

it('names every bit it packs, so the list above is complete', () => {
  const unnamed = SOURCES.flatMap(({ file, text }) =>
    [...text.matchAll(/\bgroups\([^()\n]*\b(?:0x[0-9a-f]+|\d+)\b[^()\n]*\)/gi)].map(([call]) => `${file}: ${call}`))
  expect(unnamed).toEqual([])
})
