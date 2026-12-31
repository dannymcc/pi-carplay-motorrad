"use strict";
const form = document.querySelector("form");
const fieldset = form.querySelector("fieldset");
const saveButton = form.querySelector("button[type=submit]");
const reboot = document.querySelector("#reboot");
const shutdown = document.querySelector("#shutdown");
const notice = document.querySelector("#notice");
const refresh = document.querySelector("#refresh");
const events = document.querySelector("#events");
const pin = form.elements.TFT_PIN;
const pinNote = document.querySelector("#pin-note");
const bluetooth = document.querySelector("#bluetooth");
const display = document.querySelector("#display");
const art = form.elements.TFT_BACKGROUND;
const photo = document.querySelector("#photo");
const photoNote = document.querySelector("#photo-note");
const photoHelp = photoNote.textContent;
const ownPhoto = art.querySelector('[value="custom"]');
let pendingPhoto = "";
let hasPhoto = false;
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
  const edits = Object.fromEntries([...fields].filter(([key, value]) => original[key] !== value));
  if (pendingPhoto && art.value === "custom") edits.TFT_BACKGROUND = "custom";
  return edits;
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

const tabs = [...form.querySelectorAll('[role="tab"]')];
function selectTab(selected) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
  }
  if (!bluetooth.hidden) loadPairings();
  if (!display.hidden && original) showArt();
}
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", e => {
    const last = tabs.length - 1;
    const next = {ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1,
                  Home: 0, End: last}[e.key];
    if (!Number.isInteger(next)) return;
    e.preventDefault();
    tabs[next].focus();
    selectTab(tabs[next]);
  });
});

// Both the form and hand edits use one KEYMAP. Empty fields inherit the
// device defaults. A file-only command stays untouched until explicitly edited.
const bindings = document.querySelector("#bindings");
const pickerControl = document.querySelector("#control-picker");
const actions = {
  left: "Previous item", right: "Next item", select: "Select", back: "Back",
  home: "Home", siri: "Siri", up: "Nudge up", down: "Nudge down",
  playpause: "Play / pause", play: "Play", pause: "Pause", prev: "Previous track",
  next: "Next track", accept: "Answer call", reject: "Reject call", none: "No action"
};
const buttons = {UP: "Up", DOWN: "Down", LEFT: "Left", RIGHT: "Right", OK: "OK", BACK: "Back"};
const defaults = {"WHEEL+": "right", "WHEEL-": "left", UP: "right", DOWN: "left",
                  LEFT: "back", RIGHT: "select", OK: "select", BACK: "back"};
function binding(key, title) {
  const label = document.createElement("label");
  label.textContent = title;
  const field = document.createElement("select");
  field.name = "MAP_" + key;
  field.add(new Option(actions[defaults[key]] || "Default", ""));
  for (const [value, name] of Object.entries(actions)) {
    if (value !== defaults[key]) field.add(new Option(name, value));
  }
  label.append(field);
  bindings.append(label);
}
binding("WHEEL+", "Clockwise");
binding("WHEEL-", "Anticlockwise");
for (const [key, title] of Object.entries(buttons)) {
  pickerControl.add(new Option(title, key));
  binding(key, title + " · Tap");
  binding(key + "_LONG", title + " · Hold");
}
function showBindings() {
  const chosen = pickerControl.value;
  for (const field of bindings.querySelectorAll("select")) {
    const key = field.name.slice(4);
    field.parentElement.hidden = chosen === "WHEEL" ? !key.startsWith("WHEEL") : key !== chosen && key !== chosen + "_LONG";
  }
  document.querySelector("#hold-help").hidden = chosen === "WHEEL";
}
pickerControl.addEventListener("change", showBindings);
showBindings();
const control = key => form.elements["MAP_" + key];
const action = key => control(key).value || defaults[key];
const directions = [
  [document.querySelector("#reverse-wheel"), "WHEEL+", "WHEEL-"],
  [document.querySelector("#reverse-arrows"), "UP", "DOWN"]
];
for (const [toggle, plus, minus] of directions) {
  toggle.addEventListener("input", () => {
    control(plus).value = toggle.checked ? "left" : "";
    control(minus).value = toggle.checked ? "right" : "";
  });
}

