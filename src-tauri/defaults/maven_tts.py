# MAVEN natural voice: Kokoro-82M running locally (no network, no cost).
# On a Mac it uses Apple's MLX on the GPU (about 5x faster than real time on an
# M4). Everywhere else (Windows, Linux), or if MLX isn't installed, it runs the
# ONNX model on the CPU (about 0.9 GB of memory). MAVEN_TTS_ENGINE=onnx forces
# the CPU path on a Mac too, to test what Windows users hear.
#
# Voxi (an Apache-2.0 Kokoro fine-tune, IOTEverythin/voxi-tts) adds one British
# voice with eight emotion packs. With the voice "voxi", each line is spoken in
# the mood the lesson asks for ("tone"): curious lines sound surprised, exciting
# ones excited, calm ones calm, with a beat of silence that fits the mood.
#
# MAVEN starts this once and keeps it warm. One JSON request per line on stdin:
#   {"id": 1, "text": "...", "voice": "af_heart", "speed": 1.0, "tone": "curious", "first": true, "end": true, "out": "/path.wav"}
# ("first": the line starts here; "end": this piece ends a sentence, so its beat of silence follows)
# and one JSON reply per line on stdout: {"id": 1, "ok": true, "dur": 2.4}
# Install Voxi once with:  python maven_tts.py --install-voxi
# (MLX on a Mac; elsewhere it is exported to ONNX for the CPU: --install-voxi-onnx)
# Written by MAVEN into ~/Maven/voice/ (rewritten when MAVEN updates).

import json
import os
import platform
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MLX_REPO = "mlx-community/Kokoro-82M-bf16"
HF_CACHE = os.path.expanduser("~/.cache/huggingface/hub/models--" + MLX_REPO.replace("/", "--"))
VOXI_REPO = "IOTEverythin/voxi-tts"
VOXI_DIR = os.path.join(HERE, "voxi")
VOXI_ONNX = os.path.join(VOXI_DIR, "voxi.onnx")
VOXI_ONNX_VOICES = os.path.join(VOXI_DIR, "voices.npz")
DEFAULT = "af_heart"
SR = 24000

# Once the model is downloaded, never touch the network at startup.
if os.path.isdir(HF_CACHE):
    os.environ["HF_HUB_OFFLINE"] = "1"
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------- delivery
# How each lesson tone is spoken with Voxi: a mix of its emotion packs, then
# silence before the line (a beat before a reveal) and after each sentence.
# Pace per tone is set by MAVEN itself (board/player.ts toneRate), for every voice.
TONES = {
    #            packs                                            before  after (s)
    "excited":   ({"excited": 0.75, "happy": 0.25},                 0.0,   0.0),
    "energetic": ({"excited": 0.75, "happy": 0.25},                 0.0,   0.0),
    "playful":   ({"happy": 0.6, "excited": 0.2, "neutral": 0.2},   0.0,   0.05),
    "quick":     ({"neutral": 0.7, "happy": 0.3},                   0.0,   0.0),
    "curious":   ({"surprised": 0.6, "neutral": 0.4},               0.0,   0.2),
    "friendly":  ({"neutral": 0.6, "happy": 0.4},                   0.0,   0.1),
    "reveal":    ({"neutral": 0.4, "happy": 0.3, "surprised": 0.3}, 0.2,   0.2),
    "calm":      ({"neutral": 0.85, "sad": 0.15},                   0.0,   0.2),
    "gentle":    ({"neutral": 0.85, "sad": 0.15},                   0.0,   0.2),
    "serious":   ({"neutral": 0.85, "angry": 0.15},                 0.1,   0.2),
    "emphatic":  ({"neutral": 0.75, "angry": 0.25},                 0.1,   0.2),
    "warning":   ({"neutral": 0.65, "surprised": 0.15, "angry": 0.2}, 0.1, 0.25),
    "recap":     ({"neutral": 0.7, "happy": 0.3},                   0.1,   0.25),
}
# Voxi's speaker talks about 30% slower than Heart: at speed 1 both keep the same pace.
VOXI_PACE = 1.3
PACKS = ["neutral", "happy", "sad", "angry", "excited", "disgust", "sarcastic", "surprised"]


def tone_of(tone):
    t = (tone or "").lower()
    return next((v for k, v in TONES.items() if k in t), TONES["friendly"])


