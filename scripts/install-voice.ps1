# Installs MAVEN's natural voice (Kokoro-82M) on Windows into ~\Maven\voice.
# Runs on the CPU through ONNX (about 0.6 GB of memory while speaking).
# Add -Voxi for Voxi's eight emotion voices: it downloads PyTorch once to
# export Voxi to ONNX (a few minutes), then removes it again.
# Needs uv:  winget install --id=astral-sh.uv -e
param([switch]$Voxi)
$ErrorActionPreference = "Stop"
$Voice = Join-Path $HOME "Maven\voice"
New-Item -ItemType Directory -Force -Path $Voice | Out-Null
Set-Location $Voice
$Py = Join-Path $Voice ".venv\Scripts\python.exe"
$env:VIRTUAL_ENV = Join-Path $Voice ".venv"

if (-not (Test-Path $Py)) { uv venv --python 3.12 .venv }
uv pip install -q kokoro-onnx soundfile

$Rel = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
foreach ($f in "kokoro-v1.0.onnx", "voices-v1.0.bin") {
    if (-not (Test-Path $f)) { curl.exe -fL -o $f "$Rel/$f" }
}

if ($Voxi) {
    # PyTorch only for the export (CPU build), plus Kokoro's reference model code.
    uv pip install -q torch "kokoro>=0.9" "misaki[en]" onnx huggingface_hub
    if (-not (Test-Path "maven_tts.py")) { throw "Start MAVEN once first, so it writes maven_tts.py here." }
    & $Py -I maven_tts.py --install-voxi-onnx
    uv pip uninstall -q torch
}
Write-Host "Done. Quit MAVEN from the tray icon, open it again, and pick a Natural voice in Settings > Voice."