function updateControls() {
  for (const [toggle, plus, minus] of directions) {
    toggle.checked = action(plus) === "left" && action(minus) === "right";
    toggle.indeterminate = !toggle.checked && !(action(plus) === "right" && action(minus) === "left");
  }
  for (const key of Object.keys(buttons)) {
    const tap = action(key);
    const hold = tap === "back" ? (key === "BACK" ? "home" : control("BACK_LONG").value || "home")
               : key === "OK" && tap === "select" ? "siri" : "";
    control(key + "_LONG").options[0].text = actions[hold] ? "Auto · " + actions[hold] : "Default";
  }
}
document.querySelector("#reset-controls").addEventListener("click", () => {
  for (const field of bindings.querySelectorAll("select")) field.value = "";
  bindings.dispatchEvent(new Event("input", {bubbles:true}));
});

function update() {
  updateControls();
  updatePin();
  const automatic = form.elements.CARPLAY_NIGHT.value === "auto";
  document.querySelector("#location").hidden = !automatic;
  form.elements.LOCATION.required = automatic;
  saveButton.disabled = Object.keys(changes()).length === 0;
  reboot.disabled = shutdown.disabled = !saveButton.disabled;
}

async function load() {
  try {
    const data = await request("/api");
    original = data.settings;
    document.querySelector("#phone-icons").hidden = !data.phoneIcons;
    form.elements.PHONE_ICONS.disabled = !data.phoneIcons;
    hasPhoto = Boolean(data.hasPhoto);
    ownPhoto.disabled = !hasPhoto;
    revision = data.revision;
    document.querySelector("#version").textContent = "v" + data.version;
    for (const [key, value] of Object.entries(original)) {
      const field = form.elements[key];
      if (field instanceof HTMLSelectElement && ![...field.options].some(o => o.value === value)) {
        if (bindings.contains(field)) {
          // Explicit file defaults and raw commands can be retained or cleared.
          const option = new Option(actions[value] || "Custom (file)", value);
          option.hidden = Boolean(actions[value]);
          field.add(option);
        } else {
          field.add(new Option(field === pin ? "Saved TFT" : "Custom (" + value + ")", value));
        }
      }
      field.value = value;
    }
    fieldset.disabled = false;
    update();
    if (!bluetooth.hidden) loadPairings();
    if (!display.hidden) showArt();
  } catch (error) {
    message("Could not load settings. Check your connection and reload.", "error");
  }
}

form.addEventListener("input", e => {
  if (e.target === pickerControl) return;
  if (e.target === pin) {
    form.elements.PAIRING.value = pin.value ? "off" : original.TFT_PIN ? "auto" : original.PAIRING;
  }
  update();
  message(saveButton.disabled ? "Settings apply on the next boot." : "Save your changes before rebooting.");
});
form.addEventListener("invalid", () => {
  const panel = form.querySelector("input:invalid,select:invalid")?.closest('[role="tabpanel"]');
  if (panel && panel.hidden) selectTab(document.getElementById(panel.getAttribute("aria-labelledby")));
}, true);
form.addEventListener("submit", async e => {
  e.preventDefault();
  const edits = changes();
  fieldset.disabled = true;
  message("Saving…");
  try {
    const upload = art.value === "custom" && pendingPhoto;
    const data = await request(upload ? "/photo" : "/api", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({revision, changes: edits, photo: upload || undefined})
    });
    revision = data.revision;
    Object.assign(original, edits);
    for (const option of bindings.querySelectorAll('option[value="custom"]')) {
      if (!option.selected) option.remove();
    }
    if (upload) hasPhoto = true;
    resetPhoto();
    if (!display.hidden) showArt();
    message("Saved. Reboot the Pi to apply your settings.", "saved");
  } catch (error) {
    message(error.message || "Could not save. Check home Wi-Fi and retry.", "error");
  } finally {
    fieldset.disabled = false;
    update();
  }
});

