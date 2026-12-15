import type { ParamWireValue, ServerMessage } from '../../shared/protocol'

/**
 * The world settings a client knows after its newest welcome, from any delivery. A welcome over
 * MAX_JSON_BYTES sent to a plain hello may carry no settings, and the room follows it with each
 * one as a `param` message (Room.welcome); a largeWelcome hello gets them all in one welcome.
 * Later `param` messages update them. So a test reads the same settings whichever delivery it
 * got, and a new world setting that grows the welcome (issue 632: the Jet's `jet.liquid.*` took
 * the room tests past the limit) does not change what it sees.
 */
export function knownParams(messages: readonly ServerMessage[]): Record<string, ParamWireValue> {
  let from = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].type === 'welcome') { from = i; break }
  if (from < 0) return {}
  const params: Record<string, ParamWireValue> = { ...(messages[from] as Extract<ServerMessage, { type: 'welcome' }>).params }
  for (let i = from + 1; i < messages.length; i++) {
    const m = messages[i]
    if (m.type === 'param') params[m.id] = m.value
  }
  return params
}
