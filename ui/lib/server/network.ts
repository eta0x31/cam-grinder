import { execFile } from "node:child_process";
import os from "node:os";

/**
 * Network status + Wi-Fi setup through NetworkManager's `nmcli` (the Pi runs
 * NetworkManager). Commands are run with execFile — never through a shell — so
 * SSIDs and passwords cannot inject anything.
 *
 * The kiosk service user needs polkit permission for NetworkManager actions
 * (scan, connect); deploy/setup.sh installs that rule.
 *
 * In development without nmcli (e.g. on a Mac) an in-memory mock is used so
 * the settings screen can be exercised; force it with CAM_GRINDER_MOCK_NETWORK.
 */

export type LinkType = "ethernet" | "wifi";

export interface NetDevice {
  device: string;
  type: LinkType;
  /** NetworkManager state, e.g. "connected", "disconnected", "unavailable". */
  state: string;
  connected: boolean;
  /** Connection (profile) name; for Wi-Fi usually the SSID. */
  connection: string | null;
  ipv4: string[];
  ipv6: string[];
  gateway: string | null;
  mac: string | null;
  /** Wi-Fi only: SSID and signal (0–100) of the active network. */
  ssid?: string | null;
  signal?: number | null;
}

export interface NetworkStatus {
  hostname: string;
  /** False when nmcli is not available — nothing can be configured. */
  available: boolean;
  /** True when the dev mock is answering. */
  mock: boolean;
  devices: NetDevice[];
}

export interface WifiNetwork {
  ssid: string;
  signal: number;
  /** e.g. "WPA2 WPA3"; empty = open network. */
  security: string;
  inUse: boolean;
  /** A saved NetworkManager profile exists (connects without a password). */
  saved: boolean;
}

export class NetworkError extends Error {}

// --- nmcli plumbing --------------------------------------------------------

function nmcli(args: string[], timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "nmcli",
      args,
      { timeout: timeoutMs, env: { ...process.env, LC_ALL: "C" } },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException;
          if (e.code === "ENOENT") return reject(e);
          const msg = (stderr || stdout || e.message)
            .trim()
            .replace(/^Error:\s*/i, "");
          return reject(new NetworkError(friendlyError(msg, (err as { killed?: boolean }).killed)));
        }
        resolve(stdout);
      },
    );
  });
}

/**
 * Map NetworkManager's raw error text to a short English message the operator
 * can act on. NetworkManager's daemon localizes its messages with the system
 * locale (deploy/setup.sh pins it to English); anything unknown is passed through.
 */
function friendlyError(raw: string, timedOut = false): string {
  const m = raw.toLowerCase();
  if (timedOut || m.includes("timeout") || m.includes("timed out")) {
    return "Timed out while connecting. Check the password and signal, then try again.";
  }
  if (m.includes("secrets were required") || m.includes("no secrets") || m.includes("4-way handshake")) {
    return "Wrong password, or the network rejected the connection.";
  }
  if (m.includes("no network with ssid")) {
    return "Network not found. Rescan and try again.";
  }
  if (m.includes("not authorized") || m.includes("insufficient privileges")) {
    return "Not allowed to change the network (polkit rule missing — re-run install.sh).";
  }
  if (m.includes("key-mgmt")) {
    return "The saved settings for this network are invalid. Forget the network and connect again.";
  }
  return raw;
}

/** Split one line of `nmcli -t` output: fields are ':'-separated, '\' escapes. */
export function splitTerse(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      cur += line[++i];
    } else if (ch === ":") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

const mockActive = (): boolean =>
  !!process.env.CAM_GRINDER_MOCK_NETWORK || mockFallback;
let mockFallback = false;

/** Run `fn`; if nmcli is missing in development, switch to the mock. */
async function withNmcli<T>(fn: () => Promise<T>, mock: () => T): Promise<T> {
  if (mockActive()) return mock();
  try {
    return await fn();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      if (process.env.NODE_ENV !== "production") {
        mockFallback = true;
        return mock();
      }
      throw new NetworkError("nmcli (NetworkManager) is not installed");
    }
    throw err;
  }
}

async function wifiDevice(): Promise<string> {
  const out = await nmcli(["-t", "-f", "DEVICE,TYPE", "device", "status"]);
  for (const line of out.split("\n")) {
    const [dev, type] = splitTerse(line);
    if (type === "wifi") return dev;
  }
  throw new NetworkError("No Wi-Fi adapter found");
}

