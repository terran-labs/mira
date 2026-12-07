/**
 * Who may eject or mute whom for everyone (the owner, 25 November 2026; the Foreman's ruling).
 * One rule, here, used by the room server to enforce and by the client to word what it offers.
 *
 * A creator (the server-granted role, feat/creator-badge) may in any room. A host may only in a
 * private room or a parallel universe: in a public world the host is merely whoever arrived first,
 * and on a busy day that stranger must not be able to eject or silence everyone. Nobody acts on
 * themselves, and nobody acts on a creator. Bot removal and personality changes belong to the current host.
 */
export type RoomKind = 'public' | 'universe' | 'private'
export interface Moderator { id: number; host: boolean; role?: 'creator'; bot?: boolean }
export type ModerationReason = 'creator' | 'host-bot' | 'host-private' | 'not-host' | 'public-world' | 'self' | 'target-creator' | 'unknown'

const OK_CREATOR = Object.freeze({ ok: true, reason: 'creator' as const })
const OK_HOST_BOT = Object.freeze({ ok: true, reason: 'host-bot' as const })
const OK_HOST_PRIVATE = Object.freeze({ ok: true, reason: 'host-private' as const })
const DENY_NOT_HOST = Object.freeze({ ok: false, reason: 'not-host' as const })
const DENY_PUBLIC_WORLD = Object.freeze({ ok: false, reason: 'public-world' as const })
const DENY_SELF = Object.freeze({ ok: false, reason: 'self' as const })
const DENY_TARGET_CREATOR = Object.freeze({ ok: false, reason: 'target-creator' as const })
const DENY_UNKNOWN = Object.freeze({ ok: false, reason: 'unknown' as const })

export function botManagement(host: boolean): { ok: boolean; reason: ModerationReason } {
  return host ? OK_HOST_BOT : DENY_NOT_HOST
}

export function canModerate(actor: Moderator | undefined, target: Moderator | undefined, kind: RoomKind): { ok: boolean; reason: ModerationReason } {
  if (!actor || !target || actor.bot) return DENY_UNKNOWN
  if (actor.id === target.id) return DENY_SELF
  if (target.role === 'creator') return DENY_TARGET_CREATOR
  if (actor.role === 'creator') return OK_CREATOR
  if (kind === 'public') return DENY_PUBLIC_WORLD
  return actor.host ? OK_HOST_PRIVATE : DENY_NOT_HOST
}
