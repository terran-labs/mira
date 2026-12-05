import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const galaxy = readFileSync(new URL('../../src/ui/galaxy/Galaxy.ts', import.meta.url), 'utf8')

it('sizes the letter overlay from the same padding box as the sky', () => {
  const observer = galaxy.slice(galaxy.indexOf('new ResizeObserver('), galaxy.indexOf('this.resizeObserver.observe(host)'))
  expect(observer).toContain('this.hostWidth = this.host.clientWidth')
  expect(observer).toContain('this.hostHeight = this.host.clientHeight')
  expect(observer).not.toContain('contentRect')
})

it('draws letters into the galaxy during smear and dive', () => {
  expect(galaxy).toContain('const crisp = !smear && this.dive <= 0')
  expect(galaxy).toContain('crisp ? 1 : 0')
  expect(galaxy).toContain('const box = crisp ? this.wordmarkScreenBox() : null')
})

it('fills the halo behind solid letters and keeps veil interiors clear', () => {
  expect(galaxy).toContain('d < 0.3 && (uMarkSolid > 0.5 || d > 0.0)')
  expect(galaxy).toContain('exp(-max(d, 0.0) / 0.06)')
})
