/**
 * Opus DTX flag (#857). Bugs these would catch: a relay description that no browser accepts
 * because a line was damaged, a second flag added on every renegotiation, the flag landing on a
 * codec that is not Opus, and a far side's own explicit choice being overridden.
 */
import { describe, expect, it } from 'vitest'
import { withOpusDtx } from '../../src/voice/dtx'

const lines = (sdp: string) => sdp.split('\r\n')
const SDP = [
  'v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111 63 0', 'a=mid:0',
  'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2', 'a=fmtp:63 111/111', 'a=rtpmap:0 PCMU/8000',
  'm=audio 9 UDP/TLS/RTP/SAVPF 109', 'a=mid:1', 'a=rtpmap:109 opus/48000/2', '',
].join('\r\n')

describe('withOpusDtx', () => {
  it('adds the flag to every Opus format, and to nothing else', () => {
    const out = lines(withOpusDtx(SDP))
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1')
    expect(out).toContain('a=fmtp:109 usedtx=1') // an Opus format with no parameters gets a line of its own
    expect(out).toContain('a=fmtp:63 111/111')
    // Every original line is still there, in order: nothing else moved or changed.
    const kept = out.filter(line => !line.includes('usedtx'))
    expect(kept).toEqual(lines(SDP).filter(line => line !== 'a=fmtp:111 minptime=10;useinbandfec=1'))
  })

  it('flags every media section when the relay repeats one payload type in each', () => {
    const section = (mid: number) => [`m=audio 9 UDP/TLS/RTP/SAVPF 111`, `a=mid:${mid}`, 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1']
    const many = ['v=0', ...section(0), ...section(1), ...section(2), ''].join('\r\n')
    expect(lines(withOpusDtx(many)).filter(line => line === 'a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1')).toHaveLength(3)
  })

  it('is stable: a description that passes through twice is the same as once', () => {
    expect(withOpusDtx(withOpusDtx(SDP))).toBe(withOpusDtx(SDP))
  })

  it('leaves an explicit choice alone', () => {
    const off = SDP.replace('useinbandfec=1', 'useinbandfec=1;usedtx=0')
    expect(lines(withOpusDtx(off))).toContain('a=fmtp:111 minptime=10;useinbandfec=1;usedtx=0')
  })

  it('returns a description without Opus untouched', () => {
    const plain = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=rtpmap:0 PCMU/8000\r\n'
    expect(withOpusDtx(plain)).toBe(plain)
  })
})
