"""Separate a song into vocal and accompaniment with Demucs (htdemucs), writing WAVs with soundfile.
    .venv/bin/python -I sep.py <in.wav> <out_dir>"""
import sys, os
import numpy as np, soundfile as sf, torch
from demucs.pretrained import get_model
from demucs.apply import apply_model
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
x, sr = sf.read(src, always_2d=True, dtype='float32')
m = get_model('htdemucs'); m.eval()
if sr != m.samplerate:
    import librosa
    x = librosa.resample(x.T, orig_sr=sr, target_sr=m.samplerate).T; sr = m.samplerate
wav = torch.tensor(x.T)
ref = wav.mean(0); wav_n = (wav - ref.mean()) / ref.std()
with torch.no_grad():
    s = apply_model(m, wav_n[None], device='cpu', shifts=1, split=True, overlap=0.25, progress=False)[0]
s = s * ref.std() + ref.mean()
v = s[m.sources.index('vocals')].numpy().T
acc = (s.sum(0) - s[m.sources.index('vocals')]).numpy().T
sf.write(f'{out}/vocals.wav', v, sr, subtype='PCM_24'); sf.write(f'{out}/accompaniment.wav', acc, sr, subtype='PCM_24')
print('wrote', out, sr, v.shape)
