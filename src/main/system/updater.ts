import { app, type BrowserWindow } from "electron";
import { UPDATE_REPO, type UpdateStatus } from "@shared/ipc";
import { log } from "./log";
import { isPortableRelease } from "./updater-check";

/** electron-updater and its dependencies are half the main bundle: loaded on the first update check, not at start. */
let updater: Promise<(typeof import("electron-updater"))["autoUpdater"]> | null = null;
const auto = () => (updater ??= import("electron-updater").then((m) => m.autoUpdater));
const EVERY = 6 * 3600 * 1000;

let status: UpdateStatus = { state: "idle" };
let send: (s: UpdateStatus) => void = () => {};
/** Resolves only after electron-updater is imported, configured, and its listeners are installed. */
let ready: Promise<void> = Promise.resolve();
const portable = () => isPortableRelease();

function setStatus(next: UpdateStatus) {
  status = next;
  send(status);
}

function failed(err: unknown) {
  const message = (err as Error)?.message ?? String(err);
  log("main", `update: ${message.split("\n")[0]}`);
  setStatus({ state: "error", message });
}

export function initUpdater(win: () => BrowserWindow | null, enabled: () => boolean) {
  send = (s) => {
    const w = win();
    if (w && !w.isDestroyed()) w.webContents.send("update:status", s);
  };
  if (!app.isPackaged) return;
  ready = auto().then((up) => {
    // Configure before any IPC or scheduled check can reach electron-updater.
    up.setFeedURL({ provider: "github", owner: UPDATE_REPO.owner, repo: UPDATE_REPO.repo });
    up.autoDownload = false;
    up.autoInstallOnAppQuit = true;
    up.on("checking-for-update", () => setStatus({ state: "checking" }));
    up.on("update-not-available", () => setStatus({ state: "none" }));
    up.on("update-available", (info) => setStatus({ state: "available", version: info.version, portable: portable() }));
    up.on("download-progress", (p) => {
      if (status.state === "available" || status.state === "downloading") setStatus({ state: "downloading", version: status.version, percent: Math.round(p.percent) });
    });
    up.on("update-downloaded", (info) => setStatus({ state: "ready", version: info.version }));
    up.on("error", failed);
    const tick = () => {
      if (enabled()) void check();
    };
    setTimeout(tick, 8000);
    setInterval(tick, EVERY);
  });
  // Report initialization failures, but keep the rejected promise so callers awaiting readiness do not proceed with an
  // updater that was never configured. Consumers also catch the rejection and return an error status.
  void ready.catch(failed);
}

export const updateStatus = () => status;

export async function check(): Promise<UpdateStatus> {
  if (!app.isPackaged) return { state: "none" };
  if (status.state === "downloading" || status.state === "ready") return status;
  try {
    await ready;
    await (await auto()).checkForUpdates();
  } catch (err) {
    failed(err);
  }
  return status;
}

export async function download() {
  if (status.state !== "available" || portable()) return;
  try {
    await ready;
    await (await auto()).downloadUpdate();
  } catch (err) {
    failed(err);
  }
}

export async function install(): Promise<boolean> {
  if (status.state !== "ready") return false;
  try {
    await ready;
    if (status.state !== "ready") return false;
    await (await auto()).quitAndInstall(false, true);
    return true;
  } catch (err) {
    failed(err);
    return false;
  }
}