# ---------------------------------------------------------------- speakable text
# Kokoro reads "m/s²" as "em es two" and "10^8" as "ten eight": spell numbers,
# units and symbols out the way a teacher says them.
UNITS = [  # (symbol, singular, plural); longest first
    ("m/s²", "metre per second squared", "metres per second squared"),
    ("m/s^2", "metre per second squared", "metres per second squared"),
    ("km/h", "kilometre per hour", "kilometres per hour"),
    ("m/s", "metre per second", "metres per second"),
    ("mph", "mile per hour", "miles per hour"),
    ("kHz", "kilohertz", "kilohertz"), ("MHz", "megahertz", "megahertz"), ("GHz", "gigahertz", "gigahertz"), ("Hz", "hertz", "hertz"),
    ("°C", "degree Celsius", "degrees Celsius"), ("°F", "degree Fahrenheit", "degrees Fahrenheit"), ("°", "degree", "degrees"),
    ("km", "kilometre", "kilometres"), ("cm", "centimetre", "centimetres"), ("mm", "millimetre", "millimetres"), ("nm", "nanometre", "nanometres"),
    ("m²", "square metre", "square metres"), ("m³", "cubic metre", "cubic metres"),
    ("kg", "kilogram", "kilograms"), ("mg", "milligram", "milligrams"), ("g", "gram", "grams"),
    ("ms", "millisecond", "milliseconds"), ("µs", "microsecond", "microseconds"), ("ns", "nanosecond", "nanoseconds"),
    ("kN", "kilonewton", "kilonewtons"), ("N", "newton", "newtons"), ("kJ", "kilojoule", "kilojoules"), ("J", "joule", "joules"),
    ("kW", "kilowatt", "kilowatts"), ("W", "watt", "watts"), ("kV", "kilovolt", "kilovolts"), ("V", "volt", "volts"),
    ("mA", "milliamp", "milliamps"), ("Ω", "ohm", "ohms"), ("kWh", "kilowatt hour", "kilowatt hours"),
    ("m", "metre", "metres"), ("s", "second", "seconds"), ("t", "tonne", "tonnes"), ("L", "litre", "litres"), ("ml", "millilitre", "millilitres"),
]
UNITS.sort(key=lambda u: -len(u[0]))
NUM = r"(?<![\w.])(-?\d[\d,]*(?:\.\d+)?)"
UNIT_RE = re.compile(NUM + r"\s?(" + "|".join(re.escape(u[0]) for u in UNITS) + r")(?![\w²³])")
UNIT_NAMES = {u[0]: u[1:] for u in UNITS}
FRACTIONS = {"1/2": "one half", "1/3": "one third", "2/3": "two thirds", "1/4": "one quarter", "3/4": "three quarters", "1/8": "one eighth"}
SYMBOLS = [
    ("≈", " about "), ("≠", " is not equal to "), ("≤", " is at most "), ("≥", " is at least "), ("±", " plus or minus "),
    ("×", " times "), ("÷", " divided by "), ("→", " to "), ("⇒", ", so "), ("←", " from "), ("↔", " both ways "),
    ("∞", " infinity "), ("√", " the square root of "), ("∑", " the sum of "), ("Σ", " the sum of "), ("∫", " the integral of "),
    ("π", " pi "), ("Δ", " delta "), ("θ", " theta "), ("λ", " lambda "), ("μ", " mu "), ("σ", " sigma "), ("ω", " omega "),
    ("α", " alpha "), ("β", " beta "), ("γ", " gamma "), ("ρ", " rho "), ("φ", " phi "), ("ε", " epsilon "),
    ("²", " squared "), ("³", " cubed "), ("&", " and "), ("−", "-"), ("–", "-"),
]
ABBREV = [
    (r"\be\.g\.", "for example"), (r"\bi\.e\.", "that is"), (r"\betc\.", "et cetera"), (r"\bvs\.?(?=\s)", "versus"),
    (r"\bapprox\.", "approximately"), (r"\bcf\.", "compare"),
]


def _unit(m):
    n, u = m.group(1), m.group(2)
    one, many = UNIT_NAMES[u]
    return f"{n} {one if n in ('1', '-1') else many}"


