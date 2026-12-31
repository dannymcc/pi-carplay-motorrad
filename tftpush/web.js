"use strict";
const form = document.querySelector("form");
const fieldset = form.querySelector("fieldset");
const saveButton = form.querySelector("button");
const reboot = document.querySelector("#reboot");
const dialog = document.querySelector("#reboot-dialog");
const notice = document.querySelector("#notice");
const refresh = document.querySelector("#refresh");
const events = document.querySelector("#events");
const pin = form.elements.TFT_PIN;
const pinNote = document.querySelector("#pin-note");
const bluetooth = pin.closest("details");
let original, revision;
let checking = false;
let pairingError = false;

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

function message(text, state = "") {
  notice.className = state;
  notice.textContent = text;
}

function changes() {
  const fields = new FormData(form);
  // The mode is locked while a pin is selected, so FormData omits it.
  fields.set("PAIRING", form.elements.PAIRING.value);
  fields.set("TFT_PIN", pin.value);
  fields.set("PAIRING_WINDOW", form.elements.PAIRING_WINDOW.value);
  return Object.fromEntries([...fields].filter(([key, value]) => original[key] !== value));
}

function updatePin() {
  const removing = !pin.value && original.TFT_PIN;
  form.elements.PAIRING.disabled = Boolean(pin.value || removing);
  form.elements.PAIRING_WINDOW.disabled = Boolean(pin.value);
  pin.disabled = pin.options.length === 1;
  if (checking) pinNote.textContent = "Checking existing pairings…";
  else if (removing) pinNote.textContent = "Saving will restore automatic pairing on the next boot.";
  else if (pairingError) pinNote.textContent = "Pairings unavailable. Reopen Bluetooth to try again.";
  else if (pin.value) pinNote.textContent = "Only this TFT will be used after reboot. Choose No pin to allow automatic pairing.";
  else if (pin.disabled) pinNote.textContent = "Pair your bike first, then reopen Bluetooth to see it here.";
  else pinNote.textContent = "Choose your bike by the last four characters of its Bluetooth address. Pinning turns off new pairings after reboot.";
}

async function loadPairings() {
  if (!original || checking) return;
  checking = true;
  updatePin();
  try {
    const {tfts} = await request("/pairings");
    const selected = pin.value;
    pin.replaceChildren(new Option("No pin", ""));
    for (const tft of tfts) pin.add(new Option("TFT · " + tft.suffix, tft.id));
    if (selected && !tfts.some(tft => tft.id === selected)) {
      pin.add(new Option(selected === original.TFT_PIN ? "Saved TFT (unavailable)" : "TFT no longer paired", selected));
    }
    pin.value = selected;
    pairingError = false;
  } catch {
    pairingError = true;
  } finally {
    checking = false;
    updatePin();
  }
}

for (const section of form.querySelectorAll("details")) {
  section.addEventListener("toggle", () => {
    if (!section.open) return;
    // Older browsers lack support for exclusive details groups.
    for (const other of form.querySelectorAll("details[open]")) {
      if (other !== section) other.open = false;
    }
    if (section === bluetooth) loadPairings();
  });
}

function update() {
  updatePin();
  const automatic = form.elements.CARPLAY_NIGHT.value === "auto";
  document.querySelector("#location").hidden = !automatic;
  form.elements.LOCATION.required = automatic;
  saveButton.disabled = Object.keys(changes()).length === 0;
  reboot.disabled = !saveButton.disabled;
}

async function load() {
  try {
    const data = await request("/api");
    original = data.settings;
    revision = data.revision;
    document.querySelector("#version").textContent = "v" + data.version;
    for (const [key, value] of Object.entries(original)) {
      const field = form.elements[key];
      if (field instanceof HTMLSelectElement && ![...field.options].some(o => o.value === value)) {
        field.add(new Option(field === pin ? "Saved TFT" : "Custom (" + value + ")", value));
      }
      field.value = value;
    }
    fieldset.disabled = false;
    update();
    if (bluetooth.open) loadPairings();
  } catch (error) {
    message("Could not load settings. Check your connection and reload.", "error");
  }
}

form.addEventListener("input", e => {
  if (e.target === pin) {
    form.elements.PAIRING.value = pin.value ? "off" : original.TFT_PIN ? "auto" : original.PAIRING;
  }
  update();
  message(saveButton.disabled ? "Settings apply on the next boot." : "Save your changes before rebooting.");
});
form.addEventListener("invalid", e => {
  const section = e.target.closest("details");
  if (section) section.open = true;
}, true);
form.addEventListener("submit", async e => {
  e.preventDefault();
  const edits = changes();
  fieldset.disabled = true;
  message("Saving…");
  try {
    const data = await request("/api", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({revision, changes: edits})
    });
    revision = data.revision;
    Object.assign(original, edits);
    message("Saved. Reboot the Pi to apply your settings.", "saved");
  } catch (error) {
    message(error.message || "Could not save. Check home Wi-Fi and retry.", "error");
  } finally {
    fieldset.disabled = false;
    update();
  }
});

