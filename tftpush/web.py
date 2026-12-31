"""Optional home Wi-Fi settings page. Separate from the Bluetooth and video loops."""
import base64
from datetime import datetime, timezone
from functools import lru_cache
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import tempfile
import threading

from . import __version__, cards
from .auto import parse_config
from .daynight import parse_location

CONFIG = Path("/boot/firmware/bmw-carplay.txt")
STATE = Path("/var/lib/tftpush-web")
CHOICES = {
    "ZOOM": ("small", "normal", "large"),
    "SMALL_NAV_VIEW": ("left", "center", "right"),
    "CARPLAY_NIGHT": ("0", "1", "auto"),
    "CARPLAY_AUDIO": ("on", "off"),
    "PAIRING": ("auto", "always", "off"),
    "AUTO_UPDATE": ("on", "any", "off"),
    "RTC": ("auto", "off"),
}
FIELDS = (*CHOICES, "BT_NAME", "LOCATION", "CARPLAY_STALE", "PAIRING_WINDOW")
_LOCK = threading.Lock()
_KEY = secrets.token_bytes(32)


def command(*args):
    return subprocess.check_output(args, text=True, errors="replace", timeout=5,
                                   stderr=subprocess.DEVNULL)


def home_address():
    """Only the profile built from WIFI_SSID, never WIFI2_SSID or Wi-Fi Direct."""
    try:
        profiles = command("nmcli", "-t", "-f", "NAME,TYPE,STATE,DEVICE", "connection", "show", "--active")
        for line in profiles.splitlines():
            match = re.fullmatch(r"bmw-carplay-wifi:802-11-wireless:activated:([\w.-]+)", line)
            if match:
                dev = match[1]
                addresses = command("ip", "-o", "-4", "addr", "show", "dev", dev, "scope", "global")
                for addr in addresses.splitlines():
                    ip = ipaddress.IPv4Interface(addr.split()[3])
                    if not ip.ip.is_unspecified:
                        return dev, ip
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        pass
    return None


def password(cfg):
    value = cfg.get("WEB_PASSWORD", "")
    if re.fullmatch(r"[ -~]{12,128}", value) and value not in (cfg.get("WIFI_PASSWORD"), cfg.get("WIFI2_PASSWORD")):
        return value
    return None


def settings(cfg):
    return {k: cfg.get(k, "on") for k in FIELDS}


def revision(raw):
    # Bind each form to the exact file it read, including settings outside the form.
    return hmac.digest(_KEY, raw, "sha256").hex()


def edit(raw, changes):
    text = raw.decode("utf-8-sig")
    current = settings(parse_config(text))
    if not isinstance(changes, dict) or not changes.keys() <= current.keys():
        raise ValueError("Unknown setting.")
    for key, value in changes.items():
        if not isinstance(value, str) or not value.isprintable() or value != value.strip():
            raise ValueError("Remove control characters and spaces at the ends.")
        if key in CHOICES and value not in CHOICES[key]:
            raise ValueError("Choose an option from the list.")
        if key == "BT_NAME" and (not 1 <= len(value) <= 40 or value[0] in "\"'"):
            raise ValueError("Use a Bluetooth name of 1 to 40 characters without leading quotes.")
        if key in ("PAIRING_WINDOW", "CARPLAY_STALE") and not re.fullmatch(r"[0-9]{1,5}", value):
            raise ValueError("Enter a whole number of seconds from 0 to 99999.")
        if key == "LOCATION" and value and not parse_location(value):
            raise ValueError("Enter a valid latitude and longitude.")
    if changes.keys() & {"LOCATION", "CARPLAY_NIGHT"}:
        cfg = current | changes
        if cfg["CARPLAY_NIGHT"] == "auto" and not parse_location(cfg["LOCATION"]):
            raise ValueError("Automatic dark mode needs a latitude and longitude.")

    # Last assignment wins. Keep comments, other settings, BOM and line endings intact.
    newline = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines(keepends=True)
    for key, value in changes.items():
        if value == current[key]:
            continue
        for i in reversed(range(len(lines))):
            left, sep, _ = lines[i].partition("=")
            if sep and left.strip().upper() == key:
                ending = lines[i][len(lines[i].rstrip("\r\n")):]
                lines[i] = f"{left}={value}{ending}"
                break
        else:
            if lines and not lines[-1].endswith(("\n", "\r")):
                lines.append(newline)
            lines.append(f"{key}={value}{newline}")
    return "".join(lines).encode("utf-8-sig" if raw.startswith(b"\xef\xbb\xbf") else "utf-8")


def save(path, raw, changes):
    data = edit(raw, changes)
    if raw == data:
        return raw
    # Same filesystem so rename works on bootfs. Do not leave credential backups.
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, delete=False)
    try:
        with tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        if path.read_bytes() != raw:
            raise FileExistsError
        os.replace(tmp.name, path)
        directory = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
    return data


