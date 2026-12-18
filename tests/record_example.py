"""Regenerate the public demo from the isolated calculator fixture."""

import json
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "src/cua_rsi/samples/calculator"


def record():
    TARGET.mkdir(parents=True, exist_ok=True)
    steps = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 360, "height": 420}, device_scale_factor=2)
        page.goto((ROOT / "tests/fixtures/calculator.html").as_uri())
        for key in "37×14=":
            page.get_by_role("button", name=key, exact=True).click()
            image = f"step-{len(steps) + 1}.png"
            page.screenshot(path=TARGET / image)
            steps.append({"action": key, "image": image})
        result = page.locator("output").inner_text()
        assert result == "518"
        browser.close()
    trace = {"task": "计算 37 × 14", "steps": steps, "result": result}
    (TARGET / "trace.json").write_text(
        json.dumps(trace, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    record()
