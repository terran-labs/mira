/**
 * Opus discontinuous transmission (#857). A browser stops sending a packet every 20 ms through
 * silence, and sends a short comfort-noise update a few times a second instead, only when the
 * description it receives from the far side carries `usedtx=1` on the Opus format line. The
 * relay's descriptions do not carry it, so it is added here, to every description the relay
 * sends: the relay re-offers the whole connection each time a speaker is added, and one
 * description without the flag would switch the saving off again.
 *
 * Only Opus format lines change, in every media section (the relay repeats the same payload
 * type in each). A description with no Opus in it comes back untouched.
 */
export function withOpusDtx(sdp: string): string {
  const lines = sdp.split('\r\n')
  const out: string[] = []
  /** Opus payload types of the section being read, with the index in `out` of each one's rtpmap line. */
  let opus = new Map<string, number>()
  /** Those that had a format line of their own in this section. */
  let described = new Set<string>()
  const close = () => {
    // An Opus type with no format line gets one, straight after its rtpmap line. Last first, so
    // earlier indexes stay right.
    const missing = [...opus].filter(([type]) => !described.has(type)).sort((a, b) => b[1] - a[1])
    for (const [type, at] of missing) out.splice(at + 1, 0, `a=fmtp:${type} usedtx=1`)
    opus = new Map(); described = new Set()
  }
  for (const line of lines) {
    if (line.startsWith('m=')) close()
    const map = /^a=rtpmap:(\d+) opus\/48000/i.exec(line)
    if (map) opus.set(map[1], out.length)
    const fmtp = /^a=fmtp:(\d+) (.*)$/.exec(line)
    if (fmtp && opus.has(fmtp[1])) {
      described.add(fmtp[1])
      out.push(/(^|;)\s*usedtx=/.test(fmtp[2]) ? line : `${line};usedtx=1`)
      continue
    }
    out.push(line)
  }
  close()
  return out.join('\r\n')
}
