#!/usr/bin/env bash
set -euo pipefail

setup_dir=$(cd "$(dirname "$0")" && pwd)
data_dir=/root/autodl-tmp/10TinyRSI
model_dir=${MODEL_DIR:-$data_dir/01模型权重/02Qwen3.5-4B}
venv=$data_dir/05推理环境/.venv
agent_bin=${CODEWHALE_BIN:-$data_dir/03Agent环境/codewhale}
revision=ed182e32090db791077e12e0f58d22f3daafa173
agent_sha=a9ae6909ae9535b9b90352375f63967db8e82d135fc1f45b94d8d93d7425af5d

prepare_model() {
    mkdir -p "$model_dir"
    if ! (cd "$model_dir" && sha256sum --quiet -c "$setup_dir/model.sha256" 2>/dev/null); then
        MODELSCOPE_DOWNLOAD_PARALLEL_WORKERS=6 "${MODELSCOPE_BIN:-/root/miniconda3/bin/modelscope}" \
            download Qwen/Qwen3.5-4B --revision "$revision" --local-dir "$model_dir"
    fi
    (cd "$model_dir" && sha256sum -c "$setup_dir/model.sha256")
}

prepare_runtime() {
    local base_python=${BASE_PYTHON:-/root/miniconda3/bin/python}
    local scratch=$data_dir/05推理环境/01安装暂存
    mkdir -p "$scratch"
    "$base_python" -m venv "$venv"
    TMPDIR="$scratch" "$venv/bin/python" -m pip install --no-cache-dir \
        'sglang==0.5.10.post1' 'torchvision==0.24.1' 'flash-attn-4==4.0.0b4'
    "$venv/bin/python" -m pip check
    "$venv/bin/python" -c 'from sglang.srt.models.qwen3_5 import Qwen3_5ForConditionalGeneration; from importlib.metadata import version; print("SGLang", version("sglang"), Qwen3_5ForConditionalGeneration.__name__)'
}

prepare_agent() (
    mkdir -p "$(dirname "$agent_bin")"
    if ! printf '%s  %s\n' "$agent_sha" "$agent_bin" | sha256sum --quiet -c - 2>/dev/null; then
        local tmp
        tmp=$(mktemp "${agent_bin}.XXXXXXXX")
        trap 'rm -f "$tmp"' EXIT
        if [[ -n ${CODEWHALE_ASSET:-} ]]; then
            cp "$CODEWHALE_ASSET" "$tmp"
        else
            curl --fail --location --retry 3 --connect-timeout 15 -o "$tmp" \
                https://github.com/codewhale-hq/Codewhale/releases/download/v0.10.5/codewhale-linux-x64
        fi
        printf '%s  %s\n' "$agent_sha" "$tmp" | sha256sum -c -
        chmod 755 "$tmp"
        mv -f "$tmp" "$agent_bin"
    fi
    "$agent_bin" --version
)

case "${1:-all}" in
    model) prepare_model ;;
    runtime) prepare_runtime ;;
    agent) prepare_agent ;;
    all) prepare_model; prepare_runtime; prepare_agent ;;
    *) echo "用法: $0 [model|runtime|agent|all]" >&2; exit 2 ;;
esac
