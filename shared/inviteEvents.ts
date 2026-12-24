export const inviteEvents = ['shown', 'copied', 'qr', 'arrival', 'play'] as const
export type InviteEvent = typeof inviteEvents[number]
