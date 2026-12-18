const byId = id => document.getElementById(id)
const quickstart = location.pathname === "/quickstart"
byId(quickstart ? "quickstart" : "overview").hidden = false
document.querySelector('nav a[href="' + location.pathname + '"]').setAttribute("aria-current", "page")
document.title = (quickstart ? "Quickstart" : "Overview") + " · CuaAgentRSI"
if (location.hash === "#install-sdk") byId("install-sdk").scrollIntoView()

let noticeTimer
for (const button of document.querySelectorAll("[data-copy]")) {
  button.onclick = async () => {
    const source = byId(button.dataset.copy)
    const notice = byId("notice")
    try {
      await navigator.clipboard.writeText(source.textContent)
      notice.textContent = "已复制"
    } catch {
      const range = document.createRange()
      range.selectNodeContents(source)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      notice.textContent = "已选中，请手动复制"
    }
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => { notice.textContent = "" }, 2200)
  }
}

const run = byId("run")
const trace = byId("trace")
const steps = byId("steps")
const frame = byId("frame")
const error = byId("error")
let selection = 0

function clearResult() {
  selection++
  trace.hidden = true
  byId("task").textContent = "操作轨迹"
  byId("result").textContent = ""
  steps.replaceChildren()
  frame.replaceChildren()
}

function fail(message) {
  clearResult()
  error.querySelector("p").textContent = message
  error.hidden = false
}

function selectStep(data, index) {
  const step = data.steps[index]
  const current = ++selection
  const previous = byId("previous")
  const next = byId("next")
  previous.disabled = index === 0
  next.disabled = index === data.steps.length - 1
  previous.onclick = () => selectStep(data, index - 1)
  next.onclick = () => selectStep(data, index + 1)
  steps.querySelector("[aria-current]")?.removeAttribute("aria-current")
  steps.children[index].setAttribute("aria-current", "step")
  byId("position").textContent = (index + 1) + " / " + data.steps.length
  frame.textContent = "正在加载截图…"

  // A slower response from a previous selection must never replace this frame.
  const image = new Image()
  image.alt = "第 " + (index + 1) + " 步，按下 " + step.action + " 后的截图"
  image.onload = () => {
    if (current === selection) frame.replaceChildren(image)
  }
  image.onerror = () => {
    if (current === selection) fail("截图加载失败，请检查本地服务后重试。")
  }
  image.src = step.image
}

function showTrace(data) {
  byId("task").textContent = data.task
  byId("result").textContent = data.result
  byId("count").textContent = "操作步骤 · " + data.steps.length
  data.steps.forEach((step, index) => {
    const button = document.createElement("button")
    const number = document.createElement("small")
    const key = document.createElement("kbd")
    number.textContent = String(index + 1).padStart(2, "0")
    key.textContent = step.action
    button.append(number, "按键", key)
    button.onclick = () => selectStep(data, index)
    steps.append(button)
  })
  trace.hidden = false
  selectStep(data, 0)
}

async function runExample() {
  if (run.disabled) return
  run.disabled = true
  run.querySelector("span").textContent = "读取中…"
  error.hidden = byId("empty").hidden = true
  clearResult()
  try {
    const response = await fetch("/api/examples/calculator", {cache: "no-store"})
    if (!response.ok) {
      fail(response.status === 500 ? "示例资源缺失或损坏，请重新安装 SDK 后重试。" : "无法读取示例，请重试。")
      return
    }
    const data = await response.json()
    if (!data.task || !data.result || !data.steps?.length) {
      fail("示例数据不完整，请检查安装后重试。")
      return
    }
    showTrace(data)
  } catch {
    fail("无法读取轨迹，请确认本地 Playground 正在运行后重试。")
  } finally {
    run.disabled = false
    run.querySelector("span").textContent = "重新运行"
  }
}

run.onclick = byId("retry").onclick = runExample
