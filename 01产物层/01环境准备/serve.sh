#!/usr/bin/env bash
set -euo pipefail

python_bin=${SGLANG_PYTHON:-/root/autodl-tmp/03SGLang环境/.venv/bin/python}
model_dir=${MODEL_DIR:-/root/autodl-tmp/10TinyRSI/01模型权重/01Qwen2.5-Coder-7B-Instruct}
export PATH="$(dirname "$python_bin"):/usr/local/cuda/bin:$PATH"
exec "$python_bin" -m sglang.launch_server \
    --model-path "$model_dir" --served-model-name "${MODEL_ID:-Qwen/Qwen2.5-Coder-7B-Instruct}" \
    --host 127.0.0.1 --port "${PORT:-30901}" --dtype bfloat16 \
    --context-length 16384 --max-total-tokens 16384 --max-running-requests 1 --mem-fraction-static 0.75 \
    --tool-call-parser qwen25 --attention-backend triton --sampling-backend pytorch --disable-cuda-graph
