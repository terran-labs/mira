/**
 * World settings on their way to the room, gathered so that one action is one message.
 *
 * Pasting a world, resetting a card or replaying the changes made during a dropout sets
 * dozens of settings in one tick. Sent one message each, they ran into the room's limit of
 * 40 messages a second per player: the room kept the first forty and dropped the rest without
 * a word, so everyone else stood on a mixture of two worlds (#967). Changes made in the same
 * tick now leave together as one `params` message (a few when very large), which the room
 * takes whole. A single change, such as a slider move, still leaves as a plain `param`.
 */
import { MAX_PARAM_BATCH, type ClientMessage, type ParamWireValue } from '../../shared/protocol'

/** Kept well under MAX_JSON_BYTES so a batch of long values is split, never refused for size. */
const MAX_BATCH_CHARS = 6000

export class ParamOutbox {
  private readonly pending = new Map<string, ParamWireValue>()
  private scheduled = false

  /**
   * @param send writes one message to the room
   * @param batches whether this room's welcome said it understands `params` (an older room does not)
   * @param defer runs the flush once the current tick's changes are all in
   */
  constructor(
    private readonly send: (msg: ClientMessage) => void,
    private readonly batches: () => boolean,
    // Wrapped, never stored bare: a browser throws "Illegal invocation" when queueMicrotask is
    // called as a method of another object, though Node does not.
    private readonly defer: (run: () => void) => void = run => queueMicrotask(run),
  ) {}

  /** A setting changed here. The latest value of a setting wins, in the order last set. */
  push(id: string, value: ParamWireValue): void {
    this.pending.delete(id)
    this.pending.set(id, value)
    if (this.scheduled) return
    this.scheduled = true
    this.defer(() => { this.scheduled = false; this.flush() })
  }

  /** Send what is waiting now. Called before any other message so the order on the wire is the order of events. */
  flush(): void {
    if (!this.pending.size) return
    const entries = [...this.pending]
    this.pending.clear()
    if (entries.length === 1 || !this.batches()) {
      for (const [id, value] of entries) this.send({ type: 'param', id, value })
      return
    }
    let values: Record<string, ParamWireValue> = {}
    let count = 0, chars = 0
    const flushChunk = () => {
      if (count) this.send({ type: 'params', values })
      values = {}; count = 0; chars = 0
    }
    for (const [id, value] of entries) {
      const size = id.length + JSON.stringify(value).length + 4
      if (count >= MAX_PARAM_BATCH || (count && chars + size > MAX_BATCH_CHARS)) flushChunk()
      values[id] = value
      count++; chars += size
    }
    flushChunk()
  }
}
