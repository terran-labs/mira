// The conform: each planned segment is cut from its clip, speed changed, reframed for the cut's
// aspect, graded with the show look and written as a ProRes 422 HQ intermediate at the cut's size and
// frame rate; then the segments are joined with hard cuts, dissolves (xfade fade) and dips to black
// (xfade fadeblack) into one picture with the game sound alongside. No slides, no pushes.
import { join, dirname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { FFPROBE } from './paths.mjs'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs'
import { ffmpeg, sec } from './ff.mjs'
import { gradeGraph } from './look.mjs'
import { trackExpr, cropFor, isTrack } from './subjects.mjs'

export const PRORES = ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le']
export const BT709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv']
const execFileP = promisify(execFile)
const AUDIO_OUT = ['-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2']

/** The crop centre as an ffmpeg expression in t: fixed, linear [from, to] over L seconds, or a track's keys (lib/subjects.mjs). */
function centreExpr(crop, L) {
  if (isTrack(crop)) return `(${trackExpr(crop.keys)})`
  const [a, b] = crop
  return a === b ? `${a}` : `(${a}+(${b - a})*min(t/${sec(L)},1))`
}

/**
 * Filter text that reframes [in] (iw x ih) to W x H, given the shot's crop centre (from, to) over L seconds.
 * `zoom` ({ scale, x, y }, same-aspect shots only) punches in by `scale` and keeps the point at (x, y), as
 * shares of the frame, fixed: { scale: 1.15, y: 0 } keeps the top edge and moves the subject down, to keep
 * it clear of a centred card.
 */
function reframe(src, W, H, crop, L, zoom, wideRect = null) {
  const srcPortrait = src.height > src.width, outPortrait = H > W
  // A 4:3 master in a 16:9 cut: the 16:9 rectangle its manifest records (else the centre, below).
  if (!outPortrait && !srcPortrait && wideRect && Math.abs(src.width / src.height - W / H) > 0.01) {
    const r = wideRect
    if (!(zoom?.scale > 1)) return `crop=${Math.round(src.width * r.w / 2) * 2}:${Math.round(src.height * r.h / 2) * 2}:${Math.round(src.width * r.x)}:${Math.round(src.height * r.y)},scale=${W}:${H}:flags=lanczos`
    // Punched in on a subject: a 16:9 window 1/scale the size of the recorded rectangle, centred at
    // height zoom.y (share of the frame) and at the shot's crop centre across, which may move (from, to).
    const cx = centreExpr(crop, L)
    const cw = Math.round(src.width * r.w / zoom.scale / 2) * 2, ch = Math.round(src.height * r.h / zoom.scale / 2) * 2
    return `crop=${cw}:${ch}:x='clip(${cx}*iw-ow/2,0,iw-ow)':y='clip(${zoom.y ?? 0.5}*ih-oh/2,0,ih-oh)',scale=${W}:${H}:flags=lanczos`
  }
  if (srcPortrait === outPortrait || (!outPortrait && Math.abs(src.width / src.height - W / H) < 0.01)) {
    const z = zoom?.scale > 1 ? zoom : null
    if (!z) return `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}`
    const zw = Math.round(W * z.scale / 2) * 2, zh = Math.round(H * z.scale / 2) * 2
    return `scale=${zw}:${zh}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}:${Math.round((zw - W) * (z.x ?? 0.5))}:${Math.round((zh - H) * (z.y ?? 0.5))}`
  }
  if (outPortrait) {
    // 16:9 or 4:3 master to 9:16: a full-height crop whose centre may move linearly across the shot.
    // zoom { scale, y } punches in, keeping the point at height y fixed (y 0 keeps the top edge): a
    // draft's version stamp in the bottom corner stays out with { scale: 1.06, y: 0 }.
    const cx = centreExpr(crop, L)
    const z = zoom?.scale > 1 ? zoom.scale : 1
    const zy = zoom?.y ?? 0.5
    return `crop=w=ih/${z}*${W}/${H}:h=ih/${z}:x='clip(${cx}*iw-ow/2,0,iw-ow)':y='(ih-oh)*${zy}',scale=${W}:${H}:flags=lanczos`
  }
  // A 9:16 clip in a 16:9 cut: the clip centred over a blurred, darkened fill of itself.
  return `split[fg][bg];[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=${Math.round(W / 60)},colorlevels=romax=0.55:gomax=0.55:bomax=0.55[bgb];[fg]scale=-2:${H}:flags=lanczos[fgs];[bgb][fgs]overlay=(W-w)/2:0`
}

/**
 * A per-shot grade trim, applied before the show look so shots within a chapter match:
 * { exposure: stops, warmth: -0.1..0.1 (red up, blue down), tint: green up, saturation: 1 = unchanged }.
 * One colour matrix (saturation about BT.709 luma, then channel gains). Empty when there is no trim.
 */
export function trimFilter(trim) {
  if (!trim) return ''
  const g = 2 ** (trim.exposure ?? 0), w = trim.warmth ?? 0, t = trim.tint ?? 0, sat = trim.saturation ?? 1
  const L = [0.2126, 0.7152, 0.0722]
  const gains = [1 + w, 1 + t, 1 - w]
  const row = (i, ch) => ['r', 'g', 'b'].map((c, j) => `${ch}${c}=${(gains[i] * (L[j] * (1 - sat) + (i === j ? sat : 0))).toFixed(5)}`).join(':')
  // colorchannelmixer takes coefficients up to 2, so exposure is its own gain, in equal steps of at most 2x.
  const steps = g > 2 || g < 0.5 ? Math.ceil(Math.abs(Math.log2(g))) : (g === 1 ? 0 : 1)
  const step = steps ? g ** (1 / steps) : 1
  const expo = Array.from({ length: steps }, () => `,colorchannelmixer=rr=${step.toFixed(5)}:gg=${step.toFixed(5)}:bb=${step.toFixed(5)}`).join('')
  const color = (w || t || sat !== 1) ? `,colorchannelmixer=${row(0, 'r')}:${row(1, 'g')}:${row(2, 'b')}` : ''
  return color + expo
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
  if (seg.card && seg.background) {
    // A card on a still from a clip: graded like the shots, then blurred and dimmed so the titles read.
    const b = seg.background
    args.push('-ss', sec(b.at ?? 0), '-i', b.path)
    graph = [
      `[0:v]trim=end_frame=1,${reframe(b.info, W, H, [b.crop ?? 0.5, b.crop ?? 0.5], L)},setsar=1,format=gbrp16le[r]`,
      gradeGraph('r', 'gr', look, lut, W, H),
      `[gr]gblur=sigma=${Math.round((b.blur ?? 0.02) * W)}:steps=3,colorchannelmixer=rr=${b.dim ?? 0.45}:gg=${b.dim ?? 0.45}:bb=${b.dim ?? 0.45},loop=loop=${seg.frames + 2}:size=1:start=0,setpts=N/(${fps}*TB),scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le[v]`,
    ].join(';')
  } else if (seg.card) {
    args.push('-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${fps}:d=${sec(L + 1)}`)
    graph = `[0:v]format=yuv422p10le,setsar=1[v]`
  } else {
    const need = L * seg.speed + 4 / fps
    args.push('-ss', sec(seg.srcStart), '-t', sec(need), '-i', clip.path)
    const interp = seg.shot.interpolate === 'blend' && seg.speed < 1 ? `framerate=fps=${fps}` : `fps=${fps}`
    graph = [
      `[0:v]setpts=(PTS-STARTPTS)/${seg.speed},${interp},${reframe(clip, W, H, cropFor(seg.shot, clip, plan.format, seg), L, seg.shot.zoom, W / H > 1.5 ? seg.shot.wideRect : null)},setsar=1,format=gbrp16le${trimFilter(seg.shot.trim)}[r]`,
      gradeGraph('r', 'gr', look, lut, W, H),
      `[gr]tpad=stop_mode=clone:stop_duration=1${seg.start === 0 && plan.fadeIn > 0 ? `,fade=t=in:d=${sec(plan.fadeIn)}` : ''},scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le[v]`,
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

/**
 * Join rendered segments into one picture with its game sound. Writes ProRes 422 HQ + PCM to `file`.
 *
 * ProRes is intra-frame, so shot bodies are joined by stream copy (the concat demuxer, cut on exact
 * frames) and only each transition's overlap is re-encoded: a dissolve or dip of N frames becomes a
 * small file of N frames. The game sound is joined separately by an audio-only filter graph.
 */
export async function joinSegments(plan, files, file) {
  const fps = plan.format.fps
  const segs = plan.segments
  const frames = t => Math.round(t * fps)
  // Overlap with the previous segment (in) and the next (out), in frames.
  const ovIn = k => (k > 0 && segs[k].transitionIn.type !== 'cut' ? frames(segs[k].headPad + segs[k - 1].tailPad) : 0)
  const ovOut = k => (k + 1 < segs.length ? ovIn(k + 1) : 0)
  const dir = dirname(file)
  const list = []
  for (let k = 0; k < segs.length; k++) {
    if (ovIn(k) > 0) {
      const n = ovIn(k), t = segs[k].transitionIn.type
      const tFile = join(dir, `${plan.cut}-trans-${String(k).padStart(3, '0')}.mov`)
      const tailFrom = (segs[k - 1].frames - n) / fps
      await ffmpeg(['-ss', sec(tailFrom), '-i', files[k - 1], '-i', files[k], '-filter_complex',
        `[0:v]trim=end_frame=${n},setpts=PTS-STARTPTS,settb=AVTB[a];[1:v]trim=end_frame=${n},setpts=PTS-STARTPTS,settb=AVTB[b];[a][b]xfade=transition=${t === 'dip' ? 'fadeblack' : 'fade'}:duration=${sec(n / fps)}:offset=0,format=yuv422p10le[v]`,
        '-map', '[v]', '-frames:v', String(n), '-r', String(fps), ...PRORES, ...BT709, tFile], { label: `transition ${k}` })
      list.push(`file '${tFile}'`)
    }
    const a = ovIn(k), b = segs[k].frames - ovOut(k)
    if (b <= a) throw new Error(`${plan.cut}: segment ${k} is shorter than its transitions`)
    // Every frame is a keyframe, so the in point seeks to the frame at or before it: a quarter frame
    // after frame a lands on a. Frames from a quarter frame before b on are dropped. The explicit
    // duration keeps the next file's timestamps exact.
    list.push(`file '${files[k]}'`, `inpoint ${sec((a + 0.25) / fps)}`, `outpoint ${sec((b - 0.25) / fps)}`, `duration ${sec((b - a) / fps)}`)
  }
  const listFile = join(dir, `${plan.cut}-join.txt`)
  writeFileSync(listFile, list.join('\n') + '\n')
  // Game sound: the same cuts and crossfades, audio only.
  const parts = segs.map((_, k) => `[${k}:a]asetpts=PTS-STARTPTS[a${k}]`)
  let a = 'a0'
  for (let k = 1; k < segs.length; k++) {
    const n = ovIn(k)
    parts.push(n > 0 ? `[${a}][a${k}]acrossfade=d=${sec(n / fps)}:c1=tri:c2=tri[ja${k}]` : `[${a}][a${k}]concat=n=2:v=0:a=1[ja${k}]`)
    a = `ja${k}`
  }
  parts.push(`[${a}]atrim=duration=${sec(plan.duration)}[aout]`)
  const game = join(dir, `${plan.cut}-game.wav`)
  await ffmpeg([...files.flatMap(f => ['-vn', '-i', f]), '-filter_complex', parts.join(';'), '-map', '[aout]', ...AUDIO_OUT, game], { label: `join sound ${plan.cut}` })
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-i', game, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', ...AUDIO_OUT, ...BT709, file], { label: `join ${plan.cut}`, timeoutS: 7200 })
  const want = frames(plan.duration)
  const { stdout } = await execFileP(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file])
  if (+stdout.trim() !== want) throw new Error(`${plan.cut}: joined picture has ${stdout.trim()} frames, the plan has ${want}`)
  return file
}

export const segmentFile = (work, plan, k) => join(work, `${plan.cut}-seg-${String(k).padStart(3, '0')}.mov`)
