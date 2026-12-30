"use strict";
const fs = require("node:fs");
const tls = require("node:tls");
const net = require("node:net");
const { localOnly } = require("../db/runtime");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function assertTlsEnvSafe(env = process.env) {
  localOnly(env);
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("TLS_VERIFY_DISABLED_FORBIDDEN");
  }
}

function readCaBundle(caPath) {
  if (typeof caPath !== "string" || !caPath.startsWith("/") || /\0|\r|\n|\.\./.test(caPath)) {
    throw new Error("INVALID_CA_PATH");
  }
  const ca = fs.readFileSync(caPath, "utf8");
  if (!ca.includes("BEGIN CERTIFICATE")) throw new Error("INVALID_CA_CONTENT");
  return ca;
}

function assertLoopbackTarget(host) {
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error("PROD_LOCKED_NON_LOOPBACK_TLS_TARGET");
  }
}

// Local loopback TLS handshake verifier (HTTPS or raw TLS).
// Real production TLS requires separate owner authorization and real domain/CA validation.
function verifyTlsEndpoint({
  host = "127.0.0.1",
  port,
  servername = "localhost",
  caPath,
  timeoutMs = 5000,
  env = process.env,
}) {
  assertTlsEnvSafe(env);
  assertLoopbackTarget(host);
  const ca = readCaBundle(caPath);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("INVALID_TLS_PORT");
  }
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername,
      ca,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      checkServerIdentity: (hostname, cert) => tls.checkServerIdentity(hostname, cert),
    });
    const timer = setTimeout(() => {
      socket.destroy(new Error("TLS_HANDSHAKE_TIMEOUT"));
    }, timeoutMs);
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      const protocol = socket.getProtocol();
      const cipher = socket.getCipher();
      const authorized = socket.authorized;
      socket.end();
      if (!authorized) {
        reject(new Error(socket.authorizationError || "TLS_NOT_AUTHORIZED"));
        return;
      }
      resolve({
        ok: true,
        localTestOnly: true,
        protocol,
        cipher: cipher?.name || null,
        subject: cert?.subject || null,
        issuer: cert?.issuer || null,
        validFrom: cert?.valid_from || null,
        validTo: cert?.valid_to || null,
        fingerprint256: cert?.fingerprint256 || null,
        servername,
      });
    });
  });
}

// PostgreSQL SSLRequest + TLS handshake verifier on loopback.
function verifyPgTlsEndpoint({
  host = "127.0.0.1",
  port,
  servername = "localhost",
  caPath,
  timeoutMs = 5000,
  env = process.env,
}) {
  assertTlsEnvSafe(env);
  assertLoopbackTarget(host);
  const ca = readCaBundle(caPath);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("INVALID_TLS_PORT");
  }
  return new Promise((resolve, reject) => {
    const raw = net.connect({ host, port });
    const timer = setTimeout(() => {
      raw.destroy(new Error("PG_TLS_HANDSHAKE_TIMEOUT"));
    }, timeoutMs);
    raw.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    raw.once("connect", () => {
      // PostgreSQL SSLRequest packet: int32 length (8) + int32 code (80877103)
      const buf = Buffer.alloc(8);
      buf.writeInt32BE(8, 0);
      buf.writeInt32BE(80877103, 4);
      raw.write(buf);
    });
    raw.once("data", (chunk) => {
      if (chunk.length < 1 || chunk[0] !== 0x53 /* 'S' */) {
        clearTimeout(timer);
        raw.destroy();
        reject(new Error("PG_TLS_NOT_SUPPORTED_BY_SERVER"));
        return;
      }
      const tlsSock = tls.connect({
        socket: raw,
        servername,
        ca,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        checkServerIdentity: (hostname, cert) => tls.checkServerIdentity(hostname, cert),
      });
      tlsSock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      tlsSock.once("secureConnect", () => {
        clearTimeout(timer);
        const cert = tlsSock.getPeerCertificate(false);
        const protocol = tlsSock.getProtocol();
        const cipher = tlsSock.getCipher();
        const authorized = tlsSock.authorized;
        tlsSock.end();
        if (!authorized) {
          reject(new Error(tlsSock.authorizationError || "PG_TLS_NOT_AUTHORIZED"));
          return;
        }
        resolve({
          ok: true,
          localTestOnly: true,
          protocol,
          cipher: cipher?.name || null,
          subject: cert?.subject || null,
          issuer: cert?.issuer || null,
          validFrom: cert?.valid_from || null,
          validTo: cert?.valid_to || null,
          fingerprint256: cert?.fingerprint256 || null,
          servername,
        });
      });
    });
  });
}

module.exports = { verifyTlsEndpoint, verifyPgTlsEndpoint, assertTlsEnvSafe, readCaBundle };
