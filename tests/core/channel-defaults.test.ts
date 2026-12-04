import { previewFixture as declaration } from './previewFixture'
import { expect, it, vi } from 'vitest'

it('uses beta defaults before and after registration and keeps an explicit production value', async () => {
  vi.resetModules()
  const { applyChannelDefaults, defaultForChannel, defineParam, params } = await import('../../shared/params')
  const production = defineParam<number>(declaration)
  const shipped = params.all().map(p => [p.def.id, p.def.default])
  expect(production.value).toBe(0)
  applyChannelDefaults('beta')
  expect(production.def.default).toBe(1)
  expect(production.value).toBe(1)
  expect(defaultForChannel(production.def, 'production')).toBe(0)
  applyChannelDefaults('production')
  expect(params.all().map(p => [p.def.id, p.def.default])).toEqual(shipped)
  expect(production.value).toBe(0)
  params.set(production.def.id, 0)
  applyChannelDefaults('beta')
  expect(production.value).toBe(0)
  expect(params.snapshot('world', true)[production.def.id]).toBe(0)

  vi.resetModules()
  const fresh = await import('../../shared/params')
  fresh.applyChannelDefaults('beta')
  const lazy = fresh.defineParam<number>(declaration)
  expect(lazy.value).toBe(1)
  expect(lazy.def.default).toBe(1)
  expect(declaration.default).toBe(0)
})
