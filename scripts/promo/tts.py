#!/usr/bin/env python3
"""Narration for the #125 promo videos, spoken by a voice designed with Qwen3-TTS (Apache-2.0, run locally).

VoiceDesign makes reference clips from narration.json's description (no real person's voice), Base speaks every line in
the picked one, and Whisper transcribes each take: nothing is played aloud, so a take counts only when every word is
right (the same script, description and seeds as RedacStep's videos, so both tools share one narrator).
Writes <out>/voice/<cut>/<line>.wav (48 kHz mono) and voice.json (text, seconds, word times for the captions).
A second run keeps the narrator and every line whose text is unchanged: delete a line from voice.json to speak it again.

  ~/.cache/oog-wt/heavy.sh --exclusive <venv with qwen-tts, transformers, librosa>/bin/python scripts/promo/tts.py <out> <models dir>
"""
import json
import os
import re
import sys
import time

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import librosa
import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel
from transformers import pipeline

HERE = os.path.dirname(os.path.abspath(__file__))
OUT, MODELS = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
SR = 48000
TAKES = 6
DEV = "mps" if torch.backends.mps.is_available() else "cpu"
NUMBERS = {"1": "one", "2": "two", "3": "three", "15": "fifteen"}
data = json.load(open(os.path.join(HERE, "narration.json")))
voice = data["voice"]
os.makedirs(os.path.join(OUT, "voice", "takes"), exist_ok=True)


def say(text):
    for shown, spoken in voice["say"].items():
        text = text.replace(shown, spoken)
    return text


def words(text):
    text = re.sub(r"paste[\s-]?shield", "pasteshield", text.lower().replace("’", "'"))
    text = re.sub(r"\bv\.? ?s\.? ?code\b", "vscode", re.sub(r"\.env\b", " dot env", text))
    text = re.sub(r"\be-mail", "email", text)
    text = re.sub(r"(?<=\b[a-z])\.(?=[a-z]\b)", "", text)  # S.O.P.
    for heard, meant in (("git hub", "github"), ("chat gpt", "chatgpt"), ("open ai", "openai"), ("co[ -]pilot", "copilot"), ("place holder(s?)", r"placeholder\1")):
        text = re.sub(rf"\b{heard}\b", meant, text)
    return [NUMBERS.get(w, w) for w in re.findall(r"[a-z0-9']+", text.replace("-", " "))]


def errors(a, b):
    d = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        p, d[0] = d[0], i
        for j in range(1, len(b) + 1):
            p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] != b[j - 1]))
    return d[len(b)]


def load(name):
    t = time.time()
    m = Qwen3TTSModel.from_pretrained(os.path.join(MODELS, name), device_map=DEV, dtype=torch.bfloat16, attn_implementation="sdpa")
    print(f"loaded {name} on {DEV} in {time.time() - t:.0f}s", flush=True)
    return m


asr = pipeline("automatic-speech-recognition", model=os.path.join(MODELS, "whisper-large-v3-turbo"),
               torch_dtype=torch.float16 if DEV == "mps" else torch.float32, device=DEV)


def hear(wav, sr):
    x = librosa.resample(wav, orig_sr=sr, target_sr=16000)
    r = asr({"raw": x, "sampling_rate": 16000}, return_timestamps="word", generate_kwargs={"language": "en", "task": "transcribe"})
    end = len(x) / 16000
    return r["text"], [(c["text"], c["timestamp"][0], c["timestamp"][1] if c["timestamp"][1] is not None else end) for c in r["chunks"]]


def trim(wav, sr):
    _, (a, b) = librosa.effects.trim(wav, top_db=42, frame_length=1024, hop_length=256)
    pad = int(0.04 * sr)
    return wav[max(0, a - pad):min(len(wav), b + pad)], max(0, a - pad) / sr


def longest_pause(wav, sr):
    parts = librosa.effects.split(wav, top_db=38, frame_length=1024, hop_length=256)
    return max([(b[0] - a[1]) / sr for a, b in zip(parts, parts[1:])] or [0])


def level(wav, target=-18.0):
    """Active-speech RMS to the target, peaks kept under -1.5 dBFS."""
    active = np.concatenate([wav[a:b] for a, b in librosa.effects.split(wav, top_db=35)] or [wav])
    gain = 10 ** (target / 20) / max(1e-6, float(np.sqrt(np.mean(active ** 2))))
    return wav * min(gain, 10 ** (-1.5 / 20) / max(1e-6, float(np.max(np.abs(wav)))))


PICKED = os.path.join(OUT, "voice", "narrator.json")
if os.path.exists(PICKED):
    ref = json.load(open(PICKED))
    ref["wav"], ref["sr"] = sf.read(ref["file"], dtype="float32")
