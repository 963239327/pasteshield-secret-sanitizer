#!/usr/bin/env python3
"""Narration for the promo videos (#125, #176): spoken like a person, not read out by a machine. Everything runs locally.

  takes <out> <film> <engine> <n> [voice] [first]
                                  every voice in voices.json (or one) speaks the film's whole passage n times, so the melody
                                  runs on from one sentence to the next; first: the first take's number. Engines: moss and
                                  qwen design the voice from its description, clone speaks on in the voice of its picked
                                  take (<out>/takes/<short.take>.wav, kept on branch media-176 as voice/a-june.wav)
  score <out>                     Whisper checks the words; the movement of pitch and loudness is compared with real human
                                  narration in <out>/human/ (public-domain LibriVox recordings)
  cut <out> <take> <film dir>     cuts one take back into lines: <film dir>/voice.json for promo-video.mjs

The voices are designed from the descriptions in voices.json; no real person's voice is copied. All three models allow
publishing the audio (Apache-2.0): MOSS-VoiceGenerator, Qwen3-TTS VoiceDesign and Qwen3-TTS Base. A designed voice changes
with every text and seed, so a longer film in a picked voice has to clone the picked take.
A script cannot hear whether a voice sounds human: the numbers only drop flat takes, then the owner picks (D-030).

  ~/.cache/oog-wt/heavy.sh --exclusive ~/.cache/oog-tts/venv/bin/python scripts/promo/tts.py takes <out> short-9x16 moss 8
Without the Mac's lock: `pip install torch torchaudio qwen-tts==0.1.1 librosa joblib` on a free ARM runner (16 GB fit 8 takes).
"""
import glob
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

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.environ.get("TTS_MODELS", os.path.expanduser("~/.cache/oog-tts/models"))
DEV = "mps" if torch.backends.mps.is_available() else "cpu"
DTYPE = getattr(torch, os.environ.get("TTS_DTYPE", "bfloat16" if DEV == "mps" else "float32"))
SR = 48000
SEED = 17600
narration = json.load(open(os.path.join(HERE, "narration.json")))
voices = json.load(open(os.path.join(HERE, "voices.json")))


def say(text):
    for shown, spoken in narration.get("say", narration.get("voice", {}).get("say", {})).items():  # RedacStep keeps it under "voice"
        text = text.replace(shown, spoken)
    return text


def passage(cut):
    return say(" ".join(narration["cuts"][cut].values()))


def direction(who, engine, cut):
    """The person, then how they feel from part to part."""
    feel = list(narration["feel"][cut].values())
    return f"{voices[who][engine]} At first {feel[0]}; then {'; then '.join(feel[1:-1])}; at the end {feel[-1]}."


# ---------------------------------------------------------------- the engines

def qwen(jobs):
    from qwen_tts import Qwen3TTSModel
    model = Qwen3TTSModel.from_pretrained(os.path.join(MODELS, "Qwen3-TTS-12Hz-1.7B-VoiceDesign"), device_map=DEV,
                                          dtype=DTYPE, attn_implementation="sdpa")
    for how, text, seeds in jobs:
        torch.manual_seed(seeds[0])
        n = len(seeds)
        wavs, sr = model.generate_voice_design(text=[text] * n, language=["English"] * n, instruct=[how] * n,
                                               max_new_tokens=int(len(text) / 11 * 12.5 * 1.7))
        yield [np.asarray(w, dtype=np.float32) for w in wavs], sr


def reference(out, who):
    """The picked take and its words. Long silences are shortened first: a clone takes over the pauses too."""
    take = voices[who]["short"]["take"]
    raw, sr = sf.read(os.path.join(out, "takes", take + ".wav"), dtype="float32")
    return (tighten(level(librosa.resample(raw, orig_sr=sr, target_sr=SR)), [])[0], SR), passage(take.split(".")[0])


def base():
    from qwen_tts import Qwen3TTSModel
    return Qwen3TTSModel.from_pretrained(os.path.join(MODELS, "Qwen3-TTS-12Hz-1.7B-Base"), device_map=DEV, dtype=DTYPE, attn_implementation="sdpa")


def clone(jobs):
    """The picked take and its words are the prompt, and the model speaks on: same person, same liveliness."""
    model = base()
    for (audio, said), text, seeds in jobs:
        prompt = model.create_voice_clone_prompt(ref_audio=audio, ref_text=said)
        torch.manual_seed(seeds[0])
        n = len(seeds)
        wavs, sr = model.generate_voice_clone(text=[text] * n, language=["English"] * n, voice_clone_prompt=prompt,
                                              max_new_tokens=int(len(text) / 11 * 12.5 * 1.7))
        yield [np.asarray(w, dtype=np.float32) for w in wavs], sr


