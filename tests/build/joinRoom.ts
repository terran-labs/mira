import type { Peer, Room } from '../../server/room'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { RoomBuild } from '../../src/build/roomBuild'

export class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
  }
  close(): void {}
  of<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.json.filter(m => m.type === type) as never
  }
}

/** A client in the room: its socket, and its copy of the room's build fed by what the room sends. */
export function joinRoom(room: Room, name: string, reads = true, resume = '', copy = new RoomBuild(), aid = '', params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, alpineRelief4: true, name, params, ...(reads ? { buildSync: 1 } : {}), ...(resume ? { resume } : {}), ...(aid ? { aid } : {}), ...extra }))
  const welcome = peer.of('welcome')[0]
  let builder = welcome.game.builder ?? 0
  let lies = false, dropped = false
  let read = 0
  /** Everything the room has said since the last call, or its next `most` messages. */
  const pump = (most = Infinity) => {
    for (; read < peer.json.length && most > 0; read++, most--) {
      const msg = peer.json[read]
      if (msg.type === 'welcome') {
        copy.onWelcome(msg.buildSync === true, msg.buildWorld, { send: m => room.receive(peer, JSON.stringify(m)), builder: () => dropped ? 0 : lies ? msg.id : builder, me: () => msg.id })
      } else if (msg.type === 'build') copy.onPart(msg)
      else if (msg.type === 'build-authors') copy.onAuthors(msg)
      else if (msg.type === 'build-edit') copy.onEdit(msg)
      else if (msg.type === 'build-ok') copy.onOk(msg)
      else if (msg.type === 'build-no') copy.onNo(msg)
      else if (msg.type === 'game') builder = msg.game.builder ?? 0
    }
  }
  pump()
  return { peer, copy, pump, welcome, /** A client that ignores what the room says about who builds. */
    lie: () => { lies = true },
    /** The connection is lost, and not on purpose: whether the room had this player down as who started its world. */
    drop: () => { const started = builder === welcome.id; dropped = true; return started } }
}