reboot.addEventListener("click", () => dialog.showModal());
document.querySelector("#cancel").addEventListener("click", () => dialog.close());
document.querySelector("#confirm").addEventListener("click", async () => {
  dialog.close();
  if (fieldset.disabled || Object.keys(changes()).length) return;
  fieldset.disabled = true;
  message("Checking the bike connection…");
  try {
    await request("/reboot", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({revision, confirm: "reboot"})
    });
    message("Reboot requested. Reload this page when the Pi reconnects.", "saved");
  } catch (error) {
    if (error instanceof TypeError) {
      message("Connection lost. Wait for the Pi to reconnect, then reload.", "error");
      return;
    }
    fieldset.disabled = false;
    message(error.message, "error");
  }
});

const clockDialog = document.querySelector("#clock-dialog");
const confirmTime = document.querySelector("#confirm-time");
const clockFormat = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "medium"});
let clockRequest;

document.querySelector("#sync-time").addEventListener("click", async () => {
  const piTime = document.querySelector("#pi-time");
  const browserTime = document.querySelector("#browser-time");
  document.querySelector("#zone").textContent = clockFormat.resolvedOptions().timeZone;
  confirmTime.disabled = true;
  piTime.textContent = "Checking…";
  browserTime.textContent = clockFormat.format(Date.now());
  clockDialog.showModal();
  clockRequest = new AbortController();
  const {signal} = clockRequest;
  try {
    const {unix_ms} = await request("/clock", {signal});
    if (signal.aborted || !clockDialog.open) return;
    const received = performance.now();
    function tick() {
      piTime.textContent = clockFormat.format(unix_ms + performance.now() - received);
      browserTime.textContent = clockFormat.format(Date.now());
    }
    tick();
    const clockTick = setInterval(tick, 1000);
    signal.addEventListener("abort", () => clearInterval(clockTick), {once: true});
    confirmTime.disabled = false;
  } catch {
    if (!signal.aborted) piTime.textContent = "Unavailable. Close and try again.";
  }
});
document.querySelector("#cancel-time").addEventListener("click", () => clockDialog.close());
clockDialog.addEventListener("close", () => clockRequest.abort());
confirmTime.addEventListener("click", async () => {
  if (!clockDialog.open || confirmTime.disabled || fieldset.disabled) return;
  clockDialog.close();
  fieldset.disabled = true;
  message("Checking the bike connection…");
  try {
    const {unix_ms} = await request("/clock", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({revision, confirm: "sync-time", unix_ms: Date.now()})
    });
    message("Pi clock synced to " + clockFormat.format(unix_ms) + ".", "saved");
  } catch (error) {
    message(error.message || "Could not sync the clock. Check home Wi-Fi and retry.", "error");
  } finally {
    fieldset.disabled = false;
    update();
  }
});