else:
    design = load("Qwen3-TTS-12Hz-1.7B-VoiceDesign")
    refs = []
    for k in range(8):
        torch.manual_seed(700 + k)
        wavs, sr = design.generate_voice_design(text=voice["reference"], language="English", instruct=voice["instruct"])
        wav = trim(np.asarray(wavs[0], dtype=np.float32), sr)[0]
        heard, _ = hear(wav, sr)
        f0, voiced, _ = librosa.pyin(wav, fmin=60, fmax=350, sr=sr, frame_length=2048)
        f0 = f0[voiced & ~np.isnan(f0)]
        quiet = np.percentile(librosa.feature.rms(y=wav, frame_length=1024, hop_length=256)[0], 5)
        r = dict(k=k, errors=errors(words(voice["reference"]), words(heard)), rate=len(words(voice["reference"])) / (len(wav) / sr),
                 pitch=float(np.median(f0)), spread=float(np.std(12 * np.log2(f0 / np.median(f0)))), floor=float(20 * np.log10(quiet + 1e-9)),
                 pause=float(longest_pause(wav, sr)), wav=wav, sr=sr)
        # a calm tutorial: about 2.6 words a second, a low male pitch, lively but not theatrical, a quiet room
        r["score"] = abs(r["rate"] - 2.6) * 2 + abs(r["pitch"] - 115) / 20 + abs(r["spread"] - 3.2) * 0.4 + max(0, r["floor"] + 58) * 0.1 + max(0, r["pause"] - 0.8) * 2
        sf.write(os.path.join(OUT, "voice", "takes", f"ref-{k}.wav"), wav, sr)
        refs.append(r)
        print("ref", {a: (round(b, 2) if isinstance(b, float) else b) for a, b in r.items() if a != "wav"}, flush=True)
    del design
    good = [r for r in refs if r["errors"] == 0]
    if not good:
        sys.exit("no reference clip has every word right")
    ref = min(good, key=lambda r: r["score"])
    ref["file"] = os.path.join(OUT, "voice", "takes", f"ref-{ref['k']}.wav")
    json.dump({key: ref[key] for key in ("k", "rate", "file")}, open(PICKED, "w"))
print("narrator: ref", ref["k"], flush=True)

base = load("Qwen3-TTS-12Hz-1.7B-Base")
prompt = base.create_voice_clone_prompt(ref_audio=(ref["wav"], ref["sr"]), ref_text=voice["reference"], x_vector_only_mode=False)
SPOKEN = os.path.join(OUT, "voice.json")
result, failed = (json.load(open(SPOKEN)) if os.path.exists(SPOKEN) else {}), []
for c, (cut, every) in enumerate(data["cuts"].items()):
    result[cut] = {line: old for line, old in result.get(cut, {}).items() if every.get(line) == old["text"]}
    lines = {line: text for line, text in every.items() if line not in result[cut]}
    os.makedirs(os.path.join(OUT, "voice", cut), exist_ok=True)
    takes = {line: [] for line in lines}
    good = {}
    for k in range(TAKES):
        open_lines = [line for line in lines if line not in good]
        if not open_lines:
            break
        torch.manual_seed(1000 * (c + 1) + k)
        t = time.time()
        wavs, sr = base.generate_voice_clone(text=[say(lines[line]) for line in open_lines], language=["English"] * len(open_lines), voice_clone_prompt=prompt)
        print(f"{cut}: take {k} of {len(open_lines)} lines in {time.time() - t:.0f}s", flush=True)
        for line, raw in zip(open_lines, wavs):
            wav, _ = trim(np.asarray(raw, dtype=np.float32), sr)
            heard, stamps = hear(wav, sr)
            want = words(say(lines[line]))
            take = dict(k=k, errors=errors(want, words(heard)), rate=len(want) / (len(wav) / sr), pause=longest_pause(wav, sr), heard=heard, stamps=stamps, wav=wav, sr=sr)
            takes[line].append(take)
            if take["errors"] == 0 and take["pause"] < 0.95 and abs(take["rate"] - ref["rate"]) < 0.5:
                good[line] = take
    for line, text in lines.items():
        best = good.get(line) or min(takes[line], key=lambda t: (t["errors"], abs(t["rate"] - ref["rate"]) + max(0, t["pause"] - 0.6)))
        if line not in good:
            failed.append(f"{cut}/{line}: {best['errors']} word errors, pause {best['pause']:.2f}s, {best['rate']:.2f} w/s: {best['heard']}")
        out = level(librosa.resample(best["wav"], orig_sr=best["sr"], target_sr=SR))
        path = os.path.join(OUT, "voice", cut, f"{line}.wav")
        sf.write(path, out, SR, subtype="PCM_16")
        result[cut][line] = dict(text=text, wav=path, seconds=round(len(out) / SR, 3), words=[[w.strip(), a, b] for w, a, b in best["stamps"]])
        print(f"{cut}/{line}: take {best['k']}, {best['errors']} errors, {len(out) / SR:.1f}s, {best['rate']:.2f} w/s, pause {best['pause']:.2f}s", flush=True)
json.dump(result, open(SPOKEN, "w"), indent=1)
for cut, lines in result.items():
    print(cut, f"{sum(v['seconds'] for v in lines.values()):.1f}s of speech", flush=True)
if failed:
    print("NOT CLEAN IN ANY TAKE:\n" + "\n".join(failed), flush=True)
    sys.exit(3)