def moss(jobs):
    """MOSS-VoiceGenerator is written for transformers 5: the few names it misses in 4.57 are supplied here."""
    from transformers import AutoModel, configuration_utils, processing_utils
    from transformers.dynamic_module_utils import get_class_from_dynamic_module
    sys.modules.setdefault("transformers.initialization", torch.nn.init)
    for module, name, value in ((processing_utils, "MODALITY_TO_BASE_CLASS_MAPPING", {}), (configuration_utils, "PreTrainedConfig", configuration_utils.PretrainedConfig)):
        if not hasattr(module, name):
            setattr(module, name, value)

    def init(self, tokenizer=None, audio_tokenizer=None, **_):
        self.tokenizer, self.audio_tokenizer = tokenizer, audio_tokenizer
    processing_utils.ProcessorMixin.__init__ = init
    folder = os.path.join(MODELS, "MOSS-VoiceGenerator")
    processor = get_class_from_dynamic_module("processing_moss_tts.MossTTSDelayProcessor", folder).from_pretrained(
        folder, codec_path=os.path.join(MODELS, "MOSS-Audio-Tokenizer"), normalize_inputs=True)
    processor.audio_tokenizer.encoder = torch.nn.ModuleList()  # only decoding here: frees half of its memory
    processor.audio_tokenizer = processor.audio_tokenizer.to(DEV).eval()
    config = processor.model_config  # two defaults that 4.57 sets differently: its pad token, and output heads of its own
    config.pad_token_id, config.tie_word_embeddings = 151643, False
    model = AutoModel.from_pretrained(folder, config=config, trust_remote_code=True, dtype=DTYPE, attn_implementation="sdpa").to(DEV).eval()
    for how, text, seeds in jobs:
        torch.manual_seed(seeds[0])
        batch = processor([[processor.build_user_message(text=text, instruction=how)] for _ in seeds], mode="generation")
        with torch.no_grad():
            out = model.generate(input_ids=batch["input_ids"].to(DEV), attention_mask=batch["attention_mask"].to(DEV),
                                 max_new_tokens=int(len(text) / 11 * 12.5 * 1.7))
        yield [m.audio_codes_list[0].float().cpu().numpy() if m is not None and m.audio_codes_list else np.zeros(2400, np.float32)
               for m in processor.decode(out)], processor.model_config.sampling_rate


def make_takes(out, cut, engine, n, only=None, first=0):
    os.makedirs(os.path.join(out, "takes"), exist_ok=True)
    how = (lambda who: reference(out, who)) if engine == "clone" else (lambda who: direction(who, engine, cut))
    jobs = [(who, (how(who), passage(cut), [SEED + 100 * i + first + start + k for k in range(min(8, n - start))]))
            for i, who in enumerate(voices) if engine in (*voices[who], "clone") and only in (None, who) for start in range(0, n, 8)]
    t = time.time()
    for (who, (_, _, seeds)), (wavs, sr) in zip(jobs, {"qwen": qwen, "moss": moss, "clone": clone}[engine]([job for _, job in jobs])):
        for seed, wav in zip(seeds, wavs):
            sf.write(os.path.join(out, "takes", f"{cut}.{who}.{engine}.{seed}.wav"), wav, sr)
        print(f"{engine} {cut} {who}: {len(wavs)} takes, {sum(len(w) for w in wavs) / sr:.0f} s of speech, {time.time() - t:.0f} s so far", flush=True)


# ---------------------------------------------------------------- words and liveliness

def words(text):
    text = re.sub(r"paste[\s-]?shield", "pasteshield", text.lower().replace("’", "'"))
    text = re.sub(r"\bv\.? ?s\.? ?code\b", "vscode", re.sub(r"\.env\b", " dot env", text))
    text = re.sub(r"\bco[ -]pilot\b", "copilot", text)
    text = re.sub(r"(?<=\b[a-z])\.(?=[a-z]\b)", "", text)  # A.P.I.
    for heard, meant in (("git hub", "github"), ("chat gpt", "chatgpt"), ("open ai", "openai"), ("a p i", "api"), ("place holder(s?)", r"placeholder\1"), ("ok", "okay"), ("key's", "keys")):
        text = re.sub(rf"\b{heard}\b", meant, text)
    return re.findall(r"[a-z0-9']+", text.replace("-", " "))


def errors(a, b):
    d = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        p, d[0] = d[0], i
        for j in range(1, len(b) + 1):
            p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] != b[j - 1]))
    return d[len(b)]


