import { defineConfig, loadEnv, type ConfigEnv, type UserConfig } from 'vite'
import mira from './vite.config'

const STUDY_ORIGIN = 'VITE_MIRA_DESERT_STUDY_ORIGIN'

export function desertStudyConfig(
  { command, isPreview }: Pick<ConfigEnv, 'command' | 'isPreview'>,
  brokerOrigin: string | undefined,
  configuredOrigin: string | undefined,
): UserConfig {
  if (command !== 'serve' || isPreview) throw new Error('The Desert study requires the Vite development server.')

  const origin = brokerOrigin ? URL.parse(brokerOrigin) : null
  if (!origin || origin.protocol !== 'https:' || origin.origin !== brokerOrigin) {
    throw new Error('PASEO_PREVIEW_ORIGIN must be the exact HTTPS origin of the dedicated Desert preview.')
  }
  if (configuredOrigin !== undefined && configuredOrigin !== origin.origin) {
    throw new Error('VITE_MIRA_DESERT_STUDY_ORIGIN conflicts with PASEO_PREVIEW_ORIGIN.')
  }

  return {
    ...mira,
    define: { ...mira.define, [`import.meta.env.${STUDY_ORIGIN}`]: JSON.stringify(origin.origin) },
    // Keep asset and HMR handling from Mira, without the multiplayer launcher or proxy.
    plugins: mira.plugins?.filter(plugin =>
      !(plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'mira-room-server')),
    server: {
      ...mira.server,
      allowedHosts: [origin.hostname],
      proxy: undefined,
      hmr: { protocol: 'wss', host: origin.hostname, clientPort: Number(origin.port || 443) },
    },
  }
}

export default defineConfig(env => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The Desert study requires a development environment.')
  }
  const configuredOrigin = loadEnv(env.mode, process.cwd(), STUDY_ORIGIN)[STUDY_ORIGIN]
  return desertStudyConfig(env, process.env.PASEO_PREVIEW_ORIGIN, configuredOrigin)
})