async function loadErrors() {
  refresh.disabled = true;
  try {
    const {events: entries} = await request("/errors");
    if (!entries) throw Error();
    events.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "No recent errors or warnings";
      events.append(empty);
    }
    for (const entry of entries) {
      const row = document.createElement("article");
      row.className = entry.level.toLowerCase();
      const time = document.createElement("time");
      time.dateTime = entry.time;
      time.textContent = new Date(entry.time).toLocaleString(undefined, {day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"});
      time.title = new Date(entry.time).toLocaleString();
      const level = document.createElement("b");
      level.textContent = entry.level;
      const text = document.createElement("p");
      text.textContent = entry.message;
      row.append(time, level, text);
      events.append(row);
    }
  } catch {
    events.textContent = "Logs unavailable. Check home Wi-Fi and try refreshing.";
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", loadErrors);
load();
loadErrors();

const health = document.querySelector("#health");
const healthNote = document.querySelector("#health-note");
const refreshHealth = document.querySelector("#refresh-health");
const download = document.querySelector("#download");
const restarts = document.querySelector("#restarts");
let report;

function uptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  return days ? days + "d " + hours + "h" : hours ? hours + "h " + minutes + "m" : minutes + "m";
}

function readings(data) {
  const temp = data.temperature;
  return [
    ["CarPlay service", data.service, data.service === "Running" ? "ok" : data.service === "Starting" ? "warn" : "bad"],
    ["Bluetooth", data.bluetooth, data.bluetooth === "Off" ? "warn" : "ok"],
    ["Carlinkit USB", data.dongle == null ? null : data.dongle ? "Detected" : "Not detected", data.dongle ? "ok" : "idle"],
    ["iPhone link", data.phone, data.phone === "Connected" ? "ok" : "idle"],
    ["TFT session", data.tft, data.tft === "Streaming" ? "ok" : "idle"],
    ["Network time", data.synced ? "Synced" : "Not synced", data.synced ? "ok" : "warn"],
    ["CPU temperature", temp == null ? null : temp.toFixed(1) + " °C", temp >= 75 ? "warn" : "ok"],
    ["Power supply", data.power, data.power === "Normal" ? "ok" : data.power === "Low earlier" ? "warn" : "bad"],
    ["Uptime", uptime(data.uptime)],
    ["Build", data.build],
  ];
}

async function loadHealth() {
  refreshHealth.disabled = download.disabled = true;
  healthNote.textContent = "Checking the Pi…";
  try {
    const data = await request("/health");
    const rows = readings(data);
    const checked = new Date();
    health.replaceChildren();
    for (const [label, value, tone] of rows) {
      const cell = document.createElement("div");
      const key = document.createElement("dt");
      const reading = document.createElement("dd");
      key.textContent = label;
      reading.textContent = value ?? "Unknown";
      if (tone) reading.dataset.tone = value == null ? "idle" : tone;
      cell.append(key, reading);
      health.append(cell);
    }
    const time = checked.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
    healthNote.textContent = "Checked " + time + " · iPhone and TFT show last reported states.";
    restarts.textContent = data.restarts == null ? "" : data.restarts + (data.restarts === 1 ? " service restart" : " service restarts");
    // Export only the displayed readings, never settings, identifiers or raw journal text.
    report = ["Pi CarPlay v" + data.version, checked.toISOString(),
              ...rows.map(([name, value]) => name + "  " + (value ?? "Unknown")), restarts.textContent,
              "iPhone and TFT show the last reported states from this service run."].join("\n");
    download.disabled = false;
  } catch {
    health.replaceChildren();
    restarts.textContent = "";
    healthNote.textContent = "Device health unavailable. Check home Wi-Fi and refresh.";
  } finally {
    refreshHealth.disabled = false;
  }
}

function downloadText(report, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([report], {type: "text/plain;charset=utf-8"}));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
download.addEventListener("click", () => downloadText(report, "pi-carplay-health.txt"));
refreshHealth.addEventListener("click", loadHealth);
loadHealth();

const rides = document.querySelector("#rides");
const picker = document.querySelector("#ride-picker");
const rideNote = document.querySelector("#ride-note");
const rideDetail = document.querySelector("#ride-detail");
const refreshRides = document.querySelector("#refresh-rides");
const exportRide = document.querySelector("#export-ride");
let historyRows = [];
let rideReport = "";

function elapsed(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}

function showRide() {
  const ride = historyRows[picker.selectedIndex];
  const summary = document.createElement("p");
  const first = ride.first == null ? "No TFT picture recorded" : "First logged picture at " + elapsed(ride.first);
  summary.textContent = [first, "Connection attempts " + ride.attempts, "Warnings " + ride.warnings].join(" · ");
  const list = document.createElement("ol");
  const lines = ["Pi CarPlay · " + picker.selectedOptions[0].text, summary.textContent,
                 "Latest " + ride.events.length + " of " + ride.total + " events, elapsed since power-on"];
  for (const event of ride.events) {
    const item = document.createElement("li");
    if (event.warning) item.className = "warning";
    const stamp = document.createElement("span");
    stamp.textContent = elapsed(event.at);
    item.append(stamp, event.label);
    list.append(item);
    lines.push(stamp.textContent + (event.warning ? "  Warning  " : "  ") + event.label);
  }
  rideNote.textContent = "One entry per boot. Dates use the Pi clock. " + lines[2] + ".";
  rideDetail.replaceChildren(summary, list);
  rideReport = lines.join("\n");
  exportRide.disabled = false;
}

async function loadRides() {
  if (refreshRides.disabled) return;
  const selected = picker.selectedIndex;
  picker.disabled = refreshRides.disabled = exportRide.disabled = true;
  rideNote.textContent = "Checking ride history…";
  rideDetail.replaceChildren();
  picker.replaceChildren();
  try {
    historyRows = (await request("/rides")).rides;
    if (!historyRows.length) {
      rideNote.textContent = "No ride events found in the recent journal.";
      return;
    }
    historyRows.forEach((ride, index) => {
      const number = index + (historyRows[0].current ? 0 : 1);
      const name = ride.current ? "Current boot" : "Earlier boot " + number;
      const date = ride.date ? new Date(ride.date * 1000).toLocaleString(undefined,
        {day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"}) : "Clock unsynced";
      picker.add(new Option(name + " · " + date, index));
    });
    picker.selectedIndex = selected >= 0 && selected < historyRows.length ? selected : 0;
    picker.disabled = false;
    showRide();
  } catch {
    rideNote.textContent = "Ride history unavailable. Refresh to try again.";
  } finally {
    refreshRides.disabled = false;
  }
}

rides.addEventListener("toggle", () => { if (rides.open) loadRides(); });
picker.addEventListener("change", showRide);
refreshRides.addEventListener("click", loadRides);
exportRide.addEventListener("click", () => downloadText(rideReport, "pi-carplay-ride.txt"));
