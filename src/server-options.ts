import { isIP } from "node:net";

const hostnamePattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/i;

export function validateDashboardHost(value: unknown): string {
  if (value === undefined || value === null || value === "") return "127.0.0.1";
  if (typeof value !== "string") throw new Error("Dashboard host must be a hostname or IP address");
  const host = value.trim();
  if (isIP(host)) return host;
  if (!host || /[\s/:\\]/.test(host)) throw new Error("Dashboard host must be a hostname or IP address without a protocol or port");
  if (hostnamePattern.test(host)) return host;
  throw new Error("Dashboard host must be a valid hostname or IP address");
}

export function validateDashboardPort(value: unknown): number {
  if (value === undefined || value === null || value === "") return 4310;
  const port = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Dashboard port must be an integer from 1 to 65535");
  return port;
}