// --- Public API ------------------------------------------------------------

export async function getStatus(): Promise<NetworkStatus> {
  return withNmcli<NetworkStatus>(
    async () => {
      const out = await nmcli([
        "-t",
        "-f",
        "DEVICE,TYPE,STATE,CONNECTION",
        "device",
        "status",
      ]);
      const devices: NetDevice[] = [];
      for (const line of out.split("\n")) {
        if (!line) continue;
        const [device, type, state, connection] = splitTerse(line);
        if (type !== "ethernet" && type !== "wifi") continue;
        const connected = state === "connected";
        const d: NetDevice = {
          device,
          type,
          state,
          connected,
          connection: connection || null,
          ipv4: [],
          ipv6: [],
          gateway: null,
          mac: null,
        };
        const show = await nmcli([
          "-t",
          "-f",
          "GENERAL.HWADDR,IP4.ADDRESS,IP4.GATEWAY,IP6.ADDRESS",
          "device",
          "show",
          device,
        ]);
        for (const l of show.split("\n")) {
          const i = l.indexOf(":");
          if (i < 0) continue;
          const key = l.slice(0, i);
          const val = l.slice(i + 1).replace(/\\:/g, ":").trim();
          if (!val || val === "--") continue;
          if (key.startsWith("IP4.ADDRESS")) d.ipv4.push(val);
          else if (key.startsWith("IP6.ADDRESS")) d.ipv6.push(val);
          else if (key === "IP4.GATEWAY") d.gateway = val;
          else if (key === "GENERAL.HWADDR") d.mac = val;
        }
        if (type === "wifi") {
          d.ssid = null;
          d.signal = null;
          if (connected) {
            const active = (await scanRaw(false, device)).find((n) => n.inUse);
            if (active) {
              d.ssid = active.ssid;
              d.signal = active.signal;
            }
          }
        }
        devices.push(d);
      }
      return { hostname: os.hostname(), available: true, mock: false, devices };
    },
    () => ({
      hostname: os.hostname(),
      available: true,
      mock: true,
      devices: mockDevices(),
    }),
  );
}

async function scanRaw(rescan: boolean, dev?: string): Promise<WifiNetwork[]> {
  const device = dev ?? (await wifiDevice());
  const out = await nmcli(
    [
      "-t",
      "-f",
      "IN-USE,SSID,SIGNAL,SECURITY",
      "device",
      "wifi",
      "list",
      "ifname",
      device,
      "--rescan",
      rescan ? "yes" : "auto",
    ],
    25000,
  );
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [inUse, ssid, signal, security] = splitTerse(line);
      return {
        ssid,
        signal: Number.parseInt(signal, 10) || 0,
        security: security === "--" ? "" : security,
        inUse: inUse.trim() === "*",
        saved: false,
      };
    });
}

/** Saved Wi-Fi profiles: SSID -> profile UUIDs. */
async function savedProfiles(): Promise<Map<string, string[]>> {
  const out = await nmcli(["-t", "-f", "UUID,TYPE", "connection", "show"]);
  const map = new Map<string, string[]>();
  for (const line of out.split("\n")) {
    const [uuid, type] = splitTerse(line);
    if (type !== "802-11-wireless") continue;
    const raw = await nmcli([
      "-t",
      "-g",
      "802-11-wireless.ssid",
      "connection",
      "show",
      uuid,
    ]);
    const ssid = splitTerse(raw.replace(/\n$/, ""))[0];
    if (!ssid) continue;
    map.set(ssid, [...(map.get(ssid) ?? []), uuid]);
  }
  return map;
}

/** Visible networks, one entry per SSID (strongest), sorted by signal. */
export async function scanWifi(rescan: boolean): Promise<WifiNetwork[]> {
  const [list, saved] = await withNmcli(
    async () => Promise.all([scanRaw(rescan), savedProfiles()]),
    () => [mockNetworks(), new Map(mockSaved.map((s) => [s, ["mock"]]))] as const,
  );
  const best = new Map<string, WifiNetwork>();
  for (const n of list) {
    if (!n.ssid) continue; // hidden network
    const prev = best.get(n.ssid);
    if (!prev || n.inUse || (!prev.inUse && n.signal > prev.signal)) {
      best.set(n.ssid, {
        ...n,
        inUse: n.inUse || (prev?.inUse ?? false),
        saved: saved.has(n.ssid),
      });
    }
  }
  return [...best.values()].sort(
    (a, b) =>
      Number(b.inUse) - Number(a.inUse) ||
      Number(b.saved) - Number(a.saved) ||
      b.signal - a.signal,
  );
}

