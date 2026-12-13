#!/usr/bin/env bash
set -euo pipefail

aider_bin=${AIDER_BIN:-/root/autodl-tmp/10TinyRSI/03Agent环境/.venv/bin/aider}
# SGLang 仅监听本机回环地址，客户端使用本地占位值。
export OPENAI_API_BASE="http://127.0.0.1:${PORT:-30901}/v1"
export OPENAI_API_KEY=local
exec "$aider_bin" --model "openai/${MODEL_ID:-Qwen/Qwen2.5-Coder-7B-Instruct}" \
    --edit-format whole --no-auto-commits --no-analytics --no-check-update "$@"
