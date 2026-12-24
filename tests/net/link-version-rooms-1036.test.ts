/**
 * Versioned world settings and the room server (#1036).
 *
 * A row in LINK_VERSIONS is a world setting that starts life switched on for fresh worlds: the
 * Alpine landform, rivers, shelves, outer roads. A build from before a row either does not know
 * the setting at all or lowers its new value to the highest one it does know, and builds its
 * ground from that. The bugs each case below would catch:
 *
 * - two builds whose settings tables differ standing in one room, each on its own ground. What
 *   keeps them apart is the same-release seating of #836, so this fails the day that is weakened;
 * - a lane adding its row while declaring the setting only in a module the room never imports
 *   (AGENTS.md: a world setting is declared where server/room.ts imports it). The room would then
 *   drop the setting, or keep it without knowing its range or default, while clients build from it;
 * - a row whose fresh or legacy value the room itself lowers, so the room and its clients disagree
 *   on the same build.
 *
 * This file imports nothing from src/: the registry it sees is exactly the room server's.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import worker, { forgetOwnVersion } from '../../server/worker'
import { releaseRoomId, UNNAMED_RELEASE } from '../../server/registry'
import { params, sanitize, worldGravity } from '../../shared/params'
import { LINK_VERSIONS, linkRowProblems, type LinkVersionRow } from '../../shared/worldLinkVersion'

const CURRENT = '26.12.2400'
const BEFORE_THE_ROW = '26.12.2313'
const AFTER_IT = '26.12.2501'

/** Where a deployment on CURRENT sends each socket for one address. */
async function seats(queries: string[]): Promise<string[]> {
  const seated: string[] = []
  const env = {
    ASSETS: {
      async fetch(req: Request): Promise<Response> {
        if (new URL(req.url).pathname === '/build.json') return Response.json({ version: `v${CURRENT}` })
        return new Response('not found', { status: 404 })
      },
    },
    ROOMS: {
      idFromName: (name: string) => ({ name }),
      get: (id: { name: string }) => ({ async fetch(): Promise<Response> { seated.push(id.name); return new Response(null, { status: 200 }) } }),
    },
  }
  for (const query of queries) {
    await worker.fetch(new Request(`https://mira.cc/ws?${query}`, { headers: { Upgrade: 'websocket' } }), env as never)
  }
  return seated
}

/** The room's own answer for a row: its registry, and the validation it stores a setting through. */
const roomProblems = (row: LinkVersionRow) => linkRowProblems(
  row,
  id => params.get(id)?.def,
  (id, value) => sanitize(params.get(id)!.def, value),
)

beforeEach(() => forgetOwnVersion())

describe('builds with different settings tables', () => {
  it('are never seated in one room for the same address', async () => {
    for (const room of ['friends', 'lobby']) {
      const [current, older, newer, unnamed] = await seats([
        `room=${room}&rel=${CURRENT}`, `room=${room}&rel=${BEFORE_THE_ROW}`, `room=${room}&rel=${AFTER_IT}`, `room=${room}`,
      ])
      expect(current).toBe(room)
      expect(older).toBe(releaseRoomId(room, BEFORE_THE_ROW))
      expect(newer).toBe(releaseRoomId(room, AFTER_IT))
      expect(unnamed).toBe(releaseRoomId(room, UNNAMED_RELEASE))
      expect(new Set([current, older, newer, unnamed]).size).toBe(4)
    }
  })
})

describe('every versioned world setting, as the room server meets it', () => {
  it('is declared where the room imports it, and stored at its fresh and legacy values exactly', () => {
    expect(LINK_VERSIONS.flatMap(roomProblems)).toEqual([])
  })

  // The table is empty until the first lane merges its row, so the check is proved on rows it must reject.
  it('names a setting the room does not declare', () => {
    expect(roomProblems({ version: 1, id: 'terrain.noSuchSetting1036', value: 1, legacy: 0 }))
      .toEqual(['terrain.noSuchSetting1036: the room does not declare this setting'])
  })

  it('names a value the room would lower, and a setting the room never shares', () => {
    const { id, max, default: gravity } = worldGravity.def as { id: string; max: number; default: number }
    expect(roomProblems({ version: 1, id, value: gravity, legacy: gravity })).toEqual([])
    expect(roomProblems({ version: 1, id, value: max + 1000, legacy: gravity }))
      .toEqual([`${id}: the room stores value ${max + 1000} as ${max}`])
    const client = params.all().find(p => p.def.scope === 'client')!
    expect(roomProblems({ version: 1, id: client.def.id, value: 1, legacy: 0 }))
      .toEqual([`${client.def.id}: not a world setting, so the room never shares it`])
  })
})
