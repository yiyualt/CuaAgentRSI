import json
import subprocess
import sys
from pathlib import Path

import pytest

from cua_rsi import TraceError, load_example

EXAMPLE = Path(__file__).resolve().parents[1] / "examples/quickstart.py"


def test_read_recorded_steps():
    trace = load_example("calculator")
    assert trace.task == "计算 37 × 14"
    assert trace.result == "518"
    assert [s.action for s in trace.steps] == list("37×14=")
    assert len({s.screenshot for s in trace.steps}) == 6
    assert all(s.screenshot.startswith(b"\x89PNG") for s in trace.steps)


def test_example_runs_outside_repository(tmp_path):
    output = subprocess.check_output([sys.executable, str(EXAMPLE)], cwd=tmp_path, text=True)
    assert output.splitlines() == [
        "计算 37 × 14", "6 ['3', '7', '×', '1', '4', '=']", "518"
    ]


@pytest.mark.parametrize("name", ["", "unknown", "../calculator", "/tmp"])
def test_unknown_example(name):
    with pytest.raises(ValueError, match="Unknown example"):
        load_example(name)


@pytest.mark.parametrize("damage", [
    "bad-json", "no-file", "empty", "no-result", "no-action", "unsafe-path", "bad-png"
])
def test_invalid_data(monkeypatch, tmp_path, damage):
    root = tmp_path / "samples/calculator"
    root.mkdir(parents=True)
    monkeypatch.setattr("cua_rsi.trajectory.files", lambda _: tmp_path)
    step = {"action": "9", "image": "nine.png"}
    data = {"task": "Nine", "steps": [step], "result": "9"}
    if damage == "empty":
        data["steps"] = []
    if damage == "no-result":
        data.pop("result")
    if damage == "no-action":
        step.pop("action")
    if damage == "unsafe-path":
        step["image"] = "../nine.png"
    if damage == "bad-png":
        (root / "nine.png").write_bytes(b"truncated")
    (root / "trace.json").write_text("{" if damage == "bad-json" else json.dumps(data))
    with pytest.raises(TraceError):
        load_example("calculator")