def pieces(x16, longest=28):
    """Whisper reads 30 s at a time: longer audio is cut in the middle of a long pause."""
    at, rate = 0, 16000
    while len(x16) - at > longest * rate:
        power = librosa.feature.rms(y=x16[at + 12 * rate:at + longest * rate], frame_length=400, hop_length=160)[0]
        quiet = np.concatenate([[False], power < np.percentile(power, 95) * 0.02, [False]])
        edges = np.flatnonzero(np.diff(quiet.astype(int))).reshape(-1, 2)
        middle = int(np.mean(max(edges, key=lambda e: e[1] - e[0]))) if len(edges) else int(np.argmin(power))
        stop = at + 12 * rate + middle * 160
        yield at / rate, x16[at:stop]
        at = stop
    yield at / rate, x16[at:]


_asr = None


def hear(x16):
    parts = [(at, *hear_piece(x)) for at, x in pieces(x16)]
    return " ".join(text for _, text, _ in parts), [[w, a + at, b + at] for at, _, stamps in parts for w, a, b in stamps]


def hear_piece(x16):
    global _asr
    if _asr is None:
        from transformers import pipeline
        _asr = pipeline("automatic-speech-recognition", model=os.path.join(MODELS, "whisper-large-v3-turbo"),
                        dtype=torch.float16 if DEV == "mps" else torch.float32, device=DEV)
    r = _asr({"raw": x16, "sampling_rate": 16000}, return_timestamps="word", generate_kwargs={"language": "en", "task": "transcribe"})
    end = len(x16) / 16000
    return r["text"].strip(), [[c["text"].strip(), c["timestamp"][0], c["timestamp"][1] if c["timestamp"][1] is not None else end]
                               for c in r["chunks"] if c["timestamp"][0] is not None]


def movement(x16, stamps):
    """How much a voice moves, word by word: pitch in semitones, loudness in dB, and pace per syllable."""
    f0, voiced, _ = librosa.pyin(x16, fmin=65, fmax=520, sr=16000, frame_length=1024, hop_length=160, resolution=0.2)
    st = 12 * np.log2(f0 / np.nanmedian(f0[voiced]))
    voiced &= np.abs(st) <= 12  # beyond an octave it is creak or a tracking error, not melody
    rms = 20 * np.log10(librosa.feature.rms(y=x16, frame_length=400, hop_length=160)[0] + 1e-7)
    pitch, loud, pace = [], [], []
    for w, a, b in stamps:
        i, j = int(a * 100), max(int(a * 100) + 2, int(b * 100))
        p = st[i:j][voiced[i:j]]
        if len(p) >= 4:
            pitch.append(np.median(p))
        if len(rms[i:j]):
            loud.append(np.max(rms[i:j]))
        if 0.04 < b - a < 1.5:
            pace.append(np.log((b - a) / max(1, len(re.findall(r"[aeiouy]+", re.sub(r"e\b", "", w.lower()))))))
    return dict(spread=float(np.nanstd(st[voiced])), reach=float(np.nanpercentile(st[voiced], 95) - np.nanpercentile(st[voiced], 5)),
                jumps=float(np.mean(np.abs(np.diff(pitch)))), loud=float(np.std(loud)), pace=float(np.std(pace)), hz=float(np.nanmedian(f0[voiced])))


# What tells the narrator the owner refused (#176) from 48 clips of people: he sat in their lowest quarter on all four. Pace did
# not (he passed for lively), and UTMOS even preferred him to people (4.5 to 3.9), so it only filters out broken audio.
MEASURES = ("spread", "reach", "jumps", "loud")


def measure(clips):
    """clips: {name: 16 kHz audio} -> {name: words heard, movement and a naturalness score (UTMOS, 1 to 5)}."""
    from joblib import Parallel, delayed
    os.environ.setdefault("TORCH_HOME", os.path.join(os.path.dirname(MODELS), "torchhub"))
    mos = torch.hub.load("tarepan/SpeechMOS:v1.2.0", "utmos22_strong", trust_repo=True, skip_validation=True, progress=False)
    heard = {name: hear(x) for name, x in clips.items()}
    moved = Parallel(n_jobs=min(12, os.cpu_count()))(delayed(movement)(x, heard[name][1]) for name, x in clips.items())
    with torch.inference_mode():
        return {name: dict(heard=heard[name][0], stamps=heard[name][1], seconds=round(len(x) / 16000, 2), mos=float(mos(torch.from_numpy(x).unsqueeze(0), 16000)[0]), **m)
                for (name, x), m in zip(clips.items(), moved)}


