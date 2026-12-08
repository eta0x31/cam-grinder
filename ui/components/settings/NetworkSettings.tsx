"use client";

import { useCallback, useEffect, useState } from "react";
import { TextKeyboard } from "@/components/ui/TextKeyboard";
import type {
  NetDevice,
  NetworkStatus,
  WifiNetwork,
} from "@/lib/server/network";

/** Status refresh interval while the page is open. */
const POLL_MS = 3000;

/**
 * Network settings: live link status (LAN / Wi-Fi, IP addresses) and Wi-Fi
 * setup — scan, pick a network, enter the password on the on-screen keyboard.
 */
export function NetworkSettings() {
  const [status, setStatus] = useState<NetworkStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [networks, setNetworks] = useState<WifiNetwork[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [connectTo, setConnectTo] = useState<WifiNetwork | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/network");
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setStatus(body as NetworkStatus);
      setStatusError(null);
    } catch (err) {
      setStatusError((err as Error).message);
    }
  }, []);

  const scan = useCallback(async (rescan: boolean) => {
    setScanning(true);
    try {
      const res = await fetch(`/api/network/wifi${rescan ? "?rescan=1" : ""}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setNetworks(body.networks as WifiNetwork[]);
      setScanError(null);
    } catch (err) {
      setScanError((err as Error).message);
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    // Initial load deferred to a timer tick (no synchronous setState in the
    // effect), then poll the status while the page is open.
    const first = setTimeout(() => {
      void loadStatus();
      void scan(false);
    }, 0);
    const id = setInterval(loadStatus, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [loadStatus, scan]);

  const connect = async (net: WifiNetwork, password?: string) => {
    setConnectTo(null);
    setBusy(`Connecting to ${net.ssid}…`);
    setActionError(null);
    try {
      const res = await fetch("/api/network/wifi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssid: net.ssid, password }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
    } catch (err) {
      setActionError(
        `Could not connect to ${net.ssid}: ${(err as Error).message}` +
          (net.saved && !password
            ? " To enter a new password, tap Forget and connect again."
            : ""),
      );
    } finally {
      setBusy(null);
      void loadStatus();
      void scan(false);
    }
  };

  const disconnect = async (forgetSsid?: string) => {
    setBusy(forgetSsid ? `Forgetting ${forgetSsid}…` : "Disconnecting Wi-Fi…");
    setActionError(null);
    try {
      const url = forgetSsid
        ? `/api/network/wifi?forget=${encodeURIComponent(forgetSsid)}`
        : "/api/network/wifi";
      const res = await fetch(url, { method: "DELETE" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
    } catch (err) {
      setActionError(
        `Could not ${forgetSsid ? "forget the network" : "disconnect"}: ${(err as Error).message}`,
      );
    } finally {
      setBusy(null);
      void loadStatus();
      void scan(false);
    }
  };

  const wifi = status?.devices.find((d) => d.type === "wifi");
  const links = status?.devices.filter((d) => d.connected) ?? [];
  const via =
    links.length === 0
      ? "Offline"
      : links.map((d) => (d.type === "wifi" ? "Wi-Fi" : "LAN")).join(" + ");

  return (
    <div className="grid h-full grid-cols-1 gap-4 lg:grid-cols-[1fr_1.15fr]">
      {/* --- Status --- */}
      <section className="flex min-h-0 flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
        <h3 className="text-lg font-semibold">Network status</h3>

        <div className="flex items-center gap-3 rounded-xl bg-bg px-4 py-3">
          <span
            className={`h-4 w-4 shrink-0 rounded-full ${links.length ? "bg-ok" : "bg-danger"}`}
          />
          <div className="flex flex-col">
            <span className="text-xs uppercase tracking-wide text-muted">
              Connected via
            </span>
            <span className="text-2xl font-bold">
              {status ? via : statusError ? "Unknown" : "…"}
            </span>
          </div>
          <span className="ml-auto text-right font-mono text-xs text-muted">
            {status?.hostname}
            {status?.mock && (
              <span className="block text-warning">dev mock</span>
            )}
          </span>
        </div>

        {statusError && (
          <p className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm text-danger">
            {statusError}
          </p>
        )}

        <div className="flex flex-col gap-3 overflow-y-auto">
          {status?.devices.map((d) => <DeviceCard key={d.device} d={d} />)}
        </div>
      </section>

      {/* --- Wi-Fi setup --- */}
      <section className="flex min-h-0 flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
        <div className="flex items-center gap-3">
          <h3 className="text-lg font-semibold">Wi-Fi networks</h3>
          <button
            type="button"
            disabled={scanning || !!busy}
            onClick={() => scan(true)}
            className="ml-auto rounded-xl border border-border bg-surface-2 px-4 py-2 text-base font-semibold active:bg-accent active:text-bg disabled:opacity-40"
          >
            {scanning ? "⏳ Scanning…" : "↻ Rescan"}
          </button>
        </div>

        {busy && (
          <p className="rounded-xl border border-accent/50 bg-accent/10 p-3 text-sm text-accent">
            ⏳ {busy}
          </p>
        )}
        {actionError && (
          <p className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm text-danger">
            {actionError}
          </p>
        )}
        {scanError && (
          <p className="rounded-xl border border-danger/50 bg-danger/10 p-3 text-sm text-danger">
            {scanError}
          </p>
        )}
        {wifi && !wifi.connected && wifi.state === "unavailable" && (
          <p className="text-sm text-warning">Wi-Fi adapter is unavailable.</p>
        )}

        <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto">
          {networks?.length === 0 && (
            <li className="text-sm text-muted">No networks found.</li>
          )}
          {networks?.map((n) => (
            <li
              key={n.ssid}
              className={`flex items-center gap-3 rounded-xl border px-4 py-2 ${n.inUse ? "border-accent bg-accent/10" : "border-border bg-bg"}`}
            >
              <SignalBars signal={n.signal} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base font-semibold">
                  {n.ssid}
                </span>
                <span className="text-xs text-muted">
                  {n.security ? `🔒 ${n.security}` : "Open"} · {n.signal}%
                  {n.saved && !n.inUse && " · saved"}
                  {n.inUse && <span className="text-accent"> · connected</span>}
                </span>
              </div>
              {n.saved && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => disconnect(n.ssid)}
                  className="rounded-xl border border-border px-4 py-2 text-base font-semibold text-muted active:bg-surface-2 disabled:opacity-40"
                >
                  Forget
                </button>
              )}
              {n.inUse ? (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => disconnect()}
                  className="rounded-xl border border-danger/60 px-4 py-2 text-base font-semibold text-danger active:bg-danger active:text-bg disabled:opacity-40"
                >
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    // Saved networks reuse their stored password.
                    n.security && !n.saved
                      ? setConnectTo(n)
                      : connect(n, undefined)
                  }
                  className="rounded-xl bg-accent px-4 py-2 text-base font-bold text-bg active:bg-accent-strong disabled:opacity-40"
                >
                  Connect
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      {connectTo && (
        <TextKeyboard
          title={`Password for “${connectTo.ssid}”`}
          hint="8–63 characters"
          secret
          confirmLabel="Connect"
          isValid={(v) => v.length >= 8 && v.length <= 63}
          onCancel={() => setConnectTo(null)}
          onConfirm={(pw) => connect(connectTo, pw)}
        />
      )}
    </div>
  );
}

function DeviceCard({ d }: { d: NetDevice }) {
  const name = d.type === "wifi" ? "Wi-Fi" : "LAN (Ethernet)";
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-bg px-4 py-3">
      <div className="flex items-center gap-2">
        <span
          className={`h-3 w-3 rounded-full ${d.connected ? "bg-ok" : "bg-muted/40"}`}
        />
        <span className="text-base font-semibold">{name}</span>
        <span className="font-mono text-xs text-muted">{d.device}</span>
        <span
          className={`ml-auto text-sm ${d.connected ? "text-ok" : "text-muted"}`}
        >
          {d.state}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 font-mono text-sm">
        {d.type === "wifi" && d.ssid && (
          <Row k="Network" v={`${d.ssid}${d.signal != null ? ` (${d.signal}%)` : ""}`} />
        )}
        {d.ipv4.map((ip) => (
          <Row key={ip} k="IPv4" v={ip} strong />
        ))}
        {d.ipv6.map((ip) => (
          <Row key={ip} k="IPv6" v={ip} />
        ))}
        {d.gateway && <Row k="Gateway" v={d.gateway} />}
        {d.mac && <Row k="MAC" v={d.mac} />}
      </dl>
    </div>
  );
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <>
      <dt className="text-muted">{k}</dt>
      <dd className={`truncate ${strong ? "text-text" : "text-muted"}`}>{v}</dd>
    </>
  );
}

function SignalBars({ signal }: { signal: number }) {
  const bars = signal >= 75 ? 4 : signal >= 50 ? 3 : signal >= 25 ? 2 : 1;
  return (
    <span className="flex h-6 shrink-0 items-end gap-0.5" aria-label={`${signal}%`}>
      {[1, 2, 3, 4].map((b) => (
        <span
          key={b}
          className={`w-1.5 rounded-sm ${b <= bars ? "bg-accent" : "bg-border"}`}
          style={{ height: `${b * 25}%` }}
        />
      ))}
    </span>
  );
}
