#!/bin/sh
# Installs MAVEN's natural voice (Kokoro-82M) into ~/Maven/voice.
# Apple Silicon: runs on the GPU through MLX. The ONNX CPU model is the fallback.
# Needs uv (brew install uv). About 1 GB on disk with Voxi's emotion voices.
set -e
VOICE="$HOME/Maven/voice"
mkdir -p "$VOICE"
cd "$VOICE"

[ -x .venv/bin/python ] || uv venv --python 3.12 .venv
VIRTUAL_ENV="$VOICE/.venv" uv pip install -q mlx-audio "misaki[en]" kokoro-onnx soundfile

# CPU fallback model
REL=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
[ -f kokoro-v1.0.onnx ] || curl -fL -o kokoro-v1.0.onnx "$REL/kokoro-v1.0.onnx"
[ -f voices-v1.0.bin ] || curl -fL -o voices-v1.0.bin "$REL/voices-v1.0.bin"

# GPU model + voices (into ~/.cache/huggingface) and the English text model
.venv/bin/python -I -c "
from huggingface_hub import snapshot_download
snapshot_download('mlx-community/Kokoro-82M-bf16')
import spacy
try: spacy.load('en_core_web_sm')
except OSError: spacy.cli.download('en_core_web_sm')
print('natural voice installed')
"

# Voxi: Kokoro fine-tuned with eight emotion voices (Apache-2.0), so Maven's mood
# follows each line of the lesson. About 330 MB, converted to MLX in ./voxi.
VIRTUAL_ENV="$VOICE/.venv" uv pip install -q torch
.venv/bin/python -I maven_tts.py --install-voxi
echo "Done. Restart MAVEN (menu bar → Quit, then open it again) and pick a Natural voice in Settings → Voice."
