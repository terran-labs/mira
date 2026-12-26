/** Voice field diagnostics (README, "Other switches for this visit"). Kept apart from VoiceControl so reading them loads no voice code. */
export interface VoiceSwitches {
  /** ?voiceout=element */
  elementVoice: boolean
  /** ?voicelisten=1 */
  listenOnly: boolean
  /** ?voiceec=0 turns echo cancellation off. */
  echoCancellation: boolean
  /** ?voicerelay=1 */
  relayOnly: boolean
  /** ?voicedtx=0 keeps sending through silence, to compare (#857). Left out means on. */
  dtx?: boolean
}

export function voiceSwitches(query: URLSearchParams): VoiceSwitches {
  return {
    elementVoice: query.get('voiceout') === 'element',
    listenOnly: query.get('voicelisten') === '1',
    echoCancellation: query.get('voiceec') !== '0',
    relayOnly: query.get('voicerelay') === '1',
    dtx: query.get('voicedtx') !== '0',
  }
}

