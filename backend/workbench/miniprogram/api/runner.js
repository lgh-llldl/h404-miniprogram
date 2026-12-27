const { request } = require('./request');
const { createIdempotencyKey } = require('../utils/id');

function getAvailableTasks(options = {}) {
  return request({ method: 'GET', url: '/deliveries/available',
    query: options.channel ? { channel: options.channel } : {} });
}

function getTrips() {
  return request({ method: 'GET', url: '/deliveries/trips' });
}

// Both backends authorize this route for the assigned runner. Mock nests task.
function getDetail(orderId) {
  return request({ method: 'GET', url: '/orders/' + encodeURIComponent(orderId) });
}

function post(path, data) {
  return request({ method: 'POST', url: '/deliveries/' + path, data,
    headers: { 'Idempotency-Key': createIdempotencyKey() } });
}

function uploadDeliveryProof(taskId, payload) {
  return request({
    method: 'POST',
    url: '/uploads/delivery-proof',
    data: {
      taskId,
      contentType: payload.contentType || 'image/jpeg',
      dataBase64: payload.dataBase64
    }
  });
}

function claim(taskIds, tripId) {
  const data = tripId ? { tripId } : {};
  if (taskIds.length === 1) return post(encodeURIComponent(taskIds[0]) + '/claim', data);
  return post('trips', { ...data, taskIds });
}

function act(task, action, value, store) {
  const path = encodeURIComponent(task.taskId) + '/';
  switch (action) {
    case 'pickup': return post(path + 'pickup', { merchantOrderId: store.merchantOrderId, orderNo: value });
    case 'complete': return post(path + 'items/' + encodeURIComponent(task.pickedStores[0].itemId) +
      '/complete', { proofPhotoUrl: value });
    case 'depart': return post(path + 'depart', {});
    case 'exception': return post(path + 'exception', { reason: value });
    default: throw new Error('INVALID_ACTION');
  }
}

module.exports = { getAvailableTasks, getTrips, getDetail, uploadDeliveryProof, claim, act };
