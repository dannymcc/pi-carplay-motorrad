"""Read ride history on demand from the Pi's existing, size-limited journal."""
import json
from pathlib import Path
import re
import subprocess

BOOT = Path("/proc/sys/kernel/random/boot_id")
KEEP = 10
LIMIT = 60

# Only return fixed labels, counts and times. No raw messages or identifiers.
MESSAGES = {
    "auto INFO Bluetooth name ": "Bluetooth ready",
    "auto WARNING Bluetooth startup:": "Bluetooth setup failed",
    "auto ERROR Bluetooth startup:": "Bluetooth setup failed",
    "auto WARNING the TFT takes the Bluetooth link": "Bluetooth recovery requested",
    "auto WARNING the TFT still ignores us": "Bluetooth recovery requested",
    "auto WARNING session failed:": "TFT connection failed",
    "auto INFO session ended;": "TFT session ended",
    "session INFO first frame sent": "First picture sent to TFT",
    "session WARNING TFT shows our app but asks for no picture": "TFT did not request a picture",
    "carlinkit INFO dongle: connected": "Phone connected to dongle",
    "carlinkit INFO phone disconnected from the dongle": "Phone disconnected from dongle",
    "carlinkit WARNING dongle link failed:": "USB dongle link failed",
    "carplay WARNING no new CarPlay picture": "CarPlay picture stalled",
    "carplay INFO CarPlay picture is moving again": "CarPlay picture resumed",
    "thermal WARNING thermal: Pi is hot:": "High temperature",
    "thermal WARNING thermal: Pi cooled down": "Temperature recovered",
}


STAGES = {
    "connecting": "Connecting to TFT",
    "credentials": "Exchanging Bluetooth credentials",
    "wifi": "Joining bike Wi-Fi",
    "streaming": "TFT session started",
}


def classify(message, kernel):
    """Yield fixed event descriptions with their warning status."""
    if kernel:
        if re.match(r"^(?:hwmon hwmon[0-9]+: |raspberrypi-firmware soc:firmware: )?Under-?voltage detected!", message):
            yield "Low voltage detected", True
        return
    _, sep, text = message.partition("tftpush.")
    if not sep:
        return
    if match := re.fullmatch(r"auto INFO stage: (connecting|credentials|wifi|streaming)", text):
        yield STAGES[match[1]], False
    elif text.startswith("thermal WARNING thermal: now: "):
        if "under-voltage" in text:
            yield "Low voltage detected", True
        if "throttled" in text:
            yield "Pi throttling detected", True
    else:
        for prefix, label in MESSAGES.items():
            if text.startswith(prefix):
                yield label, " INFO " not in prefix and "cooled down" not in prefix
                return


def summarize(lines, current):
    """Group newest-first records by boot. Clock sync can move wall time mid-ride."""
    boots = {}
    for line in lines:
        try:
            entry = json.loads(line)
            boot = entry["_BOOT_ID"]
            message = entry["MESSAGE"]
            at = int(entry["__MONOTONIC_TIMESTAMP"]) // 1_000_000
            stamp = int(entry["__REALTIME_TIMESTAMP"]) // 1_000_000
            if (not re.fullmatch("[0-9a-f]{32}", boot) or not isinstance(message, str)
                    or not 0 <= at <= 10**9 or not 0 <= stamp <= 10**10):
                continue
        except (ValueError, TypeError, KeyError, OverflowError):
            continue
        for label, warning in classify(message, entry.get("_TRANSPORT") == "kernel"):
            if boot not in boots:
                if len(boots) == KEEP:
                    break
                boots[boot] = dict(current=boot == current, date=max(0, stamp - at),
                                   first=None, warnings=0,
                                   attempts=0, total=0, events=[])
            ride = boots[boot]
            if label == "First picture sent to TFT":
                ride["first"] = at if ride["first"] is None else min(ride["first"], at)
            if label == STAGES["connecting"]:
                ride["attempts"] += 1
            ride["warnings"] += int(warning)
            ride["total"] += 1
            if len(ride["events"]) < LIMIT:
                ride["events"].append(dict(at=at, label=label, warning=warning))
    for ride in boots.values():
        ride["events"].sort(key=lambda event: event["at"], reverse=True)
    return list(boots.values())


def snapshot(run):
    # Bound the input itself instead of searching the entire journal for rare
    # matches. Include high-priority kernel records for short supply dips.
    try:
        current = BOOT.read_text().strip().replace("-", "")
        lines = run("journalctl", "-r", "-n", "1500", "--no-pager", "--quiet", "-o", "json",
                    "--output-fields=MESSAGE,_TRANSPORT", "_SYSTEMD_UNIT=tftpush.service",
                    "+", "_TRANSPORT=kernel", "PRIORITY=0", "PRIORITY=1", "PRIORITY=2",
                    "PRIORITY=3", "PRIORITY=4", timeout=2)
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return None
    return summarize(lines.splitlines(), current)
