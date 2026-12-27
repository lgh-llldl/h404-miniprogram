// Secondary admin panels must not apply old responses to a replacement session.
const manager = require('../../session/manager');
const guard = require('../../session/guard');

function init(page) {
  page._initial = JSON.parse(JSON.stringify(page.data));
  page._revision = manager.sessionRevision();
  page._loadSeq = 0;
  page._saving = false;
}

function reset(page) {
  page._loadSeq++;
  page._saving = false;
  page.setData(page._initial);
}

function canRead(page) {
  const revision = manager.sessionRevision();
  if (page._revision !== revision) {
    reset(page);
    page._revision = revision;
  }
  if (!guard.ensurePageAccess('admin', wx).allowed) {
    reset(page);
    return false;
  }
  return !page._saving;
}

function current(page, seq) {
  return !page._closed && page._loadSeq === seq && page._revision === manager.sessionRevision();
}

function canWrite(page) {
  if (!current(page, page._loadSeq) || page._saving || page.data.loading ||
      page.data.loadError || !page.data.ready) return false;
  return canRead(page);
}

function authHandled(page, error) {
  // A scoped denial is not an account-wide session revocation.
  if (error && error.code === 'ADMIN_SCOPE_DENIED') return false;
  if (!guard.handleAuthError(error, wx)) return false;
  reset(page);
  return true;
}

module.exports = { init, canRead, canWrite, current, authHandled };
