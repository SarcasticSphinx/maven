# MAVEN natural voice: Kokoro-82M running locally (no network, no cost).
# Uses Apple's MLX on the GPU (about 5x faster than real time on an M4); falls
# back to ONNX on the CPU if MLX isn't installed.
#
# MAVEN starts this once and keeps it warm. One JSON request per line on stdin:
#   {"id": 1, "text": "...", "voice": "af_heart", "speed": 1.0, "out": "/path.wav"}
# and one JSON reply per line on stdout: {"id": 1, "ok": true, "dur": 2.4}
# Written by MAVEN into ~/Maven/voice/ (rewritten when MAVEN updates).

import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MLX_REPO = "mlx-community/Kokoro-82M-bf16"
HF_CACHE = os.path.expanduser("~/.cache/huggingface/hub/models--" + MLX_REPO.replace("/", "--"))

# Once the model is downloaded, never touch the network at startup.
if os.path.isdir(HF_CACHE):
    os.environ["HF_HUB_OFFLINE"] = "1"
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def load_mlx():
    import numpy as np
    from mlx_audio.tts.utils import load_model

    model = load_model(MLX_REPO)

    def synth(text, voice, speed):
        lang = "b" if voice.startswith("b") else "a"
        parts = [np.array(r.audio).reshape(-1) for r in model.generate(text=text, voice=voice, speed=speed, lang_code=lang)]
        return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), 24000

    return "mlx", synth


def load_onnx():
    from kokoro_onnx import Kokoro

    kokoro = Kokoro(os.path.join(HERE, "kokoro-v1.0.onnx"), os.path.join(HERE, "voices-v1.0.bin"))

    def synth(text, voice, speed):
        lang = "en-gb" if voice.startswith("b") else "en-us"
        return kokoro.create(text, voice=voice, speed=speed, lang=lang)

    return "onnx", synth


def main():
    import soundfile as sf

    t0 = time.time()
    try:
        engine, synth = load_mlx()
    except Exception as e:
        sys.stderr.write(f"MLX unavailable ({e}); using ONNX on the CPU\n")
        engine, synth = load_onnx()
    synth("Ready.", "af_heart", 1.0)  # warm the graph
    out({"ready": True, "engine": engine, "load_s": round(time.time() - t0, 2)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = {}
        try:
            req = json.loads(line)
            voice = req.get("voice") or "af_heart"
            speed = max(0.5, min(2.0, float(req.get("speed", 1.0))))
            t = time.time()
            try:
                samples, sr = synth(req["text"], voice, speed)
            except Exception:
                if voice == "af_heart":
                    raise
                samples, sr = synth(req["text"], "af_heart", speed)  # unknown voice
            sf.write(req["out"], samples, sr)
            out({"id": req.get("id"), "ok": True, "dur": round(len(samples) / sr, 2), "synth_s": round(time.time() - t, 2)})
        except Exception as e:  # keep serving after a bad request
            out({"id": req.get("id"), "ok": False, "error": str(e)[:300]})


if __name__ == "__main__":
    main()
