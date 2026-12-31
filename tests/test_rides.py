"""Read-only projection of journal records into safe ride events."""
import json
import subprocess
from unittest.mock import Mock

import pytest

from tftpush import rides

BOOT = "e" * 32
OLD = "d" * 32


def log(second, text, boot=BOOT, kernel=False, clock=1770000000):
    return json.dumps(dict(_BOOT_ID=boot, _TRANSPORT="kernel" if kernel else "stdout",
                           __MONOTONIC_TIMESTAMP=str(second * 1_000_000),
                           __REALTIME_TIMESTAMP=str((clock + second) * 1_000_000),
                           MESSAGE=text if kernel else "2026-01-10 14:01:32,000 tftpush." + text))


def test_ride_summary_uses_boot_time_and_never_exports_raw_text():
    raw = [log(90, "carplay INFO CarPlay picture is moving again"),
           log(75, "carplay WARNING no new CarPlay picture for 60 s: showing the frozen card"),
           log(60, "session INFO first frame sent", clock=1800000000),
           log(55, "auto INFO stage: streaming"),
           log(40, "auto INFO stage: connecting"),
           log(30, "auto WARNING session failed: password=secret AA:BB:CC:DD:EE:FF"),
           log(20, "auto INFO stage: connecting"),
           log(12, "auto INFO Bluetooth name 'private'"),
           log(10, "auto INFO pairing code 123456"),
           log(20, "hwmon hwmon2: Undervoltage detected!", OLD, True),
           log(10, "carlinkit INFO dongle: connected", OLD)]
    current, earlier = rides.summarize(raw, BOOT)
    assert current["current"] and not earlier["current"]
    assert earlier["date"] == 1770000000
    assert current["first"] == 60 and current["attempts"] == 2 and current["warnings"] == 2
    assert current["total"] == 8 and earlier["total"] == 2 and earlier["warnings"] == 1
    assert [event["at"] for event in current["events"]] == [90, 75, 60, 55, 40, 30, 20, 12]
    assert earlier["events"][0]["label"] == "Low voltage detected"
    assert not any(k in json.dumps([current, earlier]) for k in [BOOT, OLD, "private", "secret", "123456", "AA:BB"])


@pytest.mark.parametrize("msg,warnings", [
    ("thermal WARNING thermal: now: under-voltage, throttled", 2),
    ("thermal WARNING thermal: Pi is hot: 81.0 C", 1),
    ("thermal WARNING thermal: Pi cooled down to 60.0 C", 0),
    ("carlinkit WARNING dongle link failed: private", 1),
    ("carlinkit INFO phone disconnected from the dongle", 0),
    ("auto WARNING Bluetooth startup: private", 1),
    ("auto INFO session ended; starting over", 0),
    ("session WARNING TFT shows our app but asks for no picture", 1),
])
def test_status_events(msg, warnings):
    result = rides.summarize([log(5, msg)], BOOT)
    assert result[0]["warnings"] == warnings


def test_ride_limits_and_missing_records():
    raw = [log(n, "auto WARNING session failed: private", f"{boot:032x}")
           for boot in range(15) for n in range(99, -1, -1)]
    data = rides.summarize(raw, BOOT)
    assert len(data) == 10 and all(len(r["events"]) == 60 for r in data)
    assert data[0]["events"][-1]["at"] == 40 and data[0]["warnings"] == 100
    assert rides.summarize(["", "null", "{", "{}", log(2, "unrelated"), log(-1, "auto INFO stage: wifi"),
                            log(3, "auto INFO stage: wifi", "bad"), log(1, "Under-voltage detected!")], BOOT) == []


def test_bounded_journal_request_and_failure(monkeypatch, tmp_path):
    boot = tmp_path / "boot"
    boot.write_text(BOOT)
    monkeypatch.setattr(rides, "BOOT", boot)
    run = Mock(return_value=log(12, "auto INFO stage: credentials"))
    assert rides.snapshot(run)[0]["current"]
    assert run.call_args.args[:4] == ("journalctl", "-r", "-n", "1500")
    assert run.call_args.kwargs == {"timeout": 2}
    assert "--follow" not in run.call_args.args and "-b" not in run.call_args.args
    run.side_effect = subprocess.TimeoutExpired("journalctl", 2)
    assert rides.snapshot(run) is None
