import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import vectors from './qr-vectors.json'
import { encodeQr } from '../../src/ui/QrCode'
import { renderQr } from '../../src/ui/InviteView'
it('matches independent Nayuki byte-mode M matrices across versions and masks', () => {
  for(const vector of vectors) {
    const code=encodeQr(vector.text,vector.mask)
    expect(code.version).toBe(vector.version)
    const matrix=code.modules.map(row=>row.map(Number).join('')).join('')
    expect(createHash('sha256').update(matrix).digest('hex')).toBe(vector.sha256)
  }
})
it('supports 100-character invite URLs and refuses oversized data', () => {
  expect(encodeQr('https://example.test/?room='+'x'.repeat(74)).version).toBe(6)
  expect(encodeQr('x'.repeat(213)).version).toBe(10)
  expect(()=>encodeQr('x'.repeat(214))).toThrow(RangeError)
  expect(()=>encodeQr('x'.repeat(300))).toThrow(RangeError)
  expect(()=>encodeQr('hello',8)).toThrow(RangeError)
})
it('renderQr collapses QR aspect-ratio on oversized URLs and restores it on valid URLs', () => {
  const prevDoc = globalThis.document
  const created: unknown[] = []
  globalThis.document = {
    createElementNS: (_ns: string, tag: string) => {
      const attrs = new Map<string, string>()
      const el = {
        tag,
        attrs,
        children: [] as unknown[],
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        append: (...nodes: unknown[]) => el.children.push(...nodes),
      }
      created.push(el)
      return el
    },
  } as unknown as Document
  try {
    const host = {
      textContent: '',
      children: [] as unknown[],
      style: { aspectRatio: '', minHeight: '' },
      replaceChildren: (...nodes: unknown[]) => { host.children = nodes; host.textContent = '' },
    }
    const oversized = 'https://mira.cc/?room=p-123456&world=alpine.4~' + 'a=1,'.repeat(360)
    renderQr(host as unknown as Element, oversized)
    expect(host.children).toHaveLength(0)
    expect(host.textContent).toContain('too long')
    expect(host.style.aspectRatio).toBe('auto')
    expect(host.style.minHeight).toBe('0')

    renderQr(host as unknown as Element, 'https://mira.cc/?room=public-alpine')
    expect(host.children).toHaveLength(1)
    expect(host.style.aspectRatio).toBe('')
    expect(host.style.minHeight).toBe('')
  } finally {
    globalThis.document = prevDoc
  }
})