function powerDialog(button, action, suffix, success) {
  const dialog = document.querySelector("#" + action + "-dialog");
  button.addEventListener("click", () => dialog.showModal());
  document.querySelector("#cancel" + suffix).addEventListener("click", () => dialog.close());
  document.querySelector("#confirm" + suffix).addEventListener("click", async () => {
    dialog.close();
    if (fieldset.disabled || Object.keys(changes()).length) return;
    fieldset.disabled = true;
    message("Checking the bike connection…");
    try {
      await request("/" + action, {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({revision, confirm: action})
      });
      message(success, "saved");
    } catch (error) {
      if (error instanceof TypeError) {
        message("Connection lost. The request could not be confirmed. Check the Pi before removing power.", "error");
        return;
      }
      fieldset.disabled = false;
      message(error.message, "error");
    }
  });
}
powerDialog(reboot, "reboot", "", "Reboot requested. Reload this page when the Pi reconnects.");
powerDialog(shutdown, "shutdown", "-shutdown", "Shutdown requested. Wait for the Pi to halt before disconnecting power.");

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
  const links = document.createElement("dl");
  links.className = "ride-links";
  lines.push("", "Last recorded connection events");
  for (const name of ["TFT", "USB", "iPhone"]) {
    const event = ride.links?.[name];
    const term = document.createElement("dt");
    const value = document.createElement("dd");
    term.textContent = name;
    value.textContent = event ? elapsed(event.at) + " · " + event.label : "No event recorded";
    if (event?.warning) value.className = "warning";
    links.append(term, value);
    lines.push(name + "  " + value.textContent);
  }
  rideDetail.replaceChildren(summary, links);
  if (ride.last_warning) {
    const warning = document.createElement("p");
    warning.className = "warning";
    warning.textContent = "Last connection warning · " + elapsed(ride.last_warning.at) + " · " + ride.last_warning.label;
    lines.push(warning.textContent);
    rideDetail.append(warning);
  }
  const keys = document.createElement("details");
  const heading = document.createElement("summary");
  const count = ride.key_count || 0;
  heading.textContent = "Handlebar inputs (" + count + ")";
  keys.append(heading);
  lines.push("", heading.textContent);
  const help = document.createElement("p");
  help.textContent = count ? "Latest " + ride.keys.length + " events received from the TFT, before button mapping. Press and release are separate."
                           : "No inputs in these records. Some TFTs keep the wheel for volume.";
  keys.append(help);
  lines.push(help.textContent);
  if (count) {
    const inputs = document.createElement("ul");
    for (const key of ride.keys) {
      const item = document.createElement("li");
      const stamp = document.createElement("span");
      stamp.textContent = elapsed(key.at);
      const text = key.key + " · " + key.action.toLowerCase().replace("_", " ");
      item.append(stamp, text);
      inputs.append(item);
      lines.push(stamp.textContent + "  " + text);
    }
    keys.append(inputs);
  }
  rideDetail.append(keys, list);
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

function showArt() {
  const image = document.querySelector("#art-preview");
  const canvas = document.querySelector("#photo-preview");
  const custom = art.value === "custom";
  canvas.hidden = !(custom && pendingPhoto);
  image.hidden = !canvas.hidden || (custom && !hasPhoto);
  if (!image.hidden) image.src = "/preview/" + art.value;
  photoNote.textContent = custom && !pendingPhoto && !hasPhoto
    ? "Photo unavailable. Upload a replacement or choose another background." : photoHelp;
}

function resetPhoto() {
  pendingPhoto = "";
  photo.value = "";
  ownPhoto.disabled = !hasPhoto;
}

art.addEventListener("change", () => {
  if (art.value !== "custom") resetPhoto();
  showArt();
  update();
});

photo.addEventListener("change", async () => {
  const file = photo.files[0];
  if (!file) return;
  fieldset.disabled = true;
  let bitmap;
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) {
      throw Error("Choose a JPEG, PNG or WebP up to 20 MB.");
    }
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1920 / bitmap.width, 1080 / bitmap.height);
    const work = document.createElement("canvas");
    work.width = Math.round(bitmap.width * scale);
    work.height = Math.round(bitmap.height * scale);
    if (Math.min(work.width, work.height) < 32) throw Error("Choose a larger image.");
    work.getContext("2d").drawImage(bitmap, 0, 0, work.width, work.height);
    let jpeg;
    for (const quality of [.85, .7, .5]) {
      jpeg = work.toDataURL("image/jpeg", quality).split(",")[1];
      if (jpeg.length <= 699048) break;
    }
    if (jpeg.length > 699048) throw Error("Try a smaller photo.");
    const preview = document.querySelector("#photo-preview");
    const ctx = preview.getContext("2d");
    const crop = Math.max(preview.width / work.width, preview.height / work.height);
    const w = work.width * crop, h = work.height * crop;
    ctx.drawImage(work, (preview.width - w) / 2, (preview.height - h) / 2, w, h);
    ctx.fillStyle = "rgba(5,6,21,.3)";
    ctx.fillRect(0, 0, preview.width, preview.height);
    pendingPhoto = jpeg;
    ownPhoto.disabled = false;
    art.value = "custom";
    showArt();
    photoNote.textContent = "Preview ready. Disconnect the bike, then save to replace your photo. The Pi keeps one JPEG up to 512 KiB.";
    message("Save your changes before rebooting.");
  } catch (error) {
    photo.value = "";
    photoNote.textContent = error instanceof DOMException ? "Could not read this photo." : error.message;
  } finally {
    if (bitmap) bitmap.close();
    fieldset.disabled = false;
    update();
  }
});
