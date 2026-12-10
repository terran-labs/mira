"""Beat, downbeat, section and energy analysis of one music track, for the weekly edit.

    .venv/bin/python -I py/beats.py <track.wav> <analysis.json> [--tracker beat_this|librosa]

Beats and downbeats come from Beat This! (Foscarin, Schlueter, Widmer, ISMIR 2024) when it is
installed, else from librosa's beat tracker with a 4/4 downbeat phase picked by where the low end
and onsets land. Sections, the energy curve and the hits always come from librosa.

Output JSON (times in seconds):
  tracker, duration, bpm, beats[], downbeats[],
  energy[]      one value per beat in 0..1 (RMS over the beat, normalised to the track's 5th..95th percentile)
  sections[]    {start, end, energy} boundaries on downbeats, from agglomerative clustering
  hits[]        {t, score} downbeats ranked by how hard the music lands on them (onset x energy jump)
"""
import json
import sys

import numpy as np
import librosa


def beat_this(path):
    from beat_this.inference import File2Beats
    f2b = File2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    beats, downbeats = f2b(path)
    return np.asarray(beats, float), np.asarray(downbeats, float)


def librosa_beats(y, sr, onset_env, hop):
    _, frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=hop, units="frames")
    beats = librosa.frames_to_time(frames, sr=sr, hop_length=hop)
    # 4/4 phase: the beat position whose beats carry the most low-frequency energy and onset.
    low = librosa.feature.rms(y=librosa.effects.preemphasis(y, coef=-0.97), hop_length=hop)[0]
    strength = onset_env[np.minimum(frames, len(onset_env) - 1)] * low[np.minimum(frames, len(low) - 1)]
    phase = int(np.argmax([strength[p::4].mean() if len(strength[p::4]) else 0 for p in range(4)]))
    return beats, beats[phase::4]


def main():
    args = sys.argv[1:]
    path, out = args[0], args[1]
    tracker = args[args.index("--tracker") + 1] if "--tracker" in args else "beat_this"

    y, sr = librosa.load(path, sr=22050, mono=True)
    duration = len(y) / sr
    hop = 512
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)

    used = tracker
    if tracker == "beat_this":
        try:
            beats, downbeats = beat_this(path)
        except Exception as e:  # not installed, or no checkpoint offline
            print(f"beats.py: Beat This! unavailable ({type(e).__name__}: {e}); using librosa", file=sys.stderr)
            used = "librosa"
    if used == "librosa":
        beats, downbeats = librosa_beats(y, sr, onset_env, hop)

    if len(beats) < 8:
        raise SystemExit(f"beats.py: only {len(beats)} beats found in {path}; is it music?")
    ibi = np.diff(beats)
    bpm = float(60.0 / np.median(ibi))
    if len(downbeats) < 2:  # a track with no clear bar: assume 4/4 from the first beat
        downbeats = beats[::4]

    # Energy per beat.
    rms = librosa.feature.rms(y=y, hop_length=hop)[0]
    rms_t = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=hop)
    edges = np.append(beats, duration)
    per_beat = np.array([rms[(rms_t >= a) & (rms_t < b)].mean() if np.any((rms_t >= a) & (rms_t < b)) else 0.0
                         for a, b in zip(edges[:-1], edges[1:])])
    lo, hi = np.percentile(per_beat, 5), np.percentile(per_beat, 95)
    energy = np.clip((per_beat - lo) / max(hi - lo, 1e-9), 0, 1)

    # Sections: beat-synchronous chroma + MFCC, clustered into contiguous segments, snapped to downbeats.
    beat_frames = librosa.time_to_frames(beats, sr=sr, hop_length=hop)
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=hop)
    mfcc = librosa.feature.mfcc(y=y, sr=sr, hop_length=hop, n_mfcc=13)
    feats = np.vstack([librosa.util.normalize(librosa.util.sync(chroma, beat_frames), axis=1),
                       librosa.util.normalize(librosa.util.sync(mfcc, beat_frames), axis=1)])
    k = int(max(2, min(12, round(duration / 20))))
    bounds = librosa.segment.agglomerative(feats, k)
    bound_times = sorted(set([0.0] + [float(beats[min(b, len(beats) - 1)]) for b in bounds if b > 0]))
    snapped = sorted(set(float(downbeats[np.argmin(np.abs(downbeats - t))]) if t > 0 else 0.0 for t in bound_times))
    snapped.append(duration)
    sections = []
    for a, b in zip(snapped[:-1], snapped[1:]):
        if b - a < 1.0:
            continue
        m = (beats >= a) & (beats < b)
        sections.append({"start": round(a, 4), "end": round(b, 4), "energy": round(float(energy[m].mean()) if m.any() else 0.0, 4)})

    # Hits: downbeats where onset is strong and the following bar is louder than the previous one.
    hits = []
    bar = 4 * 60.0 / bpm
    for d in downbeats:
        # The first and last bar always "hit" (sound starting from silence, or the tail); skip them.
        if d < bar or d > duration - bar:
            continue
        i = librosa.time_to_frames(d, sr=sr, hop_length=hop)
        w = slice(max(0, i - 2), min(len(onset_env), i + 3))
        onset = float(onset_env[w].max()) if w.stop > w.start else 0.0
        before = rms[(rms_t >= d - bar) & (rms_t < d)]
        after = rms[(rms_t >= d) & (rms_t < d + bar)]
        if len(before) == 0 or len(after) == 0:
            continue
        jump = float(after.mean() / max(before.mean(), 1e-6))
        hits.append({"t": round(float(d), 4), "score": round(onset * max(jump, 0.5) * float(after.mean()), 6)})
    top = max((h["score"] for h in hits), default=1.0) or 1.0
    for h in hits:
        h["score"] = round(h["score"] / top, 4)
    hits.sort(key=lambda h: -h["score"])

    result = {
        "tracker": used,
        "duration": round(duration, 4),
        "bpm": round(bpm, 3),
        "beats": [round(float(b), 4) for b in beats],
        "downbeats": [round(float(b), 4) for b in downbeats],
        "energy": [round(float(e), 4) for e in energy],
        "sections": sections,
        "hits": hits,
    }
    with open(out, "w") as f:
        json.dump(result, f)
    print(f"beats.py: {used}, {bpm:.1f} BPM, {len(beats)} beats, {len(downbeats)} downbeats, {len(sections)} sections")


if __name__ == "__main__":
    main()
