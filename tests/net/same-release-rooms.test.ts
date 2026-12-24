/**
 * Players share a room only on the same Mira release (#836, the owner, 10 December 2026:
 * "Just have multiplayer players join other players with the same version").
 *
 * Every release may change terrain or vehicle tuning, so two releases disagree about where the
 * same vehicle is. The bug each case below would catch:
 * - a tab left open across a release, or a store app carrying an older build, driving in the
 *   same room as players on the current release;
 * - two players on the same older release unable to find each other;
 * - a current player, or a build from before this rule, moved out of the room that holds the
 *   world's saved state;
 * - a caller choosing its own release seat by forging the Worker's header;
 * - a client that is behind never told why its friends are not there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { forgetOwnVersion } from '../../server/worker'
import { RELEASE_HEADER, releaseRoomId } from '../../server/registry'
import { releaseOf } from '../../shared/protocol'
import { serverUrl } from '../../src/net/Connection'

const CURRENT = '26.12.2302'
const OLDER = '26.12.2301'

/** A deployment of `version` whose room namespace records where each socket was sent. */
function deployment(version: string | null = CURRENT) {
  const seated: { id: string; release: string | null }[] = []
  const env = {
    ASSETS: {
      async fetch(req: Request): Promise<Response> {
        if (new URL(req.url).pathname === '/build.json' && version) return Response.json({ version: `v${version}` })
        return new Response('not found', { status: 404 })
      },
    },
    ROOMS: {
      idFromName: (name: string) => ({ name }),
      get: (id: { name: string }) => ({
        async fetch(req: Request): Promise<Response> {
          seated.push({ id: id.name, release: req.headers.get(RELEASE_HEADER) })
          return new Response(null, { status: 200 })
        },
      }),
    },
  }
  const join = (query: string, headers: Record<string, string> = {}) =>
    worker.fetch(new Request(`https://mira.cc/ws?${query}`, { headers: { Upgrade: 'websocket', ...headers } }), env as never)
  return { seated, join }
}

beforeEach(() => forgetOwnVersion())
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('where the room server seats a release', () => {
  it('keeps the current release, and a build that names none, in the room that holds the world', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${CURRENT}`)
    await join(`room=friends&rel=v${CURRENT}`)
    await join('room=friends')
    expect(seated).toEqual([{ id: 'friends', release: null }, { id: 'friends', release: null }, { id: 'friends', release: null }])
  })

  it('seats another release apart from the current one, and together with itself', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${OLDER}`)
    await join(`room=friends&rel=${OLDER}`)
    await join(`room=friends&rel=${CURRENT}`)
    expect(seated.map(s => s.id)).toEqual([releaseRoomId('friends', OLDER), releaseRoomId('friends', OLDER), 'friends'])
    expect(seated[0].id).not.toBe(seated[2].id)
    // The room object learns both releases, so it can tell the client which one everyone else is on.
    expect(seated[0].release).toBe(`${OLDER} ${CURRENT}`)
  })

  it('does the same in the public room, for a release ahead as well as behind', async () => {
    const { seated, join } = deployment()
    await join(`room=lobby&assign=1&rel=${OLDER}`)
    await join('room=lobby&assign=1&rel=27.1.101')
    expect(seated.map(s => s.id)).toEqual([releaseRoomId('lobby', OLDER), releaseRoomId('lobby', '27.1.101')])
  })

  it('cannot collide with a room a player can name', async () => {
    const { seated, join } = deployment()
    await join(`room=${encodeURIComponent(releaseRoomId('friends', OLDER))}&rel=${CURRENT}`)
    expect(seated[0].id).not.toBe(releaseRoomId('friends', OLDER))
  })

  it('ignores a release seat forged by the caller and anything that is not a release', async () => {
    const { seated, join } = deployment()
    await join(`room=friends&rel=${CURRENT}`, { [RELEASE_HEADER]: `${OLDER} ${CURRENT}` })
    await join('room=friends&rel=dev')
    await join('room=friends&rel=../../x')
    expect(seated).toEqual([{ id: 'friends', release: null }, { id: 'friends', release: null }, { id: 'friends', release: null }])
  })

  it('seats everyone together when the deployment does not know its own release', async () => {
    const { seated, join } = deployment(null)
    await join(`room=friends&rel=${OLDER}`)
    expect(seated).toEqual([{ id: 'friends', release: null }])
  })
})

describe('what a client tells the room server', () => {
  it('names its release on every room address, and nothing on a development build', () => {
    vi.stubEnv('PROD', true); vi.stubEnv('VITE_SERVER_URL', undefined)
    vi.stubGlobal('location', { protocol: 'https:', host: 'mira.cc' })
    vi.stubGlobal('__MIRA_BUILD__', `v${CURRENT}`)
    expect(serverUrl('lobby', { assign: '1' })).toBe(`wss://mira.cc/ws?room=lobby&assign=1&rel=${CURRENT}`)
    vi.stubGlobal('__MIRA_BUILD__', 'dev')
    expect(serverUrl('lobby')).toBe('wss://mira.cc/ws?room=lobby')
  })

  it('reads a release with or without its v, and nothing else', () => {
    expect(releaseOf('v26.12.2302')).toBe('26.12.2302')
    expect(releaseOf(' 26.12.2302 ')).toBe('26.12.2302')
    for (const not of [null, undefined, '', 'dev', '26.12', '26.12.2302-beta', '26.12.2302 26.12.2301', 'a.b.c']) expect(releaseOf(not), String(not)).toBeNull()
  })
})
