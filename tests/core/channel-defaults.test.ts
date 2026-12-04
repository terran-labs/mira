import { expect, it, vi } from 'vitest'

it('uses beta defaults before and after registration and keeps an explicit production value', async () => {
  vi.resetModules()
  const { applyChannelDefaults, defaultForChannel, defineParam, params } = await import('../../shared/params')
  const declaration = {
    id: 'test.channelPreview', label: 'Preview', group: 'Test', scope: 'world',
    default: false, betaDefault: true,
  } as const
  const production = defineParam<boolean>(declaration)
  const shipped = params.all().map(p => [p.def.id, p.def.default])
  expect(production.value).toBe(false)
  applyChannelDefaults('beta')
  expect(production.def.default).toBe(true)
  expect(production.value).toBe(true)
  expect(defaultForChannel(production.def, 'production')).toBe(false)
  applyChannelDefaults('production')
  expect(params.all().map(p => [p.def.id, p.def.default])).toEqual(shipped)
  expect(production.value).toBe(false)
  params.set(production.def.id, false)
  applyChannelDefaults('beta')
  expect(production.value).toBe(false)
  expect(params.snapshot('world', true)[production.def.id]).toBe(false)

  vi.resetModules()
  const fresh = await import('../../shared/params')
  fresh.applyChannelDefaults('beta')
  const lazy = fresh.defineParam<boolean>(declaration)
  expect(lazy.value).toBe(true)
  expect(lazy.def.default).toBe(true)
  expect(declaration.default).toBe(false)
})
