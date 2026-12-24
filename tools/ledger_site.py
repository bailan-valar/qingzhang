"""Loopback-only web interface. Ledger writes go through the existing ledger CLI."""
import _bootstrap  # noqa: F401
import argparse
import base64
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser

import ledger
from ledger_site_data import load_data
from ledger_site_review import read_review, save_review
from plugin_bridge import TEST_FOLDER

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "sites" / "qingzhang" / "dist"
REVIEW = ledger.VAULT.parent / "手机核账" / "支付宝对话核对单.md"
TEST = ledger.HOME / "导入测试" / TEST_FOLDER
PORT = 17652
PRIVATE_SITE = "https://qingzhang-ledger-n6b2.tintedswan128.chatgpt.site/"
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}
FIELDS = frozenset("日期 时间 类型 金额 一级分类 二级分类 支出用途 账户 转出账户 转入账户 商户 项目 备注 原单".split())
LOCK = threading.Lock()


def migrated():
    return (ledger.HOME / "remote-primary.json").is_file()


def available_notes(data, sheet):
    """Bind dialogue IDs to the original source, never another library's copy."""
    allowed = {}
    for item in data["imports"]:
        key = str(item["id"])
        note = sheet["notes"].get(key)
        if (note and item["scope"] == "test" and item["source"] == "支付宝导入"
                and all(item[k] == note[k] for k in ("batch", "row", "date", "amount"))):
            allowed[key] = note
    if len(allowed) != len(sheet["notes"]):
        data["warnings"].append("有核对意见与原流水不符，已隐藏不匹配的意见。")
    return {**sheet, "notes": allowed}


def dashboard():
    data = load_data()
    data["review"] = available_notes(data, read_review(REVIEW))
    return data


def review_only(body):
    data = dashboard()
    sheet = data["review"]
    items = body.get("changes")
    if sheet["warning"] or not isinstance(items, list) or not 1 <= len(items) <= 1500:
        raise ValueError("核对单不可写或未选择有效的账单，请刷新。")
    editable = {i["id"] for i in data["imports"] if i["scope"] == "test"
                and i["source"] == "支付宝导入" and i["status"] == "待审核"}
    if not all(isinstance(o, dict) and type(o.get("id")) is int and o["id"] in editable
               and str(o["id"]) in sheet["notes"] for o in items):
        raise ValueError("仅可修改核对单中匹配的待审核记录。")
    result = save_review(REVIEW, body.get("version", ""), items)
    return available_notes(data, result)


