import { describe, expect, it } from 'vitest'
import mira from '../../vite.config'
import { desertStudyConfig } from '../../vite.desert-study.config'
import { readDesertStudy } from '../../src/core/desertStudy'

const dev = { command: 'serve' } as const
const origin = 'https://desert-study.example.test:32800'
const originKey = 'import.meta.env.VITE_MIRA_DESERT_STUDY_ORIGIN'
const study = '/?desertStudy=v1&seed=746031'

function pluginNames(plugins: ReturnType<typeof desertStudyConfig>['plugins']) {
  return plugins?.flatMap(plugin =>
    plugin && typeof plugin === 'object' && 'name' in plugin ? [plugin.name] : [])
}

describe('offline Desert study Vite config', () => {
  it('forwards only the exact broker origin and keeps WSS HMR', () => {
    const config = desertStudyConfig(dev, origin, origin)
    expect(config.server?.allowedHosts).toEqual(['desert-study.example.test'])
    expect(config.server?.hmr).toEqual({ protocol: 'wss', host: 'desert-study.example.test', clientPort: 32800 })
    const originDefinition = config.define?.[originKey]
    expect(originDefinition).toBe(JSON.stringify(origin))
    const capability = { dev: true, secure: true, origin: JSON.parse(originDefinition as string) as string }
    expect(readDesertStudy(new URL(study, origin), capability)).toEqual({ seed: 746031 })
    expect(() => readDesertStudy(new URL(study, 'https://desert-study.example.test'), capability)).toThrow()
    expect(() => readDesertStudy(new URL('/', origin), capability)).toThrow()
    expect(() => readDesertStudy(new URL(study + '&room=public-ares', origin), capability)).toThrow()
  })

  it('keeps the ordinary config intact while removing the room launcher and every proxy', () => {
    const config = desertStudyConfig(dev, origin, undefined)
    expect(config.server?.proxy).toBeUndefined()
    expect(pluginNames(config.plugins)).toEqual(pluginNames(mira.plugins)?.filter(name => name !== 'mira-room-server'))
    expect(mira.server?.proxy).toHaveProperty('/ws')
    expect(pluginNames(mira.plugins)).toContain('mira-room-server')
    expect(mira.define?.[originKey]).toBeUndefined()
  })

  it.each([
    undefined, '', 'http://desert-study.example.test', origin + '/', origin + '?seed=1',
    'https://someone@desert-study.example.test', 'https://desert-study.example.test:443',
  ])('rejects a missing, insecure or noncanonical origin (%s)', brokerOrigin => {
    expect(() => desertStudyConfig(dev, brokerOrigin, undefined)).toThrow('PASEO_PREVIEW_ORIGIN')
  })

  it('rejects a conflicting client origin, a build, and Vite preview mode', () => {
    expect(() => desertStudyConfig(dev, origin, 'https://other.example.test')).toThrow('conflicts')
    expect(() => desertStudyConfig({ command: 'build' }, origin, undefined)).toThrow()
    expect(() => desertStudyConfig({ ...dev, isPreview: true }, origin, undefined)).toThrow()
  })
})
