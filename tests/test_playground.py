import json
import socket
import subprocess
import sys
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import urlopen

import pytest

import cua_rsi

PATH = "/api/examples/calculator"


def test_api_matches_sdk(site):
    trace = cua_rsi.load_example("calculator")
    with urlopen(site + PATH, timeout=3) as response:
        data = json.load(response)
    assert data["source"] == "recorded"
    assert data["task"] == trace.task
    assert data["result"] == trace.result
    for i, (step, entry) in enumerate(zip(trace.steps, data["steps"], strict=True), 1):
        assert entry == {"action": step.action, "image": f"{PATH}/steps/{i}/image"}
        with urlopen(site + entry["image"], timeout=3) as image:
            assert image.headers.get_content_type() == "image/png"
            assert image.read() == step.screenshot
    for index in ("0", "-1", "7", "a"):
        with pytest.raises(HTTPError) as error:
            urlopen(f"{site}{PATH}/steps/{index}/image", timeout=3)
        assert error.value.code == 404


@pytest.mark.skipif(sys.platform == "win32", reason="Uses POSIX SIGINT")
def test_cli_starts_before_open_and_releases_port(tmp_path):
    # Replace the browser only. The CLI must bind and serve a real request.
    script = """
import signal
import webbrowser
from threading import Timer
from urllib.request import urlopen
from cua_rsi_playground.cli import main

def probe(url):
    with urlopen(url, timeout=3) as r:
        print('opened', r.status, flush=True)
    Timer(0.1, signal.raise_signal, args=(signal.SIGINT,)).start()
    return False

webbrowser.open = probe
main()
"""
    output = subprocess.check_output(
        [sys.executable, "-c", script, "playground"], cwd=tmp_path, text=True,
        stderr=subprocess.STDOUT, timeout=10,
    )
    url = output.splitlines()[0].split()[1]
    assert url.startswith("http://127.0.0.1:")
    assert "opened 200" in output
    assert f"请手动访问 {url}" in output
    with socket.socket() as probe:
        assert probe.connect_ex(("127.0.0.1", urlsplit(url).port)) != 0
