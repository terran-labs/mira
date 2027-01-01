/**
 * Who may switch the weather still being worked on, and where it is offered (#954). A public room starts with its
 * sliders unlocked. Bugs these catch: a guest raising a weather setting puts the settings veil up on everyone in
 * the room; a player finds an unfinished one in the settings; and the host's own choice, or one from a world
 * link, stops arriving because the setting is hidden.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Peer, Room } from '../../server/room'
import { params } from '../../shared/params'
import { weatherCapCloud, weatherDrying, weatherPictureSteps, weatherShared, weatherStormCloud, weatherSystemSpeed, weatherWetting, weatherWindTerrain } from '../../shared/previewParams'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { ParamPanel } from '../../src/ui/ParamPanel'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { knownParams } from '../net/known-params'

/** Every setting the panel under test was asked to make a control for. */
const offered = vi.hoisted(() => new Set<string>())
vi.mock('tweakpane', () => ({
  Pane: class {
    addFolder() { return { addBinding: (_: unknown, id: string) => { offered.add(id); return { on: () => ({ disabled: false }) } } } }
    refresh() {}
    dispose() {}
  },
}))

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
}

const UNFINISHED = [weatherShared, weatherSystemSpeed, weatherWetting, weatherDrying, weatherCapCloud, weatherStormCloud]
const HOSTS = [...UNFINISHED, weatherWindTerrain]

afterEach(() => { vi.unstubAllGlobals(); applyPlanet('volcanic', 1, { resetWorld: true }) })

describe('the weather settings still being worked on', () => {
  it('are the host\'s to change in an unlocked room, and reach everyone in it', () => {
    const room = new Room('weather', { now: () => 100_000 })
    const say = (peer: Peer, msg: object) => room.receive(peer, JSON.stringify(msg))
    const join = (name: string) => {
      const peer = new FakePeer()
      room.connect(peer)
      say(peer, { type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: {}, largeWelcome: true })
      return peer
    }
    const host = join('Host'), guest = join('Guest')
    for (const { def } of HOSTS) {
      const was = knownParams(host.json)[def.id]
      say(guest, { type: 'param', id: def.id, value: def.max })
      expect(knownParams(host.json)[def.id], `${def.id}: a guest's change must not reach the host`).toBe(was)
      expect(guest.json.at(-1), `${def.id}: the guest is put back`).toEqual({ type: 'param', id: def.id, value: was, from: 0 })
      // Past its range, as a hand written link can ask for: the room holds it to the most there is.
      say(host, { type: 'param', id: def.id, value: def.max! * 10 })
      expect(knownParams(guest.json)[def.id], `${def.id}: the host's change must reach the guest`).toBe(def.max)
    }
    const late = knownParams(join('Late').json)
    for (const { def } of HOSTS) expect(late[def.id], `${def.id}: whoever joins later gets it too`).toBe(def.max)
  })

  it('are not offered by the settings, and still come with a world link', () => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { createElement: () => ({ append() {}, remove() {} }), body: { append() {} } })
    const panel = new ParamPanel()
    panel.show()
    expect(offered.has(weatherWindTerrain.def.id), 'the panel was built').toBe(true)
    // How often this device draws travelling weather is each player's own, and does nothing until weather travels.
    for (const { def } of [...UNFINISHED, weatherPictureSteps]) {
      expect(offered.has(def.id), `${def.id} must not be offered`).toBe(false)
      // The inspector leaves out what is hidden by the same flag (Inspector.ts build).
      expect(def.hidden, def.id).toBe(true)
    }
    panel.dispose()
    applyWorldLink(`alpine.7~${UNFINISHED.map(p => `${p.def.id}=${p.def.max}`).join(',')}`)
    for (const p of UNFINISHED) expect(params.get(p.def.id)!.value, p.def.id).toBe(p.def.max)
  })
})
