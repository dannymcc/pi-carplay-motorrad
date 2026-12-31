"use strict";
const form = document.querySelector("form");
const fieldset = form.querySelector("fieldset");
const saveButton = form.querySelector("button");
const reboot = document.querySelector("#reboot");
const dialog = document.querySelector("#reboot-dialog");
const notice = document.querySelector("#notice");
const refresh = document.querySelector("#refresh");
const events = document.querySelector("#events");
let original, revision;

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
  return Object.fromEntries([...new FormData(form)].filter(([key, value]) => original[key] !== value));
}

function update() {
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
        field.add(new Option("Custom (" + value + ")", value));
      }
      field.value = value;
    }
    fieldset.disabled = false;
    update();
  } catch (error) {
    message("Could not load settings. Check your connection and reload.", "error");
  }
}

form.addEventListener("input", () => {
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
