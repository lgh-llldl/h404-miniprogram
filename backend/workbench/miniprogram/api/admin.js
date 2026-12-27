const { request } = require('./request');
const { createIdempotencyKey } = require('../utils/id');

function writeHeaders(idempotencyKey) {
  return {
    'Idempotency-Key': idempotencyKey || createIdempotencyKey()
  };
}

function getOrders() {
  return request({ method: 'GET', url: '/admin/orders' });
}

function getMerchants() {
  return request({ method: 'GET', url: '/admin/merchants' });
}

function updateMerchant(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/merchants',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getStaff() {
  return request({ method: 'GET', url: '/admin/staff' });
}

function updateStaff(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/staff',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getRunners() {
  return request({ method: 'GET', url: '/admin/runners' });
}

function updateRunner(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/runners',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getPricing(channel) {
  return request({
    method: 'GET',
    url: '/admin/pricing',
    query: { channel: channel || 'hot_food' }
  });
}

function updatePricing(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/pricing',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getExceptions() {
  return request({ method: 'GET', url: '/admin/exceptions' });
}

function updateException(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/exceptions',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getAuditLogs() {
  return request({ method: 'GET', url: '/admin/audit' });
}

function getAfterSales(query) {
  return request({
    method: 'GET',
    url: '/admin/after-sales',
    query: query || undefined
  });
}

function decideAfterSale(ticketId, payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/after-sales/' + encodeURIComponent(ticketId) + '/decision',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getRefunds() {
  return request({ method: 'GET', url: '/admin/refunds' });
}

function approveRefund(refundId, payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/refunds/' + encodeURIComponent(refundId) + '/approve',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function rejectRefund(refundId, payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/refunds/' + encodeURIComponent(refundId) + '/reject',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getFinanceDaily(date) {
  return request({
    method: 'GET',
    url: '/admin/finance/daily',
    query: { date: date }
  });
}

function getFinanceLedger() {
  return request({ method: 'GET', url: '/admin/finance/ledger' });
}

function getFinanceSheets() {
  return request({ method: 'GET', url: '/admin/finance/sheets' });
}

function updateRunnerRates(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/finance/rates',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function getMultiTripMode() {
  return request({
    method: 'GET',
    url: '/admin/config/runner_multi_trip_mode'
  });
}

function updateMultiTripMode(payload, idempotencyKey) {
  return request({
    method: 'PATCH',
    url: '/admin/config/runner_multi_trip_mode',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function generateFinanceSheets(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/finance/generate',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

function reviewFinanceSheet(payload, idempotencyKey) {
  return request({
    method: 'POST',
    url: '/admin/finance/review',
    data: payload,
    headers: writeHeaders(idempotencyKey)
  });
}

module.exports = {
  getOrders: getOrders,
  getMerchants: getMerchants,
  updateMerchant: updateMerchant,
  getStaff: getStaff,
  updateStaff: updateStaff,
  getRunners: getRunners,
  updateRunner: updateRunner,
  getPricing: getPricing,
  updatePricing: updatePricing,
  getExceptions: getExceptions,
  updateException: updateException,
  getAuditLogs: getAuditLogs,
  getAfterSales: getAfterSales,
  decideAfterSale: decideAfterSale,
  getRefunds: getRefunds,
  approveRefund: approveRefund,
  rejectRefund: rejectRefund,
  getFinanceDaily: getFinanceDaily,
  getFinanceLedger: getFinanceLedger,
  getFinanceSheets: getFinanceSheets,
  updateRunnerRates: updateRunnerRates,
  getMultiTripMode: getMultiTripMode,
  updateMultiTripMode: updateMultiTripMode,
  generateFinanceSheets: generateFinanceSheets,
  reviewFinanceSheet: reviewFinanceSheet
};
