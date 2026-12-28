/**
 * World arch (#993): the game's own production build with one page more, farview-cost.html, for a
 * phone that is only ever given finished builds. Never used for a release: `cost-build.mjs` runs it.
 */
import { mergeConfig } from 'vite'
import config from '../../../vite.config'

export default mergeConfig(config, { build: { rolldownOptions: { input: { 'farview-cost': 'tools/dev/world-arch/farview-cost.html' } } } })