def alike(out, names):
    """Whether a clone is still the person that was picked: cosine of the speaker embeddings (Qwen3-TTS Base's own encoder).
    Parts of June's take reach 0.994 or more with the whole take, other voices and people 0.94 to 0.98 (#176)."""
    model = base().model
    def voiceprint(x, sr):
        x = librosa.resample(x, orig_sr=sr, target_sr=model.speaker_encoder_sample_rate)
        e = model.extract_speaker_embedding(audio=x, sr=model.speaker_encoder_sample_rate).float().cpu().numpy().ravel()
        return e / np.linalg.norm(e)
    picked = {who: voiceprint(*reference(out, who)[0]) for who in {n.split(".")[1] for n in names}}
    return {n: float(voiceprint(*sf.read(os.path.join(out, "takes", n + ".wav"), dtype="float32")) @ picked[n.split(".")[1]]) for n in names}


def score(out):
    path = os.path.join(out, "scores.json")
    known = json.load(open(path)) if os.path.exists(path) else {"human": {}, "takes": {}}
    if not known["human"]:
        parts = {}
        for f in sorted(glob.glob(os.path.join(out, "human", "*.mp3"))):
            x, _ = librosa.load(f, sr=16000, mono=True, offset=45, duration=240)  # past the LibriVox announcement
            parts.update({f"{os.path.basename(f)}#{k}": x[k * 320000:(k + 1) * 320000] for k in range(len(x) // 320000)})
        known["human"] = measure(parts)
    clips = {}
    for f in sorted(glob.glob(os.path.join(out, "takes", "*.wav"))):
        name = os.path.basename(f)[:-4]
        if name not in known["takes"]:
            x, _ = librosa.load(f, sr=16000, mono=True)
            if len(x) > 48000:
                clips[name] = x
    for name, r in (measure(clips) if clips else {}).items():
        r["errors"] = errors(words(passage(name.split(".")[0])), words(r["heard"]))
        known["takes"][name] = r
    clones = [n for n, r in known["takes"].items() if n.split(".")[2] == "clone" and "alike" not in r]
    for name, a in (alike(out, clones) if clones else {}).items():
        known["takes"][name]["alike"] = a
    if known["human"]:  # where each take stands among the human clips, measure by measure
        human = {m: np.array([h[m] for h in known["human"].values()]) for m in MEASURES}
        for r in known["takes"].values():
            r["rank"] = {m: float(np.mean(human[m] <= r[m])) for m in MEASURES}
            r["lively"] = float(np.mean([min(v, 0.95) for v in r["rank"].values()]))
    json.dump(known, open(path, "w"), indent=1)
    show(known)


def show(known):
    if known["human"]:
        print("human median ", {m: round(float(np.median([h[m] for h in known["human"].values()])), 2) for m in MEASURES + ("mos",)})
    for name, r in sorted(known["takes"].items(), key=lambda kv: (kv[0].split(".")[:3], kv[1]["errors"], -kv[1].get("lively", 0))):
        print(f"{name:30} err {r['errors']} lively {r.get('lively', 0):.2f} mos {r['mos']:.2f} {r['seconds']:5.1f}s {r['hz']:4.0f}Hz " + (f"alike {r['alike']:.3f} " if "alike" in r else "") +
              " ".join(f"{m} {r[m]:.2f}" for m in MEASURES) + (f" | {r['heard']}" if r["errors"] else ""), flush=True)


# ---------------------------------------------------------------- one take, cut back into lines

def level(wav, target=-18.0):
    """Active-speech RMS of the whole passage to the target, peaks under -1.5 dBFS; levelling line by line would even out the feeling."""
    active = np.concatenate([wav[a:b] for a, b in librosa.effects.split(wav, top_db=35)] or [wav])
    gain = 10 ** (target / 20) / max(1e-6, float(np.sqrt(np.mean(active ** 2))))
    return wav * min(gain, 10 ** (-1.5 / 20) / max(1e-6, float(np.max(np.abs(wav)))))


def tighten(wav, stamps, longest=0.75):
    """Shortens silences to `longest` seconds, from their middle: the breath before the next word stays. A sigh is no silence."""
    power = 20 * np.log10(librosa.feature.rms(y=wav, frame_length=1920, hop_length=480)[0] + 1e-7)  # one value every 10 ms
    quiet = np.concatenate([[False], power < np.percentile(power, 95) - 42, [False]])
    edges = np.flatnonzero(np.diff(quiet.astype(int)))
    keep, stamps = [], [list(s) for s in stamps]
    at, moved = 0, 0.0
    for a, b in zip(edges[::2] / 100, edges[1::2] / 100):
        if a < 0.02 or b >= len(power) / 100 - 0.02 or b - a <= longest:
            continue
        drop = b - a - longest
        x, y = a + 0.3, a + 0.3 + drop
        keep.append(wav[at:int(x * SR)])
        at = int(y * SR)
        for s in stamps:  # times still count from the untouched start: move everything after this cut
            for k in (1, 2):
                if s[k] > x - moved:
                    s[k] = max(x - moved, s[k] - drop)
        moved += drop
    keep.append(wav[at:])
    fade = int(0.01 * SR)
    for p, q in zip(keep, keep[1:]):
        p[-fade:] *= np.linspace(1, 0, fade)
        q[:fade] *= np.linspace(0, 1, fade)
    return np.concatenate(keep), stamps


def cut_take(out, take, film):
    r = json.load(open(os.path.join(out, "scores.json")))["takes"][take]
    cut = take.split(".")[0]
    if r["errors"]:
        sys.exit(f"{take} has {r['errors']} wrong words")
    raw, sr = sf.read(os.path.join(out, "takes", take + ".wav"), dtype="float32")
    wav, stamps = tighten(level(librosa.resample(raw, orig_sr=sr, target_sr=SR)), r["stamps"])
    print(f"{take}: {len(raw) / sr:.1f} s, {len(wav) / SR:.1f} s with long silences shortened", flush=True)
    heard = [s for s in stamps if words(s[0])]
    os.makedirs(os.path.join(film, "voice", cut), exist_ok=True)
    power = librosa.feature.rms(y=wav, frame_length=960, hop_length=480)[0]  # one value every 10 ms
    begin, at, lines, result = max(0.0, int(np.argmax(power > 10 ** (-42 / 20))) / 100 - 0.06), 0, list(narration["cuts"][cut].items()), {}
    for i, (line, text) in enumerate(lines):
        want, start = words(say(text)), at
        while at < len(heard) and words(" ".join(s[0] for s in heard[start:at])) != want:
            at += 1
        mine = heard[start:at]
        if words(" ".join(s[0] for s in mine)) != want:
            sys.exit(f"{take}: cannot find the words of {line}")
        end = mine[-1][2]
        if i + 1 < len(lines):  # cut right after the last word: the pause and the breath stay in front of the next line
            a, b = int(max(begin, end - 0.35) * 100), int((heard[at][1] + 0.2) * 100)  # heard word times are off by up to 0.2 s
            quiet = np.concatenate([[False], power[a:b] < 10 ** (-38 / 20), [False]])
            edges = np.flatnonzero(np.diff(quiet.astype(int))).reshape(-1, 2)
            run = max(edges, key=lambda e: e[1] - e[0]) if len(edges) else None
            stop = (a + (min(run[0] + 6, run[1] - 1) if run is not None else int(np.argmin(power[a:b])))) / 100
            print(f"  after {line}: cut at {stop:.2f} s, {'%.2f s of silence there' % ((run[1] - run[0]) / 100) if run is not None else 'NO SILENCE THERE'}", flush=True)
        else:
            stop = min(len(wav) / SR, end + 0.45)
        part = wav[int(begin * SR):int(stop * SR)].copy()
        fade = np.linspace(0, 1, int(0.006 * SR))
        part[:len(fade)] *= fade
        part[-len(fade):] *= fade[::-1]
        path = os.path.join(film, "voice", cut, f"{line}.wav")
        sf.write(path, part, SR, subtype="PCM_16")
        result[line] = dict(text=text.replace("...", "…"), wav=path, seconds=round(len(part) / SR, 3), words=[[w, round(max(0, a - begin), 3), round(b - begin, 3)] for w, a, b in mine])
        print(f"{take} {line}: {len(part) / SR:.2f} s, first word at {result[line]['words'][0][1]:.2f} s", flush=True)
        begin = stop
    file = os.path.join(film, "voice.json")
    json.dump({**(json.load(open(file)) if os.path.exists(file) else {}), cut: result}, open(file, "w"), indent=1)


if __name__ == "__main__":
    task, out = (sys.argv[1], os.path.abspath(sys.argv[2])) if len(sys.argv) > 2 else (None, None)
    if task == "takes":
        make_takes(out, sys.argv[3], sys.argv[4], int(sys.argv[5]), *sys.argv[6:7], *map(int, sys.argv[7:8]))
    elif task == "score":
        score(out)
    elif task == "show":
        show(json.load(open(os.path.join(out, "scores.json"))))
    elif task == "cut":
        cut_take(out, sys.argv[3], os.path.abspath(sys.argv[4]))
    else:
        sys.exit(__doc__)
