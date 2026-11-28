import test from "node:test";
import assert from "node:assert/strict";
import { validateDashboardHost, validateDashboardPort } from "../src/server-options.js";

test("dashboard server options preserve safe local defaults", () => {
  assert.equal(validateDashboardHost(undefined), "127.0.0.1");
  assert.equal(validateDashboardPort(undefined), 4310);
});

test("dashboard server options accept explicit container bindings", () => {
  assert.equal(validateDashboardHost("0.0.0.0"), "0.0.0.0");
  assert.equal(validateDashboardHost("diego.internal"), "diego.internal");
  assert.equal(validateDashboardHost("::"), "::");
  assert.equal(validateDashboardPort("8080"), 8080);
});

test("dashboard server options reject malformed values", () => {
  for (const value of ["http://localhost", "localhost:4310", "bad host", "/tmp/socket"]) assert.throws(() => validateDashboardHost(value), /host/i);
  for (const value of [0, 65_536, "12.5", "abc"]) assert.throws(() => validateDashboardPort(value), /port/i);
});