def speakable(text):
    s = re.sub(r"[*_`#]+", "", text)  # stray markdown
    for pat, rep in ABBREV:
        s = re.sub(pat, rep, s, flags=re.I)
    # 3×10^8, 1e9, 10^-3, x^2
    s = re.sub(r"(\d(?:\.\d+)?)\s?[×x*]\s?10\^\(?(-?\d+)\)?", r"\1 times ten to the power of \2", s)
    s = re.sub(r"(?<![\w.])(\d(?:\.\d+)?)e(-?\d+)\b", r"\1 times ten to the power of \2", s)
    s = re.sub(r"\^\(?2\)?(?!\d)", " squared", s)
    s = re.sub(r"\^\(?3\)?(?!\d)", " cubed", s)
    s = re.sub(r"\^\(?(-?[\w.]+)\)?", r" to the power of \1", s)
    s = UNIT_RE.sub(_unit, s)
    for k, v in FRACTIONS.items():
        s = re.sub(r"(?<![\d/])" + re.escape(k) + r"(?![\d/])", v, s)
    s = re.sub(r"(?<![\w/])(\d+)/(\d+)(?![\w/])", r"\1 over \2", s)
    s = re.sub(r"(?<![\w/])(?![A-Z]/[A-Z])([A-Za-z])/([A-Za-z])(?![\w/])", r"\1 over \2", s)  # L/g, not I/O
    for k, v in SYMBOLS:
        s = s.replace(k, v)
    s = re.sub(r"(\d)\s?-\s?(\d)", r"\1 to \2", s)           # 5-10 → 5 to 10
    s = re.sub(r"(^|[\s(=])-(\d)", r"\1minus \2", s)        # -5 → minus 5
    s = re.sub(r"(?<=[\w)])\s*\*\s*(?=[\w(])", " times ", s)
    s = re.sub(r"(?<=\w)\s*\+\s*(?=\w)", " plus ", s)
    s = re.sub(r"\s=\s|(?<=\w)=(?=\w)", " equals ", s)
    s = re.sub(r"\s<\s", " is less than ", s)
    s = re.sub(r"\s>\s", " is greater than ", s)
    s = re.sub(r"~\s?(\d)", r"about \1", s)
    return re.sub(r"\s{2,}", " ", s).strip()


# ---------------------------------------------------------------- engines
def load_mlx():
    import numpy as np
    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    model = load_model(MLX_REPO)
    voxi = {"model": None, "packs": {}}
    if voxi_installed():
        try:
            voxi["model"] = load_model(VOXI_DIR)
        except Exception as e:
            sys.stderr.write(f"Voxi unavailable ({e}); using {DEFAULT}\n")

    def pack(tone):
        """Path of the mixed emotion pack for a tone (made once, kept on disk)."""
        mix, _, _ = tone_of(tone)
        name = "mix_" + "_".join(f"{k}{round(w * 100)}" for k, w in sorted(mix.items()))
        path = os.path.join(VOXI_DIR, "voices", name + ".safetensors")
        if not os.path.exists(path):
            v = sum(mx.load(os.path.join(VOXI_DIR, "voices", f"bf_{k}.safetensors"))["voice"] * w for k, w in mix.items())
            mx.save_safetensors(path, {"voice": v / sum(mix.values())})
        return path

    def synth(text, voice, speed, tone=None, first=True, end=True):
        if voice == "voxi":
            if voxi["model"] is None:
                raise RuntimeError("Voxi is not installed")
            _, before, after = tone_of(tone)
            parts = [np.array(r.audio).reshape(-1) for r in voxi["model"].generate(text=text, voice=pack(tone), speed=min(2.0, speed * VOXI_PACE), lang_code="b")]
            gap = lambda s: np.zeros(int(SR * s), dtype=np.float32)
            return np.concatenate([gap(before if first else 0)] + parts + [gap(after if end else 0)]), SR
        lang = "b" if voice.startswith("b") else "a"
        parts = [np.array(r.audio).reshape(-1) for r in model.generate(text=text, voice=voice, speed=speed, lang_code=lang)]
        return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), SR

    def warm():
        synth("Ready.", DEFAULT, 1.0)
        if voxi["model"] is not None:
            synth("Ready.", "voxi", 1.0, "friendly")

    return "mlx", synth, warm


def load_onnx():
    import numpy as np
    from kokoro_onnx import Kokoro

    # Each model is about 0.3 GB on disk and more in memory: with Voxi installed
    # the stock one only loads if a stock voice is actually asked for.
    stock = {}

    def kokoro():
        if "m" not in stock:
            stock["m"] = Kokoro(os.path.join(HERE, "kokoro-v1.0.onnx"), os.path.join(HERE, "voices-v1.0.bin"))
        return stock["m"]

    voxi = {"model": None, "packs": {}}
    if voxi_onnx_installed():
        try:
            voxi["model"] = Kokoro(VOXI_ONNX, VOXI_ONNX_VOICES)
        except Exception as e:
            sys.stderr.write(f"Voxi unavailable ({e}); using {DEFAULT}\n")

    def pack(tone):
        """The tone's mix of emotion packs (made once per tone, kept in memory)."""
        mix, _, _ = tone_of(tone)
        key = tuple(sorted(mix.items()))
        if key not in voxi["packs"]:
            v = sum(voxi["model"].voices[f"bf_{k}"] * w for k, w in mix.items())
            voxi["packs"][key] = (v / sum(mix.values())).astype(np.float32)
        return voxi["packs"][key]

    def synth(text, voice, speed, tone=None, first=True, end=True):
        if voice == "voxi":
            if voxi["model"] is None:
                raise RuntimeError("Voxi is not installed")
            _, before, after = tone_of(tone)
            samples, sr = voxi["model"].create(text, voice=pack(tone), speed=min(2.0, speed * VOXI_PACE), lang="en-gb")
            gap = lambda s: np.zeros(int(sr * s), dtype=np.float32)
            return np.concatenate([gap(before if first else 0), samples, gap(after if end else 0)]), sr
        lang = "en-gb" if voice.startswith("b") else "en-us"
        return kokoro().create(text, voice=voice, speed=speed, lang=lang)

    def warm():
        if voxi["model"] is not None:
            synth("Ready.", "voxi", 1.0, "friendly")
        else:
            synth("Ready.", DEFAULT, 1.0)

    return "onnx", synth, warm


