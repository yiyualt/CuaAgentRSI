"""Small, read-only representation of a recorded computer-use task."""

import json
import re
from dataclasses import dataclass, field
from importlib.resources import files


class TraceError(ValueError):
    """A packaged example is incomplete or invalid."""


@dataclass(frozen=True)
class Step:
    action: str
    screenshot: bytes = field(repr=False)


@dataclass(frozen=True)
class Trace:
    task: str
    steps: tuple[Step, ...]
    result: str


def _text(record: dict, key: str) -> str:
    value = record.get(key) if isinstance(record, dict) else None
    if not isinstance(value, str) or not value.strip():
        raise TraceError(f"Missing or invalid {key}")
    return value


def load_example(name: str) -> Trace:
    """Load a bundled example by name. Each screenshot follows its action."""
    if name != "calculator":
        raise ValueError(f"Unknown example: {name!r}")
    root = files("cua_rsi").joinpath("samples").joinpath("calculator")
    try:
        data = json.loads(root.joinpath("trace.json").read_text(encoding="utf-8"))
        task, result = _text(data, "task"), _text(data, "result")
        if not isinstance(data.get("steps"), list) or not data["steps"]:
            raise TraceError("Expected at least one recorded step")
        steps = []
        for record in data["steps"]:
            action = _text(record, "action")
            filename = _text(record, "image")
            if not re.fullmatch(r"[\w-]+\.png", filename):
                raise TraceError("Invalid screenshot name")
            image = root.joinpath(filename).read_bytes()
            if not image.startswith(b"\x89PNG\r\n\x1a\n") or not image.endswith(b"IEND\xaeB\x60\x82"):
                raise TraceError(f"Invalid PNG: {filename}")
            steps.append(Step(action, image))
        return Trace(task, tuple(steps), result)
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise TraceError(f"Cannot read {name} example: {exc}") from exc
