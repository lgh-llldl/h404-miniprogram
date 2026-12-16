// Provider contract. Amounts are integer fen. Only Mock is wired.
class PaymentProvider {
  createPayment(id, amount) { throw new Error('disabled') }
  queryOrder(payment) { throw new Error('disabled') }
  notify(payment, event) { throw new Error('disabled') }
  refund(payment) { throw new Error('disabled') }
}

class Mock extends PaymentProvider {
  createPayment(id, amount) { return { id, amount, state: 'unpaid' } }
  queryOrder(payment) { return payment.state }
  notify(payment, { id, amount }) {
    if (payment.id !== id || payment.amount !== amount) return false
    if (payment.state === 'unpaid') payment.state = 'paid'
    return payment.state === 'paid'
  }
  refund(payment) {
    if (payment.state !== 'paid') throw new Error('invalid refund')
    payment.state = 'refunded'
  }
}
module.exports = { PaymentProvider, mock: new Mock() }
