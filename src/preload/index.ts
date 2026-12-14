import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import { EVENT_CHANNELS, INVOKE_CHANNELS, type EventMap, type SkyBridge } from "@shared/ipc";

const invokable = new Set<string>(INVOKE_CHANNELS);
invokable.delete("local:addPaths"); // Paths may only come from real File objects resolved inside preload.
const events = new Set<string>(EVENT_CHANNELS);

const bridge: SkyBridge = {
  platform: process.platform,
  invoke(channel, ...args) {
    if (!invokable.has(channel)) return Promise.reject(new Error(`blocked channel ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  addDroppedFiles(files) {
    const paths = files.slice(0, 5000).map((file) => webUtils.getPathForFile(file)).filter(Boolean);
    return ipcRenderer.invoke("local:addPaths", paths);
  },
  on(channel, listener) {
    if (!events.has(channel)) throw new Error(`blocked channel ${channel}`);
    const wrapped = (_e: IpcRendererEvent, payload: EventMap[typeof channel]) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
};

contextBridge.exposeInMainWorld("sky", bridge);
