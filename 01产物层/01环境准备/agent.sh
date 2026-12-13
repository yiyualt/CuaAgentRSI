#!/usr/bin/env bash
set -euo pipefail

agent_bin=${CODEWHALE_BIN:-/root/autodl-tmp/10TinyRSI/03Agent环境/codewhale}
export SGLANG_BASE_URL="http://127.0.0.1:${PORT:-30901}/v1"
exec "$agent_bin" --provider sglang --model "${MODEL_ID:-Qwen/Qwen2.5-Coder-7B-Instruct}" "$@"