export async function connectWifi(
  ssid: string,
  password: string | undefined,
): Promise<void> {
  if (!ssid || ssid.length > 32) throw new NetworkError("Invalid SSID");
  if (password != null && (password.length < 8 || password.length > 63)) {
    throw new NetworkError("Wi-Fi password must be 8–63 characters");
  }
  await withNmcli(
    async () => {
      const dev = await wifiDevice();
      const uuids = (await savedProfiles()).get(ssid) ?? [];
      if (!password && uuids.length > 0) {
        // Saved network: bring the existing profile up with its stored secret.
        await nmcli(
          ["--wait", "30", "connection", "up", "uuid", uuids[0], "ifname", dev],
          40000,
        );
        return;
      }
      // New password (or open network): replace any saved profile instead of
      // updating it — `nmcli device wifi connect` cannot update an existing
      // WPA2/WPA3 profile ("802-11-wireless-security.key-mgmt: property is
      // missing").
      for (const uuid of uuids) {
        await nmcli(["connection", "delete", "uuid", uuid]);
      }
      const args = ["--wait", "30", "device", "wifi", "connect", ssid];
      if (password) args.push("password", password);
      args.push("ifname", dev);
      await nmcli(args, 40000);
    },
    () => {
      if (password === "wrongpass") {
        throw new NetworkError(
          friendlyError("Secrets were required, but not provided."),
        );
      }
      mockWifi = { ssid, signal: 74 };
      if (!mockSaved.includes(ssid)) mockSaved.push(ssid);
    },
  );
}

/** Delete every saved profile for `ssid` (disconnects it if active). */
export async function forgetWifi(ssid: string): Promise<void> {
  await withNmcli(
    async () => {
      const uuids = (await savedProfiles()).get(ssid) ?? [];
      for (const uuid of uuids) {
        await nmcli(["connection", "delete", "uuid", uuid]);
      }
    },
    () => {
      mockSaved = mockSaved.filter((s) => s !== ssid);
      if (mockWifi?.ssid === ssid) mockWifi = null;
    },
  );
}

export async function disconnectWifi(): Promise<void> {
  await withNmcli(
    async () => {
      await nmcli(["device", "disconnect", await wifiDevice()]);
    },
    () => {
      mockWifi = null;
    },
  );
}

// --- Dev mock --------------------------------------------------------------

let mockWifi: { ssid: string; signal: number } | null = null;
let mockSaved: string[] = [];

function mockDevices(): NetDevice[] {
  return [
    {
      device: "eth0",
      type: "ethernet",
      state: "connected",
      connected: true,
      connection: "Wired connection 1",
      ipv4: ["192.168.1.50/24"],
      ipv6: ["fe80::1234:5678:9abc:def0/64"],
      gateway: "192.168.1.1",
      mac: "02:00:00:00:00:01",
    },
    {
      device: "wlan0",
      type: "wifi",
      state: mockWifi ? "connected" : "disconnected",
      connected: !!mockWifi,
      connection: mockWifi?.ssid ?? null,
      ipv4: mockWifi ? ["192.168.1.51/24"] : [],
      ipv6: [],
      gateway: mockWifi ? "192.168.1.1" : null,
      mac: "02:00:00:00:00:02",
      ssid: mockWifi?.ssid ?? null,
      signal: mockWifi?.signal ?? null,
    },
  ];
}

function mockNetworks(): WifiNetwork[] {
  const nets = [
    { ssid: "Workshop", signal: 81, security: "WPA2" },
    { ssid: "Workshop-Guest", signal: 64, security: "" },
    { ssid: "Office 5G", signal: 47, security: "WPA2 WPA3" },
    { ssid: "Neighbour", signal: 22, security: "WPA1 WPA2" },
  ];
  return nets.map((n) => ({
    ...n,
    inUse: mockWifi?.ssid === n.ssid,
    saved: false,
  }));
}