def voxi_installed():
    return os.path.exists(os.path.join(VOXI_DIR, "kokoro-v1_0.safetensors")) and all(
        os.path.exists(os.path.join(VOXI_DIR, "voices", f"bf_{p}.safetensors")) for p in PACKS
    )


def voxi_onnx_installed():
    return os.path.exists(VOXI_ONNX) and os.path.exists(VOXI_ONNX_VOICES)


def download_voxi():
    from huggingface_hub import snapshot_download

    os.environ.pop("HF_HUB_OFFLINE", None)
    return snapshot_download(VOXI_REPO, allow_patterns=["kokoro_voxi_v1.pth", "config.json", "voices/*.pt"])


def install_voxi():
    """Download Voxi (about 330 MB) and convert it to MLX next to this script."""
    import mlx.core as mx
    import torch

    src = download_voxi()
    os.makedirs(os.path.join(VOXI_DIR, "voices"), exist_ok=True)
    weights = {}
    for group, state in torch.load(os.path.join(src, "kokoro_voxi_v1.pth"), map_location="cpu", weights_only=True).items():
        for k, v in state.items():
            k = k.removeprefix("module.").replace("parametrizations.weight.original0", "weight_g").replace("parametrizations.weight.original1", "weight_v")
            weights[f"{group}.{k}"] = mx.array(v.float().numpy()).astype(mx.bfloat16)
    mx.save_safetensors(os.path.join(VOXI_DIR, "kokoro-v1_0.safetensors"), weights)
    with open(os.path.join(src, "config.json")) as f:
        config = json.load(f)
    config["model_type"] = "kokoro"
    with open(os.path.join(VOXI_DIR, "config.json"), "w") as f:
        json.dump(config, f)
    for p in PACKS:
        v = torch.load(os.path.join(src, "voices", f"bf_{p}.pt"), map_location="cpu", weights_only=True)
        mx.save_safetensors(os.path.join(VOXI_DIR, "voices", f"bf_{p}.safetensors"), {"voice": mx.array(v.float().numpy())})
    print("Voxi installed")