def recent_errors(cfg):
    # Python's logging.basicConfig writes severity in MESSAGE, not journald PRIORITY.
    try:
        logs = command("journalctl", "-r", "-n", "500", "--no-pager", "-o", "json",
                       "--output-fields=MESSAGE,PRIORITY", "-u", "tftpush.service",
                       "-u", "tftpush-bootconf.service", "-u", "tftpush-update.service")
    except (OSError, subprocess.SubprocessError):
        return None
    events = []
    for line in logs.splitlines():
        try:
            entry = json.loads(line)
            msg = entry["MESSAGE"]
            if not isinstance(msg, str):
                continue
            match = re.search(r"\btftpush[.\w]* (WARNING|ERROR|CRITICAL) (.*)", msg)
            if match:
                level, msg = match.groups()
            elif int(entry["PRIORITY"]) <= 4:
                level = "WARNING" if str(entry["PRIORITY"]) == "4" else "ERROR"
            elif re.search(r"(?i)\b(failed|bad signature|rolled back|could not|error)\b", msg):
                level = "ERROR"
            else:
                continue
            stamp = datetime.fromtimestamp(int(entry["__REALTIME_TIMESTAMP"]) / 1e6, timezone.utc)
        except (ValueError, KeyError, TypeError, OverflowError, OSError):
            continue
        for key, value in cfg.items():
            if value and "PASSWORD" in key:
                msg = msg.replace(value, "[hidden]")
        if re.search(r"(?i)(password|passphrase|\bpin\b|psk|passkey|authorization|credentials)", msg):
            msg = "Sensitive log entry hidden."
        events.append(dict(time=stamp.isoformat(), level=level, message=msg[:360]))
        if len(events) == 20:
            break
    return events


@lru_cache(maxsize=3)
def banner(path):
    out = io.BytesIO()
    if path == "/logo.png":
        cards.wordmark("Pi CarPlay", 128).save(out, "PNG")
    elif path == "/mobile.jpg":
        cards.backdrop(780, 408).save(out, "JPEG", quality=91)
    else:
        cards.backdrop(1600, 352).save(out, "JPEG", quality=91)
    return out.getvalue()


class Handler(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except (ssl.SSLError, ConnectionError, TimeoutError):
            pass  # Browser closed the connection or declined the local certificate.

    def log_message(self, *args):
        pass

    def reply(self, code, body, mime="application/json"):
        if isinstance(body, dict):
            body = json.dumps(body).encode()
        self.send_response(code)
        if code == 401:
            self.send_header("WWW-Authenticate", 'Basic realm="Pi CarPlay"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        host = self.headers.get("Host", "")
        if host != self.server.host or home_address() != self.server.home:
            return self.reply(403, {"error": "Home Wi-Fi required."})
        try:
            with _LOCK:
                raw = CONFIG.read_bytes()
                cfg = parse_config(raw.decode("utf-8-sig"))
                pw = password(cfg)
                auth = self.headers.get("Authorization", "").encode("latin1")
                if not pw or not hmac.compare_digest(auth, b"Basic " + base64.b64encode(f"pi:{pw}".encode())):
                    return self.reply(401, {"error": "Sign in to Pi CarPlay."})
                if self.command == "POST":
                    return self.update(host, raw)
            if self.path == "/api":
                return self.reply(200, dict(settings=settings(cfg), version=__version__, revision=revision(raw)))
            if self.path == "/errors":
                return self.reply(200, dict(events=recent_errors(cfg)))
            if self.path in ("/sunset.jpg", "/mobile.jpg", "/logo.png"):
                return self.reply(200, banner(self.path), "image/png" if self.path.endswith("png") else "image/jpeg")
            assets = {"/": ("web.html", "text/html"), "/web.css": ("web.css", "text/css"),
                      "/web.js": ("web.js", "text/javascript")}
            if self.path in assets:
                file, mime = assets[self.path]
                return self.reply(200, Path(__file__).with_name(file).read_bytes(), mime + "; charset=utf-8")
            return self.reply(404, {"error": "Page not found."})
        except FileExistsError:
            return self.reply(409, {"error": "Settings changed elsewhere. Reload before saving."})
        except (OSError, UnicodeError):
            return self.reply(503, {"error": "Cannot access settings. Check the boot partition."})

    do_POST = do_GET

    def update(self, host, raw):
        if (self.path != "/api" or self.headers.get("Origin") != "https://" + host
                or self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers):
            return self.reply(403, {"error": "Use the local settings page."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 4096:
                raise ValueError
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return self.reply(400, {"error": "Invalid settings request."})
        if data.get("revision") != revision(raw):
            raise FileExistsError
        try:
            result = save(CONFIG, raw, data.get("changes"))
        except ValueError as exc:
            return self.reply(400, {"error": str(exc)})
        return self.reply(200, dict(revision=revision(result)))


def tls_context(state, ip):
    cert, key = state / "cert.pem", state / "key.pem"
    if not (cert.exists() and key.exists()):
        subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                        "-nodes", "-keyout", key, "-out", cert, "-days", "3650", "-subj", "/CN=Pi CarPlay",
                        "-addext", f"subjectAltName=IP:{ip}"], check=True)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    return context


class WebServer(ThreadingHTTPServer):
    def __init__(self, home, context, port=443):
        self.home = home
        self.context = context
        address = str(home[1].ip)
        super().__init__((address, port), Handler)
        self.host = address + ("" if port == 443 else f":{self.server_port}")

    def server_bind(self):
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, self.home[0].encode() + b"\0")
        super().server_bind()

    def verify_request(self, request, client_address):
        return ipaddress.IPv4Address(client_address[0]) in self.home[1].network

    def get_request(self):
        conn, addr = super().get_request()
        conn.settimeout(6)
        return self.context.wrap_socket(conn, server_side=True, do_handshake_on_connect=False), addr


def main():
    if not password(parse_config(CONFIG.read_text(encoding="utf-8-sig"))):
        return
    home = home_address()
    if home:
        with WebServer(home, tls_context(STATE, str(home[1].ip))) as server:
            print(f"Pi CarPlay settings at https://{server.host}/", flush=True)
            server.serve_forever()


if __name__ == "__main__":
    main()
