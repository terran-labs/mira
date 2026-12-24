import { loadTrackPod } from '../trackPod'
import { CYBER_CONFIG } from './params'

/** The Cyber's body and running gear for a configuration, from files of their own. Rejects when they cannot be fetched. */
export const loadCyberPieces = (config: number) => Promise.all([
  import('./stockBase').then(module => module.loadCyberShape(config)),
  config === CYBER_CONFIG.tracks ? loadTrackPod() : null,
])
