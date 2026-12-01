# SPDX-License-Identifier: AGPL-3.0-or-later
"""Compare our separation (scripts/stems/smoke.mjs --out DIR) with the demucs-onnx reference
implementation (PyPI `demucs-onnx`, its numpy/onnxruntime chunked overlap-add) on the same mix.

This checks the JS pre/post-processing (layout, chunking, cross-fades, scaling, stem order)
independently of how "realistic" the synthetic test audio is. The two implementations use
slightly different cross-fade windows and we normalise by the track's std (as demucs.separate
does), so they agree to tens of dB, not bit-exactly.

Usage: python3 scripts/stems/reference_check.py model.onnx DIR [min_sdr_db=20]
"""
import sys

import numpy as np
import onnxruntime as ort
import soundfile as sf
from demucs_onnx.inference import _chunked_separate_single

SOURCES = ("drums", "bass", "other", "vocals", "guitar", "piano")

model, d = sys.argv[1], sys.argv[2]
min_sdr = float(sys.argv[3]) if len(sys.argv) > 3 else 20.0

mix, sr = sf.read(f"{d}/mix.wav", dtype="float32", always_2d=True)
assert sr == 44100, sr
mix = np.ascontiguousarray(mix.T)
sess = ort.InferenceSession(model, providers=["CPUExecutionProvider"])
ref = _chunked_separate_single(sess, SOURCES, mix, progress=False)

mix_e = float(np.sum(mix.astype(np.float64) ** 2))
ok = True
for s in SOURCES:
    est, _ = sf.read(f"{d}/est-{s}.wav", dtype="float32", always_2d=True)
    est = est.T.astype(np.float64)
    r = ref[s].astype(np.float64)
    err = float(np.sum((r - est) ** 2))
    re = float(np.sum(r ** 2))
    sdr = 10 * np.log10(re / max(err, 1e-20))
    rel = 10 * np.log10(re / mix_e)
    # Stems far below the mix (< -30 dB) carry little signal: report, don't gate.
    gated = rel > -30
    flag = "" if (sdr >= min_sdr or not gated) else "  <-- FAIL"
    if gated and sdr < min_sdr:
        ok = False
    print(f"{s:7s} reference energy {rel:6.1f} dB re mix; ours vs reference: SDR {sdr:6.1f} dB{flag}")

print("REFERENCE CHECK PASSED" if ok else "REFERENCE CHECK FAILED")
sys.exit(0 if ok else 1)
