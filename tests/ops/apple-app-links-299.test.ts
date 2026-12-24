/**
 * Invitations that open Mira's Apple apps (#299). Bugs each case would catch:
 * - a tapped invitation opening the browser although the app is installed (no association file,
 *   or one iOS rejects: wrong content type, wrong app identifier);
 * - the production site handing its links to the beta app, or the beta site to production;
 * - policy pages and downloads pulled out of the browser into the game;
 * - a deployment with no team configured serving a file that names no real app.
 */
import { describe, expect, it } from 'vitest'
import worker from '../../server/worker'

const PATH = '/.well-known/apple-app-site-association'
const get = (origin: string, team?: string) =>
  worker.fetch(new Request(origin + PATH), { APPLE_TEAM_ID: team, ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } } as never)

describe('which app a site vouches for', () => {
  it('is its own channel\'s app, as JSON, for the root page only', async () => {
    for (const [origin, app] of [['https://mira.cc', 'cc.mira.app'], ['https://beta.mira.cc', 'cc.mira.beta']]) {
      const response = await get(origin, 'ABCDE12345')
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/json')
      const { applinks } = await response.json() as { applinks: { details: { appIDs: string[]; components: Record<string, string>[] }[] } }
      expect(applinks.details).toHaveLength(1)
      expect(applinks.details[0].appIDs).toEqual([`ABCDE12345.${app}`])
      expect(applinks.details[0].components.map(c => c['/'])).toEqual(['/'])
    }
  })

  it('says nothing without a valid team', async () => {
    for (const team of [undefined, '', 'short', 'abcde12345', 'ABCDE12345.cc.mira.app']) {
      expect((await get('https://mira.cc', team)).status, String(team)).toBe(404)
    }
  })
})
