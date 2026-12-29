"use strict";

// C04 reprint permission gate in front of the B04-1 simulated printer.
// Default: nobody may reprint. Grants are explicit, per operator, revocable and audited.
const { actor } = require("./routing");
const { check, id } = require("./facts");

function createReprintControl({ queue, directory, printer }) {
  const { state, commit, clock, iso } = queue;
  const isAdmin = p => p.role === "admin" && p.audit === true;

  function setGrant(handle, { operatorId, merchantId = null, allowed, reason }) {
    const p = actor(directory, handle);
    check(isAdmin(p), "FORBIDDEN");
    check(typeof allowed === "boolean" && typeof reason === "string" && reason.trim(), "INVALID_GRANT");
    const next = structuredClone(state());
    next.reprintGrants ||= [];
    const key = id(operatorId);
    const before = next.reprintGrants.find(g => g.operatorId === key) ?? null;
    const grant = { operatorId: key, merchantId: merchantId == null ? null : id(merchantId), allowed,
      grantedBy: id(p.id), reason: reason.trim(), at: iso(clock()) };
    next.reprintGrants = next.reprintGrants.filter(g => g.operatorId !== key).concat(grant);
    next.audit.push({ at: iso(clock()), action: allowed ? "reprint_granted" : "reprint_revoked",
      operator: id(p.id), subject: key, merchantId: grant.merchantId, before: before?.allowed ?? false,
      reason: grant.reason });
    commit(next);
    return structuredClone(grant);
  }

  function permitted(person) {
    const grants = state().reprintGrants || [];
    const g = grants.find(x => x.operatorId === person.id);
    if (!g || g.allowed !== true) return false;
    if (person.role === "merchant") return !!person.merchantId &&
      (g.merchantId == null || g.merchantId === person.merchantId);
    return isAdmin(person);
  }

  // printer.reprint performs the B04-1 checks (store scope, canReprint, confirm, reason, requestId).
  async function reprint(handle, jobId, options = {}) {
    const person = actor(directory, handle);
    const deny = code => {
      const next = structuredClone(state());
      next.audit.push({ at: iso(clock()), action: "reprint_denied", operator: String(person.id ?? ""),
        batchId: String(jobId ?? ""), reason: code });
      commit(next);
      throw new Error(code);
    };
    if (!["merchant", "admin"].includes(person.role)) deny("FORBIDDEN");
    if (!permitted(person)) deny("REPRINT_NOT_GRANTED");
    let copyId;
    try {
      copyId = await printer.reprint(handle, jobId, options);
    } catch (err) {
      const next = structuredClone(state());
      next.audit.push({ at: iso(clock()), action: "reprint_rejected", operator: id(person.id),
        batchId: String(jobId ?? ""), reason: err.message });
      commit(next);
      throw err;
    }
    const next = structuredClone(state());
    const duplicate = next.audit.some(a => a.action === "reprint_authorized" && a.copyId === copyId);
    if (!duplicate) next.audit.push({ at: iso(clock()), action: "reprint_authorized", operator: id(person.id),
      role: person.role, merchantId: person.merchantId ?? null, batchId: jobId, copyId,
      reason: options.reason, requestId: options.requestId });
    commit(next);
    return copyId;
  }

  return { setGrant, reprint, permitted: handle => permitted(actor(directory, handle)) };
}

module.exports = { createReprintControl };
