#!/usr/bin/env bash
set -euo pipefail

python_bin=${SGLANG_PYTHON:-/root/autodl-tmp/10TinyRSI/05推理环境/.venv/bin/python}
model_dir=${MODEL_DIR:-/root/autodl-tmp/10TinyRSI/01模型权重/02Qwen3.5-4B}
export PATH="$(dirname "$python_bin"):/usr/local/cuda/bin:$PATH"
exec "$python_bin" -m sglang.launch_server \
    --model-path "$model_dir" --served-model-name "${MODEL_ID:-Qwen/Qwen3.5-4B}" \
    --host 127.0.0.1 --port "${PORT:-30901}" --dtype bfloat16 \
    --context-length 16384 --max-total-tokens 16384 --max-running-requests 1 --mem-fraction-static 0.75 \
    --reasoning-parser qwen3 --tool-call-parser qwen3_coder \
    --attention-backend triton --sampling-backend pytorch --disable-cuda-graph
