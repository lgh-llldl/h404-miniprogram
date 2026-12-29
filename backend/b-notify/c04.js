"use strict";

// C04 entry point: simulated external delivery on top of the B02-1 consumer / B04-1 printer.
// Call only after consumer.sync() has committed; never inside an A-side order transaction.
const { openQueue } = require("./dispatch");
const { createReminders } = require("./reminders");
const { createReprintControl } = require("./reprint");
const { createAdapters } = require("./adapters");

function createDelivery({ file, directory, retryPolicy, clock, transport, env, contacts, printer }) {
  // The current-state reader is supplied by the worker loop; without it a timeout job is deferred, never sent blind.
  let reminders;
  let inspectCurrent = null;
  const inspectPlan = plan => inspectCurrent ? inspectCurrent(plan) : null;
  const queue = openQueue({ file, directory, retryPolicy, clock, inspectPlan,
    adapters: createAdapters({ transport, env }) });
  reminders = createReminders(queue, { directory, contacts });
  const reprintControl = printer ? createReprintControl({ queue, directory, printer }) : null;

  // Pull the consumer's audit trace (admin audit handle) and its print jobs into the outbound queue.
  async function withInspect(inspect, fn) {
    if (inspect) inspectCurrent = inspect;
    try {
      return await fn();
    } finally {
      if (inspect) inspectCurrent = null;
    }
  }

  function ingestFromConsumer(consumer, adminHandle) {
    const trace = consumer.trace(adminHandle);
    const messages = queue.enqueueMessages(trace.messages);
    const prints = typeof consumer.printStatus === "function" ?
      queue.enqueuePrintJobs(consumer.printStatus(adminHandle).map(j => ({ ...j, orderId: j.orderId ?? null }))) :
      { created: 0, duplicate: 0 };
    return { messages, prints };
  }

  return Object.freeze({
    enqueueMessages: queue.enqueueMessages,
    enqueuePrintJobs: queue.enqueuePrintJobs,
    ingestFromConsumer,
    drain: (options, inspect) => withInspect(inspect, () => queue.drain(options)),
    recover: queue.recover,
    deadLetters: queue.deadLetters,
    redrive: queue.redrive,
    alerts: queue.alerts,
    trace: queue.trace,
    snapshot: queue.state,
    configureTimeouts: reminders.configure,
    planTimeout: reminders.plan,
    resolveTimeout: reminders.resolve,
    async tickTimeouts(inspect) {
      inspectCurrent = inspect;
      try {
        return await reminders.tick(inspect);
      } finally {
        inspectCurrent = null;
      }
    },
    ...(reprintControl ? { setReprintGrant: reprintControl.setGrant, reprint: reprintControl.reprint } : {})
  });
}

module.exports = { createDelivery };
