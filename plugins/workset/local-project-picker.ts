import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";

/** BB Desktop discovers its own daemon on the configured loopback helper ports. */
export async function findLocalPickerHost(sdk: PluginBrowserBbSdk, signal: AbortSignal): Promise<{ id: string; picker: "bb" | "portal" } | null> {
  if (!(window as Window & { bbDesktop?: unknown }).bbDesktop) return null;
  const config = await sdk.system.config({ signal });
  const candidates = await Promise.all(config.localHelperPorts.map(async port => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/status`, { credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
      if (!response.ok) return null;
      const status = await response.json();
      if (status?.connected !== true || typeof status.hostId !== "string" || !status.hostId || typeof status.serverUrl !== "string") return null;
      return new URL(status.serverUrl).origin === window.location.origin ? status.supportsNativeFolderPicker === true ? { id: status.hostId as string, picker: "bb" as const } : status.platform === "linux" ? { id: status.hostId as string, picker: "portal" as const } : null : null;
    } catch { return null; }
  }));
  const ids = [...new Map(candidates.flatMap(host => host ? [[host.id, host] as const] : [])).values()];
  return ids.length === 1 ? ids[0]! : null;
}
