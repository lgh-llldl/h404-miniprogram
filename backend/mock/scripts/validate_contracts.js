"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { validate } = require("../lib/schema");

const ROOT = path.resolve(__dirname, "../../..");

function fail(message) {
  console.error("CONTRACT CHECK FAIL:", message);
  process.exitCode = 1;
}

function loadJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));
}

function main() {
  const openapiPath = path.join(ROOT, "docs/contracts/openapi.yaml");
  const yaml = fs.readFileSync(openapiPath, "utf8");
  if (!yaml.includes("openapi: 3.1.0")) fail("OpenAPI version must be 3.1.0");
  [
    "/api/v1/auth/wechat",
    "/api/v1/auth/me",
    "/api/v1/auth/logout",
    "/api/v1/checkout/quote",
    "/api/v1/orders",
    "/api/v1/merchant/settings/accept-mode",
    "/api/v1/deliveries/{id}/claim",
    "/api/v1/admin/orders",
    "/api/v1/events/outbox",
    "/api/v1/orders/{id}/after-sales",
    "AFTER_SALES_EXISTS",
    "Idempotency-Key",
    "MIN_SUBTOTAL_NOT_MET",
    "DELIVERY_ALREADY_CLAIMED",
    "wechat_mock",
    "alipay_mock"
  ].forEach((needle) => {
    if (!yaml.includes(needle)) fail("OpenAPI missing " + needle);
  });

  const parse = [
    "import json, sys, yaml",
    "with open(sys.argv[1], encoding='utf-8') as source:",
    "    schemas = yaml.safe_load(source)['components']['schemas']",
    "print(json.dumps([schemas['TripTask']['properties'], schemas['PickupStatus']['enum']]))"
  ].join("\n");
  const py = spawnSync(process.platform === "win32" ? "python" : "python3", ["-c", parse, openapiPath],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (py.status !== 0) {
    fail("OpenAPI YAML parse failed: " + (py.error || py.status));
  } else {
    console.log("openapi yaml parse ok");
    const [task, statuses] = JSON.parse(py.stdout);
    if (statuses.slice().sort().join(",") !== "cancelled,missing,pending,picked_up") fail("PickupStatus changed");
    for (const [group, expected] of [["pickedStores", "picked_up"], ["pendingStores", "pending"]]) {
      const parts = task[group]?.items?.allOf || [];
      if (!parts.some(part => part.$ref === "#/components/schemas/TripStore")) fail(group + " missing TripStore");
      const constraint = parts.find(part => part.properties?.pickupStatus);
      for (const pickupStatus of statuses) {
        const valid = validate(constraint, { pickupStatus }).length === 0;
        if (valid !== (pickupStatus === expected)) fail(group + " invalid constraint for " + pickupStatus);
      }
    }
  }

  const envelope = loadJson("docs/contracts/schemas/event-envelope.schema.json");
  const samplesDir = path.join(ROOT, "docs/contracts/samples");
  fs.readdirSync(samplesDir).filter((name) => name.endsWith(".json")).forEach((name) => {
    const sample = loadJson("docs/contracts/samples/" + name);
    const errors = validate(envelope, sample);
    if (errors.length) fail(name + " " + errors.join("; "));
    const payload = "docs/contracts/schemas/" + sample.eventType + ".schema.json";
    if (fs.existsSync(path.join(ROOT, payload))) {
      const issues = validate(loadJson(payload), sample.data);
      if (issues.length) fail(name + " " + issues.join("; "));
    }
  });

  const schemasDir = path.join(ROOT, "docs/contracts/schemas");
  fs.readdirSync(schemasDir).filter((name) => name.endsWith(".json")).forEach((name) => {
    loadJson("docs/contracts/schemas/" + name);
  });

  if (!process.exitCode) console.log("contract files ok");
}

main();
