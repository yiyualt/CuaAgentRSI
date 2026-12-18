import ast
from pathlib import Path

import pytest
from playwright.sync_api import expect, sync_playwright

import cua_rsi

pytestmark = pytest.mark.browser


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        yield browser
        browser.close()


@pytest.fixture
def page(browser, site):
    page = browser.new_page(permissions=["clipboard-read", "clipboard-write"])
    page.set_default_timeout(4000)
    page.goto(site)
    page.get_by_text("体验示例").click()
    expect(page.locator("#quickstart")).to_be_visible()
    yield page
    page.close()


def test_replay_and_copy(page):
    example = Path(__file__).resolve().parents[1] / "examples/quickstart.py"
    page.get_by_text("复制代码").click()
    text = page.evaluate("navigator.clipboard.readText()")
    assert ast.dump(ast.parse(text)) == ast.dump(ast.parse(example.read_text()))
    page.locator("#run").click()
    trace = cua_rsi.load_example("calculator")
    expect(page.locator("#task")).to_have_text(trace.task)
    expect(page.locator("#result")).to_have_text(trace.result)
    for i, step in enumerate(trace.steps, 1):
        if i > 1:
            page.locator("#next").click()
        expect(page.locator("#steps [aria-current] kbd")).to_have_text(step.action)
        expect(page.locator("#frame img")).to_have_attribute(
            "src", f"/api/examples/calculator/steps/{i}/image"
        )
    expect(page.locator("#next")).to_be_disabled()
    page.locator("#previous").click()
    expect(page.locator("#position")).to_have_text("5 / 6")
    page.locator("#run").click()
    expect(page.locator("#steps button")).to_have_count(6)
    expect(page.locator("#position")).to_have_text("1 / 6")


def test_alternate_trace_failure_and_recovery(page, monkeypatch):
    page.set_viewport_size({"width": 375, "height": 812})
    run = page.locator("#run")
    run.click()
    expect(page.locator("#frame img")).to_be_visible()
    page.route("**/api/examples/calculator", lambda route: route.abort())
    run.click()
    expect(page.get_by_role("alert")).to_be_visible()
    expect(page.locator("#result")).to_be_empty()
    expect(page.locator("#frame img")).to_have_count(0)
    page.unroute("**/api/examples/calculator")

    def broken(name):
        raise cua_rsi.TraceError("private details")

    screenshot = cua_rsi.load_example("calculator").steps[0].screenshot
    monkeypatch.setattr(cua_rsi, "load_example", broken)
    page.locator("#retry").click()
    expect(page.get_by_role("alert")).to_contain_text("损坏")
    assert "private details" not in page.content()

    alternate = cua_rsi.Trace("测试任务", (cua_rsi.Step("C", screenshot),), "0")
    monkeypatch.setattr(cua_rsi, "load_example", lambda name: alternate)
    page.route("**/steps/1/image", lambda route: route.abort())
    page.locator("#retry").click()
    expect(page.get_by_role("alert")).to_contain_text("截图加载失败")
    expect(page.locator("#result")).to_be_empty()
    page.unroute("**/steps/1/image")
    page.locator("#retry").click()
    expect(page.locator("#frame img")).to_be_visible()
    expect(page.locator("#task")).to_have_text("测试任务")
    expect(page.locator("#result")).to_have_text("0")
    expect(page.locator("#steps kbd")).to_have_text("C")
    expect(page.locator("#position")).to_have_text("1 / 1")
    assert page.evaluate("document.body.scrollWidth <= innerWidth")
