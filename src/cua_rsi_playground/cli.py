"""Command-line entry point. Keep imports lightweight for SDK-only installs."""

import argparse
import socket
import sys
import threading
import webbrowser


def _open_browser(url: str) -> None:
    try:
        if webbrowser.open(url):
            return
    except (OSError, webbrowser.Error):
        pass
    print(f"未能自动打开浏览器，请手动访问 {url}", file=sys.stderr, flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(prog="cua-rsi")
    commands = parser.add_subparsers(required=True)
    playground = commands.add_parser("playground", help="启动本地 Playground")
    playground.add_argument("--no-browser", action="store_true", help="仅打印地址，不打开浏览器")
    args = parser.parse_args()

    try:
        import uvicorn
        from .server import app
    except ModuleNotFoundError as exc:
        if exc.name not in {"fastapi", "uvicorn"}:
            raise
        parser.error("请在仓库根目录安装网页依赖：python -m pip install -e '.[playground]'")

    class LocalServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            if not self.started:
                return
            print(f"Playground   {url}   (Ctrl+C 退出)", flush=True)
            if not args.no_browser:
                threading.Thread(target=_open_browser, args=(url,), daemon=True).start()

    # Keep the OS-assigned port reserved until Uvicorn takes over the socket.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        host, port = sock.getsockname()
        url = f"http://{host}:{port}/"
        config = uvicorn.Config(app, host=host, port=port, log_level="warning")
        server = LocalServer(config)
        try:
            server.run(sockets=[sock])
        except KeyboardInterrupt:
            return
        if not server.started:
            raise SystemExit(1)
