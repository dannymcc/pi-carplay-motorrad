"""Read-only health probes against fake kernel files and a simulated service journal."""
import json
import subprocess
from unittest.mock import Mock

import pytest

from tftpush import web_health as health

INVOCATION = "c" * 32
UNIT = f"ActiveState=active\nInvocationID={INVOCATION}\nNRestarts=1\n"


def journal(*messages):
    return "\n".join(json.dumps({"MESSAGE": "2026-12-01 12:00:00,123 tftpush." + msg}) for msg in messages)


@pytest.fixture
def pi(tmp_path, monkeypatch):
    monkeypatch.setattr(health, "BUILD", tmp_path / "BUILD")
    monkeypatch.setattr(health, "USB", tmp_path / "usb")
    monkeypatch.setattr(health.thermal, "THROTTLED_PATH", tmp_path / "voltage")
    monkeypatch.setattr(health.thermal, "read_temp", lambda: 48.5)
    monkeypatch.setattr(health.daynight, "clock_synced", lambda: True)
    health.BUILD.write_text("source  v2.0.0-14-gabc1234\nbase  private\n")
    device = health.USB / "1-1"
    device.mkdir(parents=True)
    (device / "idVendor").write_text("1314\n")
    (device / "idProduct").write_text("1521\n")
    return device


def test_connected_snapshot_never_exports_identifiers_or_raw_logs(pi):
    logs = journal("auto INFO stage: connecting", "carlinkit INFO dongle: waiting",
                   "carlinkit INFO phone connected to the dongle: private",
                   "carlinkit INFO dongle: connected", "auto INFO stage: streaming",
                   "auto WARNING PIN 123456", "auto INFO Private SSID")
    run = Mock(side_effect=[UNIT, logs, "b true\nb false\nb true\n"])
    d = health.snapshot(run)
    assert d["phone"] == "Connected" and d["tft"] == "Streaming" and d["dongle"] is True
    assert d["service"] == "Running" and d["restarts"] == 1 and d["bluetooth"] == "Powered on"
    assert d["build"] == "abc1234" and d["temperature"] == 48.5 and d["synced"]
    assert d["uptime"] >= 0 and d["power"] is None
    assert not any(x in json.dumps(d).lower() for x in ["private", "123456", INVOCATION, "ssid"])
    unit, log, bt = run.call_args_list
    assert unit.args[:3] == ("systemctl", "show", "tftpush.service")
    assert "_SYSTEMD_INVOCATION_ID=" + INVOCATION in log.args and "-b" in log.args
    assert bt.args[:3] == ("busctl", "--auto-start=no", "get-property")
    assert all(call.kwargs["timeout"] <= 2 for call in run.call_args_list)


@pytest.mark.parametrize("status", ["inactive", "failed", "activating", "invalid"])
def test_stopped_or_unknown_service_cannot_reuse_a_previous_connection(pi, status):
    run = Mock(side_effect=[UNIT.replace("=active", "=" + status), "b false\nb false\nb true"])
    d = health.snapshot(run)
    assert d["phone"] is d["tft"] is None
    assert d["bluetooth"] == "Off" and d["service"] != "Running"
    assert not any(call.args[0] == "journalctl" for call in run.call_args_list)


def test_unplug_and_failed_session_replace_earlier_states(pi):
    logs = journal("auto INFO stage: streaming", "carlinkit INFO dongle: connected",
                   "auto WARNING session failed: unavailable", "carlinkit INFO dongle: waiting")
    assert health.links(Mock(return_value=logs), INVOCATION) == ("Waiting", "Disconnected")
    (pi / "idProduct").write_text("0000")
    run = Mock(side_effect=[UNIT, journal("carlinkit INFO dongle: connected"), "b true\nb true\nb true"])
    d = health.snapshot(run)
    assert d["dongle"] is False and d["phone"] == "No dongle"
    assert d["bluetooth"] == "Ready to pair"


@pytest.mark.parametrize("bits,expected", [("0x0", "Normal"), ("0x10000", "Low earlier"),
                                           ("0x10001", "Low voltage"), ("invalid", None)])
def test_power_status_distinguishes_history(pi, bits, expected):
    health.thermal.THROTTLED_PATH.write_text(bits)
    assert health.snapshot(Mock(return_value=""))["power"] == expected


def test_unavailable_readings_are_not_reported_as_healthy(pi, monkeypatch):
    (pi / "idVendor").unlink()
    health.BUILD.write_text("source  invalid-private-name")
    monkeypatch.setattr(health.thermal, "read_temp", lambda: None)
    monkeypatch.setattr(health.daynight, "clock_synced", lambda: False)
    run = Mock(side_effect=[OSError(), subprocess.TimeoutExpired("busctl", 1)])
    d = health.snapshot(run)
    assert all(d[k] is None for k in ("dongle", "service", "phone", "bluetooth", "temperature",
                                     "power", "build", "restarts", "tft"))
    assert not d["synced"]


def test_invalid_invocation_never_reads_other_journal_entries():
    run = Mock(return_value='bad\n{}\n{"MESSAGE":[1]}')
    assert health.links(run, "not-an-id") == (None, None)
    run.assert_not_called()
    assert health.links(run, INVOCATION) == (None, None)