def cli(args, payload=None):
    python = Path(sys.executable)
    if python.name.lower() == "pythonw.exe":
        python = python.with_name("python.exe")
    data = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else b""
    result = subprocess.run([str(python), "-B", str(ROOT / "ledger.py"), *args],
                            cwd=ROOT, input=data, capture_output=True,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if result.returncode:
        message = result.stderr.decode("utf8", "replace").strip()
        raise ValueError(message[:340] if message.startswith("核对未通过") else "账本操作失败，请检查账本状态。")
    return json.loads(result.stdout.decode("utf8"))


@contextmanager
def import_source(body):
    kind = body.get("format")
    scope = body.get("scope")
    if kind not in ("alipay", "wechat") or scope not in ("test", "live"):
        raise ValueError("请选择文件来源和目标库。")
    ext = ".csv" if kind == "alipay" else ".xlsx"
    name = Path(str(body.get("filename", ""))).name
    if not name.lower().endswith(ext) or any(c in name for c in ':*?"<>|/\\') or len(name) > 170:
        raise ValueError("请使用原始支付宝 CSV 或微信 XLSX 文件。")
    raw = base64.b64decode(body["file"], validate=True)
    if not 0 < len(raw) <= 10 * 1024**2:
        raise ValueError("文件为空或超过 10 MB。")
    with tempfile.TemporaryDirectory(prefix="qingzhang-") as tmp:
        path = Path(tmp) / name
        path.write_bytes(raw)
        if kind == "wechat":
            from zipfile import ZipFile, is_zipfile
            if not is_zipfile(path):
                raise ValueError("微信文件不是有效的 XLSX 表格。")
            with ZipFile(path) as wb:
                if sum(x.file_size for x in wb.infolist()) > 80 * 1024**2:
                    raise ValueError("工作簿内容太大，请分段导出。")
        home = ["--home", str(TEST)] if scope == "test" else []
        yield home, [*home, kind, str(path), "--limit", "100000"]


def process(body, write=False):
    if body.get("action") == "manual":
        entry = body["entry"]
        if not isinstance(entry, dict) or not entry or not entry.keys() <= FIELDS or any(
                not isinstance(v, str) or len(v) > 300 for v in entry.values()):
            raise ValueError("请检查手动账单字段。")
        result = cli(["batch"] + (["--write"] if write else []), [entry])
        return {"kind": "manual", "saved": write, "count": result["记录总数"]}
    if body.get("action") != "import":
        raise ValueError("未知操作。")
    with import_source(body) as (home, command):
        result = cli(command + (["--write"] if write else []))
        summary = {k: result[k] for k in ("批次", "源记录", "新增待审核", "已存在")}
        if write and home:
            try:
                cli([*home, "library", "--write", "--publish-test"])
            except ValueError:
                summary["warning"] = "已保存到测试库，Obsidian 批次页面未刷新，请勿重复导入。"
        return summary


class App(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, code, data, mime="application/json"):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                         "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(data)

    def safe_request(self):
        host = self.headers.get("Host", "")
        return (host == f"127.0.0.1:{self.server.server_port}" and
                self.headers.get("Origin", "http://" + host) == "http://" + host and
                self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none"))

    def do_GET(self):
        path = self.path.split("?")[0]
        if migrated():
            if path in ("/", "/index.html"):
                self.send_response(302)
                self.send_header("Location", PRIVATE_SITE)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            if path != "/health":
                return self.respond(410, {"error": "已迁移至私有云账本，请从青账首页重新打开。"})
        if path.startswith("/api/"):
            if not self.safe_request() or self.headers.get("X-Qingzhang") != "1":
                return self.respond(403, {})
            if path == "/api/data":
                try:
                    with LOCK:
                        result = dashboard()
                    return self.respond(200, result)
                except (ValueError, OSError, KeyError, TypeError):
                    return self.respond(503, {"error": "无法加载账本，请检查本机数据文件。"})
            return self.respond(404, {})
        if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
            return self.respond(403, {})
        if path == "/health":
            return self.respond(200, {"service": "qingzhang"})
        name = "index.html" if path == "/" else path.removeprefix("/")
        if name not in {"index.html", "app.js", "data.js", "style.css", "demo.js", "art.svg", "logo.svg",
                        "accounts.js", "accounts.css"}:
            return self.respond(404, {})
        p = DIST / name
        if not p.is_file():
            return self.respond(404, {})
        return self.respond(200, p.read_bytes(), TYPES[p.suffix])

    def do_POST(self):
        if migrated():
            return self.respond(409, {"error": "远端主库已启用，本机快照不再接收修改。"})
        if not (self.safe_request() and self.headers.get("X-Qingzhang") == "1" and
                self.headers.get("Origin") and self.headers.get_content_type() == "application/json"):
            self.respond(403, {})
            # Closing a Windows socket with unread bytes can reset it before the
            # client receives the 403. Discard only a bounded body, never parse it.
            self.close_connection = True
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if 0 < size <= 64 * 1024:
                    self.connection.settimeout(0.25)
                    self.rfile.read(size)
            except (ValueError, OSError):
                pass
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 15 * 1024**2:
                raise ValueError("数据为空或文件过大。")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("数据格式有误。")
            with LOCK:
                out = self.dispatch(data)
            return self.respond(200, out)
        except ValueError as err:
            return self.respond(400, {"error": str(err)[:360]})
        except (OSError, KeyError, TypeError, AttributeError, OverflowError):
            return self.respond(400, {"error": "操作失败，请检查文件格式并刷新数据。不要重复提交。 "})

    def dispatch(self, data):
        if self.path == "/api/review":
            return review_only(data)
        tokens = self.server.previews
        for key in list(tokens):
            if tokens[key][0] < time.monotonic():
                del tokens[key]
        if self.path == "/api/preview":
            result = process(data)
            ticket = secrets.token_urlsafe(24)
            if len(tokens) >= 10:
                tokens.pop(next(iter(tokens)))
            tokens[ticket] = (time.monotonic()+300, data, result)
            return {"ticket": ticket, "result": result}
        if self.path == "/api/commit":
            item = tokens.pop(data.get("ticket", ""), None)
            if not item:
                raise ValueError("预览已失效，请重新核对。")
            _, payload, previous = item
            if process(payload) != previous:
                raise ValueError("数据有更新，请重新预览。")
            return process(payload, write=True)
        raise ValueError("不支持的操作。")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    if args.open and migrated():
        webbrowser.open(PRIVATE_SITE)
        return
    url = f"http://127.0.0.1:{PORT}/"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), App)
    except OSError:
        if args.open:
            with urllib.request.urlopen(url+"health", timeout=2) as r:
                if json.load(r).get("service") == "qingzhang":
                    webbrowser.open(url)
                    return
        raise
    server.previews = {}
    if args.open:
        webbrowser.open(url)
    if sys.stdout:
        print("青账  " + url, flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
