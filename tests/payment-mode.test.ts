import test from 'node:test';
import assert from 'node:assert/strict';
import { orderPaymentMode, paystackKeyMode } from '../lib/payment-mode';

test('recognizes Paystack secret keys independently of the deployment environment', () => {
  assert.equal(paystackKeyMode('sk_test_example'), 'test');
  assert.equal(paystackKeyMode(' sk_live_example '), 'live');
  for (const key of [undefined, '', 'pk_test_example', 'sk_test_', 'fake']) {
    assert.equal(paystackKeyMode(key), null);
  }
});

test('reads historical orders and gives explicit payment mode precedence', () => {
  assert.equal(orderPaymentMode({ testCheckout: true }), 'test');
  assert.equal(orderPaymentMode({}), 'live');
  assert.equal(orderPaymentMode({ paymentMode: 'live', testCheckout: true }), 'live');
  assert.equal(orderPaymentMode({ paymentMode: 'test' }), 'test');
});
