#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""供配电技术智能练习系统 - 轻量本地预览服务器"""

import http.server
import os
import socketserver
import sys
import webbrowser


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.html': 'text/html; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.svg': 'image/svg+xml',
    }


def start_server(port=8000, open_browser=True):
    script_dir = os.path.dirname(os.path.abspath(__file__))
    os.chdir(script_dir)

    for p in range(port, port + 20):
        try:
            with socketserver.TCPServer(("", p), QuietHandler) as httpd:
                url = f"http://localhost:{p}/index.html"
                print(f"✅ 服务已启动: {url}")
                print("   按 Ctrl+C 停止服务")
                if open_browser:
                    try:
                        webbrowser.open(url)
                    except Exception:
                        pass
                httpd.serve_forever()
                return
        except OSError:
            continue

    print(f"❌ 端口 {port}~{port + 19} 均被占用，请手动指定端口：python start_server.py 8080")
    sys.exit(1)


if __name__ == "__main__":
    no_open = "--no-browser" in sys.argv
    args = [a for a in sys.argv[1:] if a != "--no-browser"]
    port = int(args[0]) if args else 8000
    try:
        start_server(port, open_browser=not no_open)
    except KeyboardInterrupt:
        print("\n👋 服务已停止")
