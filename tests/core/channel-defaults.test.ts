import { previewFixture as declaration } from './previewFixture'
import { expect, it, vi } from 'vitest'

it('keeps identical defaults on production and beta before and after registration (#680)', async () => {
  vi.resetModules()
  const { applyChannelDefaults, defaultForChannel, defineParam, params } = await import('../../shared/params')
  const param = defineParam<number>(declaration)
  const unified = params.all().map(p => [p.def.id, p.def.default])
  expect(param.value).toBe(1)
  expect(defaultForChannel(param.def, 'production')).toBe(1)
  expect(defaultForChannel(param.def, 'beta')).toBe(1)

  applyChannelDefaults('beta')
  expect(params.all().map(p => [p.def.id, p.def.default])).toEqual(unified)
  expect(param.value).toBe(1)

  applyChannelDefaults('production')
  expect(params.all().map(p => [p.def.id, p.def.default])).toEqual(unified)
  expect(param.value).toBe(1)

  params.set(param.def.id, 0)
  applyChannelDefaults('beta')
  expect(param.value).toBe(0)
  expect(params.snapshot('world', true)[param.def.id]).toBe(0)

  vi.resetModules()
  const fresh = await import('../../shared/params')
  fresh.applyChannelDefaults('beta')
  const lazy = fresh.defineParam<number>(declaration)
  expect(lazy.value).toBe(1)
  expect(lazy.def.default).toBe(1)
  expect(declaration.default).toBe(1)
})