def export_onnx(config_path, weights_path, out_path, check=True):
    """Export a Kokoro checkpoint to ONNX with the inputs kokoro-onnx expects
    (tokens, style, speed -> audio), the same layout as kokoro-v1.0.onnx."""
    import numpy as np
    import torch
    import tempfile
    from kokoro.model import KModel

    # Fine-tunes like Voxi are saved from a training wrapper ("module.") with
    # PyTorch's newer weight-norm names; Kokoro's modules use the older ones.
    ckpt = {}
    for group, state in torch.load(weights_path, map_location="cpu", weights_only=True).items():
        ckpt[group] = {
            k.removeprefix("module.").replace("parametrizations.weight.original0", "weight_g").replace("parametrizations.weight.original1", "weight_v"): v.float()
            for k, v in state.items()
        }
    with tempfile.TemporaryDirectory() as td:
        clean = os.path.join(td, "model.pth")
        torch.save(ckpt, clean)
        model = KModel(repo_id="hexgrad/Kokoro-82M", config=config_path, model=clean, disable_complex=True).eval()
    for group, state in ckpt.items():  # every weight must land (Kokoro's own loader only logs misses)
        missing, unexpected = getattr(model, group).load_state_dict(state, strict=False)
        missing = [k for k in missing if ".stft." not in k]  # the CPU-friendly STFT's fixed tables
        if missing or unexpected:
            raise RuntimeError(f"{group}: weights don't fit Kokoro (missing {missing[:3]}, unexpected {unexpected[:3]})")

    class Graph(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m

        def forward(self, tokens, style, speed):
            audio, _ = self.m.forward_with_tokens(tokens, style, speed)
            return audio

    graph = Graph(model)
    tokens = torch.LongTensor([[0, *range(50, 90), 0]])
    style = torch.randn(1, 256) * 0.1
    speed = torch.FloatTensor([1.0])
    tmp = out_path + ".tmp"
    with torch.no_grad():
        torch.onnx.export(
            graph, (tokens, style, speed), tmp,
            input_names=["tokens", "style", "speed"], output_names=["audio"],
            dynamic_axes={"tokens": {1: "sequence_length"}, "audio": {0: "audio_length"}},
            opset_version=20, do_constant_folding=True, dynamo=False,
        )
        if check:  # the exported graph must run and match the original's timing and loudness
            import onnxruntime as rt

            ref = graph(tokens, style, speed).numpy()
            got = rt.InferenceSession(tmp).run(None, {"tokens": tokens.numpy(), "style": style.numpy(), "speed": speed.numpy()})[0]
            # Kokoro adds random noise to its excitation, so samples never match
            # exactly: compare length (the predicted durations) and loudness.
            rms = lambda x: float(np.sqrt(np.mean(np.square(x)))) if len(x) else 0.0
            ok = abs(len(ref) - len(got)) <= 1 and np.isfinite(got).all() and 0.5 < rms(got) / max(rms(ref), 1e-9) < 2.0
            if not ok:
                os.remove(tmp)
                raise RuntimeError(f"ONNX export doesn't match the original (length {len(ref)} vs {len(got)}, loudness {rms(ref):.3f} vs {rms(got):.3f})")
    os.replace(tmp, out_path)


def install_voxi_onnx():
    """Download Voxi and export it to ONNX for the CPU (Windows, Linux, or a Mac without MLX)."""
    import numpy as np
    import torch

    src = download_voxi()
    os.makedirs(VOXI_DIR, exist_ok=True)
    export_onnx(os.path.join(src, "config.json"), os.path.join(src, "kokoro_voxi_v1.pth"), VOXI_ONNX)
    packs = {}
    for p in PACKS:
        v = torch.load(os.path.join(src, "voices", f"bf_{p}.pt"), map_location="cpu", weights_only=True)
        packs[f"bf_{p}"] = v.float().numpy().reshape(-1, 1, 256)
    np.savez(VOXI_ONNX_VOICES, **packs)
    print("Voxi installed (ONNX)")


def use_mlx():
    """MLX only on Apple Silicon Macs, and not when the CPU path is asked for."""
    forced = os.environ.get("MAVEN_TTS_ENGINE", "").lower()
    if forced:
        return forced == "mlx"
    return platform.system() == "Darwin" and platform.machine() == "arm64"


def main():
    import soundfile as sf

    if "--install-voxi-onnx" in sys.argv:
        return install_voxi_onnx()
    if "--install-voxi" in sys.argv:
        return install_voxi() if use_mlx() else install_voxi_onnx()
    if "--speakable" in sys.argv:  # debugging: python maven_tts.py --speakable "3×10^8 m/s"
        return print(speakable(sys.argv[-1]))

    t0 = time.time()
    engine = None
    if use_mlx():
        try:
            engine, synth, warm = load_mlx()
        except Exception as e:
            sys.stderr.write(f"MLX unavailable ({e}); using ONNX on the CPU\n")
    if engine is None:
        engine, synth, warm = load_onnx()
    warm()
    voxi = voxi_installed() if engine == "mlx" else voxi_onnx_installed()
    out({"ready": True, "engine": engine, "voxi": voxi, "load_s": round(time.time() - t0, 2)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = {}
        try:
            req = json.loads(line)
            voice = req.get("voice") or DEFAULT
            speed = max(0.5, min(2.0, float(req.get("speed", 1.0))))
            text = speakable(req["text"])
            tone, first, end = req.get("tone"), req.get("first", True), req.get("end", True)
            t = time.time()
            try:
                samples, sr = synth(text, voice, speed, tone, first, end)
            except Exception:
                if voice == DEFAULT:
                    raise
                samples, sr = synth(text, DEFAULT, speed)  # unknown voice, or Voxi missing
            sf.write(req["out"], samples, sr)
            out({"id": req.get("id"), "ok": True, "dur": round(len(samples) / sr, 2), "synth_s": round(time.time() - t, 2)})
        except Exception as e:  # keep serving after a bad request
            out({"id": req.get("id"), "ok": False, "error": str(e)[:300]})


if __name__ == "__main__":
    main()
