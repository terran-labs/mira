const failureText = {
  // The same words in every browser and in the apps, so no one browser is named.
  NotAllowedError: 'The microphone is not allowed. Allow it for Mira in your browser or device settings, then turn voice on again.',
  NotFoundError: 'No microphone found.',
  NotReadableError: 'The microphone is in use or the system refused it.',
  AbortError: 'The microphone is in use or the system refused it.',
  OverconstrainedError: 'The microphone cannot provide the requested settings.',
  SecurityError: 'The microphone is blocked here. Open mira.cc directly in your browser.',
  TypeError: 'The microphone is not available here. Open mira.cc directly in your browser.',
  'Capture API unavailable': 'This browser cannot use a microphone. Open mira.cc directly in your browser.',
  'WebRTC unavailable': 'This browser cannot make a voice connection.',
  'Game audio unavailable': 'The game audio output could not start.',
  'No live track': 'Capture returned without a live microphone track.',
  'Track ended': 'The system stopped the microphone.',
  'Negotiation failed': 'The voice connection could not be set up.',
  'Connection failed': 'The voice connection dropped.',
  InvalidStateError: 'The page is inactive or its audio session cannot capture. Check Voice diagnostics.',
  Error: 'Microphone capture failed.',
  UnknownError: 'Microphone capture failed.',
} as const

export type CaptureFailure = keyof typeof failureText

/** Only recognized names cross into diagnostics. Browser messages can contain device labels. */
export function failureName(error: unknown): CaptureFailure {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined
  return typeof name === 'string' && Object.hasOwn(failureText, name) ? name as CaptureFailure : 'UnknownError'
}

export function describeFailure(reason: CaptureFailure): string {
  return `${failureText[reason]} (${reason})`
}
