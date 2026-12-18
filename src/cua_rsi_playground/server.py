"""Serve the bundled calculator example over loopback HTTP."""

import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

import cua_rsi

STATIC = Path(__file__).with_name("static")
EXAMPLE = "/api/examples/calculator"
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
@app.get("/quickstart")
def page():
    return FileResponse(STATIC / "index.html")


def _load() -> cua_rsi.Trace:
    try:
        return cua_rsi.load_example("calculator")
    except cua_rsi.TraceError as exc:
        logging.getLogger(__name__).exception("Cannot load calculator example")
        raise HTTPException(500, "示例资源缺失或损坏，请重新安装 SDK 后重试。") from exc


@app.get(EXAMPLE)
def example(response: Response):
    trace = _load()
    response.headers["Cache-Control"] = "no-store"
    return {
        "task": trace.task,
        "source": "recorded",
        "steps": [
            {"action": step.action, "image": f"{EXAMPLE}/steps/{index}/image"}
            for index, step in enumerate(trace.steps, start=1)
        ],
        "result": trace.result,
    }


@app.get(EXAMPLE + "/steps/{index}/image")
def screenshot(index: str):
    trace = _load()
    if index not in {str(i) for i in range(1, len(trace.steps) + 1)}:
        raise HTTPException(404)
    return Response(
        trace.steps[int(index) - 1].screenshot,
        media_type="image/png",
        headers={"Cache-Control": "no-store"},
    )
