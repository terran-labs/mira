"""Pitch contour of sung words, from a separated vocal stem.

    .venv/bin/python -I pitch.py <vocal.wav> <response.json> <word index or text>...

For each named word (the text of a returned word, matched in order after the previous one, or
start-end seconds as "a-b"), tracks the fundamental with pYIN (librosa) over the word's span and
reports: voiced share, median pitch (note name), pitch at the start and end of the word's voiced part,
and the change across the word in semitones (negative = falling). Also reports the change from the
previous word's median to this word's median, which is what "ends on a down note" means in practice.
A mix gives unreliable pitch; use a vocal stem.
"""
import json
import re
import sys

import librosa
import numpy as np

wav, resp = sys.argv[1], sys.argv[2]
targets = sys.argv[3:]
y, sr = librosa.load(wav, sr=22050, mono=True)
words = [w for w in json.load(open(resp))["metadata"]["words_timestamps"] if w["end_ms"] - w["start_ms"] >= 20]
norm = lambda s: re.sub(r"[^a-z]", "", s.lower())


def track(a, b):
    seg = y[int(a * sr):int(b * sr)]
    if len(seg) < 2048:
        return None
    f0, voiced, _ = librosa.pyin(seg, fmin=80, fmax=1000, sr=sr, frame_length=2048, hop_length=256)
    midi = librosa.hz_to_midi(f0[voiced & ~np.isnan(f0)])
    return midi if len(midi) else np.array([])


def describe(label, a, b, prev):
    m = track(a, b)
    if m is None or len(m) < 4:
        print(f"{label} {a:.2f}-{b:.2f} s: too little voiced sound to track")
        return None
    k = max(2, len(m) // 4)
    head, tail = float(np.median(m[:k])), float(np.median(m[-k:]))
    med = float(np.median(m))
    pm = None if prev is None else med - prev
    print(f"{label} {a:.2f}-{b:.2f} s: voiced {len(m)} frames, median {librosa.midi_to_note(med)}, "
          f"start {librosa.midi_to_note(head)} end {librosa.midi_to_note(tail)}, across the word {tail - head:+.1f} st"
          + ("" if pm is None else f", from the previous word {pm:+.1f} st"))
    return med


cursor = 0
for t in targets:
    if re.fullmatch(r"[\d.]+-[\d.]+", t):
        a, b = map(float, t.split("-"))
        describe(t, a, b, None)
        continue
    i = next((k for k in range(cursor, len(words)) if norm(words[k]["word"]) == norm(t)), None)
    if i is None:
        print(f"{t}: not found after word {cursor}")
        continue
    cursor = i + 1
    p = words[i - 1] if i > 0 else None
    prev = describe(f"  (before) {p['word']}", p["start_ms"] / 1000, p["end_ms"] / 1000, None) if p else None
    describe(f"{words[i]['word']}", words[i]["start_ms"] / 1000, words[i]["end_ms"] / 1000 + 0.15, prev)
