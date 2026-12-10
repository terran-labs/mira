// The conform: each planned segment is cut from its clip, speed changed, reframed for the cut's
// aspect, graded with the show look and written as a ProRes 422 HQ intermediate at the cut's size and
// frame rate; then the segments are joined with hard cuts, dissolves (xfade fade) and dips to black
// (xfade fadeblack) into one picture with the game sound alongside. No slides, no pushes.
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs'
import { ffmpeg, sec } from './ff.mjs'
import { gradeGraph } from './look.mjs'

export const PRORES = ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le']
export const BT709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']
const AUDIO_OUT = ['-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2']

/** Filter text that reframes [in] (iw x ih) to W x H, given the shot's crop centre (from, to) over L seconds. */
function reframe(src, W, H, crop, L) {
  const srcPortrait = src.height > src.width, outPortrait = H > W
  if (srcPortrait === outPortrait || (!outPortrait && Math.abs(src.width / src.height - W / H) < 0.01)) {
    return `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}`
  }
  if (outPortrait) {
    // 16:9 master to 9:16: a full-height crop whose centre may move linearly across the shot.
    const [a, b] = crop
    const cx = a === b ? `${a}` : `(${a}+(${b - a})*min(t/${sec(L)},1))`
    return `crop=w=ih*${W}/${H}:h=ih:x='clip(${cx}*iw-ow/2,0,iw-ow)':y=0,scale=${W}:${H}:flags=lanczos`
  }
  // A 9:16 clip in a 16:9 cut: the clip centred over a blurred, darkened fill of itself.
  return `split[fg][bg];[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=${Math.round(W / 60)},colorlevels=romax=0.55:gomax=0.55:bomax=0.55[bgb];[fg]scale=-2:${H}:flags=lanczos[fgs];[bgb][fgs]overlay=(W-w)/2:0`
}

/**
 * Render one segment to `file`. `clip` is { path, width, height, hasAudio } (null for the end card).
 * Returns the file path.
 */
export async function renderSegment(seg, plan, clip, look, lut, file, { gameAudio }) {
  const { width: W, height: H, fps } = plan.format
  const L = seg.renderLength
  const args = []
  let graph
  if (seg.card) {
    args.push('-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${fps}:d=${sec(L + 1)}`)
    graph = `[0:v]format=yuv422p10le,setsar=1[v]`
  } else {
    const need = L * seg.speed + 4 / fps
    args.push('-ss', sec(seg.srcStart), '-t', sec(need), '-i', clip.path)
    const interp = seg.shot.interpolate === 'blend' && seg.speed < 1 ? `framerate=fps=${fps}` : `fps=${fps}`
    graph = [
      `[0:v]setpts=(PTS-STARTPTS)/${seg.speed},${interp},${reframe(clip, W, H, seg.shot.crop, L)},setsar=1,format=gbrp16le[r]`,
      gradeGraph('r', 'gr', look, lut, W, H),
      `[gr]tpad=stop_mode=clone:stop_duration=1,scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le[v]`,
    ].join(';')
  }
  const useGame = gameAudio && !seg.card && clip.hasAudio && seg.speed === 1
  if (useGame) graph += `;[0:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration=${sec(L)},afade=t=in:d=0.01,afade=t=out:st=${sec(Math.max(0, L - 0.01))}:d=0.01[a]`
  else { args.push('-f', 'lavfi', '-t', sec(L), '-i', 'anullsrc=r=48000:cl=stereo'); graph += `;[1:a]anull[a]` }
  args.push('-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-frames:v', String(seg.frames), '-r', String(fps), ...PRORES, ...BT709, ...AUDIO_OUT, '-t', sec(L))
  // Resumable: a segment whose inputs are unchanged (same arguments, LUT content, clip size and date)
  // is reused, so a run stopped part way picks up where it was.
  const stat = clip ? statSync(clip.path) : null
  const key = createHash('sha256').update(JSON.stringify([args, lut.sha, stat && [stat.size, stat.mtimeMs]])).digest('hex')
  const keyFile = `${file}.key`
  if (existsSync(file) && existsSync(keyFile) && readFileSync(keyFile, 'utf8') === key) return file
  const part = `${file}.part`
  await ffmpeg([...args, '-f', 'mov', part], { label: `segment ${seg.card ? 'end card' : seg.shot.id}` })
  renameSync(part, file)
  writeFileSync(keyFile, key)
  return file
}

/** Join rendered segments into one picture with its game sound. Writes ProRes 422 HQ + PCM to `file`. */
export async function joinSegments(plan, files, file) {
  const inputs = files.flatMap(f => ['-i', f])
  const parts = []
  const fps = plan.format.fps
  plan.segments.forEach((_, k) => parts.push(`[${k}:v]setpts=PTS-STARTPTS,fps=${fps},settb=AVTB[v${k}];[${k}:a]asetpts=PTS-STARTPTS[a${k}]`))
  let v = 'v0', a = 'a0'
  for (let k = 1; k < plan.segments.length; k++) {
    const s = plan.segments[k]
    const t = s.transitionIn
    if (t.type === 'cut' || t.duration <= 0) {
      parts.push(`[${v}][${a}][v${k}][a${k}]concat=n=2:v=1:a=1[jv${k}][ja${k}]`)
    } else {
      const offset = s.start - s.headPad
      parts.push(`[${v}][v${k}]xfade=transition=${t.type === 'dip' ? 'fadeblack' : 'fade'}:duration=${sec(t.duration)}:offset=${sec(offset)}[jv${k}]`)
      parts.push(`[${a}][a${k}]acrossfade=d=${sec(t.duration)}:c1=tri:c2=tri[ja${k}]`)
    }
    v = `jv${k}`; a = `ja${k}`
  }
  const fadeIn = plan.fadeIn > 0 ? `,fade=t=in:d=${sec(plan.fadeIn)}` : ''
  parts.push(`[${v}]trim=duration=${sec(plan.duration)}${fadeIn}[vout];[${a}]atrim=duration=${sec(plan.duration)}[aout]`)
  await ffmpeg([...inputs, '-filter_complex', parts.join(';'), '-map', '[vout]', '-map', '[aout]', '-frames:v', String(Math.round(plan.duration * fps)), '-r', String(fps), ...PRORES, ...BT709, ...AUDIO_OUT, file], { label: `join ${plan.cut}`, timeoutS: 7200 })
  return file
}

export const segmentFile = (work, plan, k) => join(work, `${plan.cut}-seg-${String(k).padStart(3, '0')}.mov`)
