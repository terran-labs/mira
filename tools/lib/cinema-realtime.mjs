/**
 * Real-time drafts (tools/cinema.mjs --realtime, issue 619): a draft encoded in the page.
 *
 * The world is stepped exactly as in any capture: one fixed 1/fps step a recorded frame on the
 * capture clock, so cues, the camera rig, the two clocks, takes and the start-state check behave
 * the same. What changes is what happens to the drawn frame: instead of reading it back to the CPU
 * and sending six megabytes over the socket to ffmpeg, the page hands the canvas to the browser's
 * own hardware video encoder (WebCodecs VideoEncoder), stamped with its exact time (frame index /
 * fps), and only the encoded stream crosses the socket. ffmpeg copies it into an .mp4 without
 * re-encoding. On 11 December 2026 the readback, the socket and ffmpeg's encode were most of a
 * 1080p draft frame's cost.
 *
 * Drafts only: there is no pixel readback, so no sub-frames (motion blur, depth of field), no matte
 * and no pixel hashes; and no resumable parts.
 */

/** Codecs tried in order: HEVC (Main, level 4.1) then H.264 (High, level 5.1), both Annex B. */
export const REALTIME_CODECS = [
  { name: 'hevc', codec: 'hvc1.1.6.L123.B0', format: 'hevc', bitstream: { hevc: { format: 'annexb' } } },
  { name: 'h264', codec: 'avc1.640033', format: 'h264', bitstream: { avc: { format: 'annexb' } } },
]
/** Bits a second for a 1920 x 1080 draft at 30 fps, scaled by pixels and rate (a review copy, not a master). */
export const REALTIME_BITRATE_1080P30 = 30e6
/** A keyframe every this many seconds, so a draft can be scrubbed. */
export const REALTIME_KEY_SECONDS = 1
/** Encoded frames that may wait in the page's encoder before the next frame is drawn. */
export const REALTIME_QUEUE = 4

/** The bitrate for a size and rate. */
export function realtimeBitrate(width, height, fps) {
  return Math.round(REALTIME_BITRATE_1080P30 * (width * height) / (1920 * 1080) * fps / 30)
}

/**
 * Frame `index`'s timestamp and duration in microseconds, as WebCodecs takes them: exact integers
 * that add up, frame after frame, to the film's seconds (never drifting by rounding).
 */
export function frameTiming(index, fps) {
  const t = Math.round(index * 1e6 / fps)
  return { timestamp: t, duration: Math.round((index + 1) * 1e6 / fps) - t }
}

/**
 * What a real-time draft cannot do, as reasons, from the scene and options as cinema.mjs holds
 * them: empty when it can run.
 */
export function realtimeRefusals(scene, options) {
  const no = []
  if (scene.blur) no.push('motion blur needs sub-frames read back from the GPU (--no-blur, or a stepped draft)')
  if (scene.lens) no.push('a lens needs sub-frames (--no-lens)')
  if (scene.matte) no.push('a matte needs its pixels read back (a stepped capture with --matte)')
  if (options.compare !== undefined) no.push('--compare compares pixel hashes, which a real-time draft does not make (compare the takes instead)')
  if (typeof options.encoder === 'string') no.push('--encoder: a real-time draft is encoded in the page (HEVC, or H.264 where HEVC is not offered)')
  return no
}

/**
 * ffmpeg's arguments to put the page's encoded stream into an .mp4 unchanged: the raw Annex B
 * stream read at exactly `fps`, copied, tagged BT.709 limited range as the browser encodes it.
 */
export function realtimeMuxArgs({ format, fps, output }) {
  // `-r` on the input, not `-framerate`: the raw stream's own timing info (which Chrome's encoder
  // writes at twice the frame rate) otherwise wins, and a 3 s draft came out 1.43 s long (measured
  // 12 December 2026); `-r` stamps frame n at n / fps exactly.
  return ['-hide_banner', '-loglevel', 'error', '-y', '-f', format, '-r', String(fps), '-i', 'pipe:0',
    '-c', 'copy', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart+write_colr', output]
}

/**
 * The page's encoder, set up in recordShot (run in the page by its source, so self-contained):
 * tries each codec, then returns { name, format, encode(source, index), flush() }. `send` takes
 * each encoded chunk's bytes. Throws when the browser offers none of them.
 */
export async function pageRealtimeEncoder({ codecs, width, height, fps, bitrate, keyEvery, queue, send }) {
  let chosen = null
  for (const c of codecs) {
    const config = { codec: c.codec, width, height, bitrate, framerate: fps, hardwareAcceleration: 'prefer-hardware', latencyMode: 'quality', ...c.bitstream }
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) { chosen = { ...c, config }; break } } catch { /* next */ }
  }
  if (!chosen) throw new Error(`this browser offers no video encoder for ${codecs.map((c) => c.codec).join(' or ')} at ${width} x ${height}`)
  let failure = null, chunks = 0
  const encoder = new VideoEncoder({
    output: (chunk) => { const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); chunks++; send(bytes) },
    error: (e) => { failure = e },
  })
  encoder.configure(chosen.config)
  return {
    name: chosen.name, format: chosen.format, codec: chosen.codec,
    get chunks() { return chunks },
    /** Encode the canvas as frame `index`; call in the task that drew it. Resolves once the queue has room. */
    async encode(source, index) {
      if (failure) throw failure
      const t = Math.round(index * 1e6 / fps), d = Math.round((index + 1) * 1e6 / fps) - t
      const frame = new VideoFrame(source, { timestamp: t, duration: d })
      try { encoder.encode(frame, { keyFrame: index % keyEvery === 0 }) } finally { frame.close() }
      while (encoder.encodeQueueSize > queue) await new Promise((ok) => encoder.addEventListener('dequeue', ok, { once: true }))
      if (failure) throw failure
    },
    async flush() { await encoder.flush(); encoder.close(); if (failure) throw failure },
  }
}
