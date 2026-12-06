export type PaymentMode = 'test' | 'live';

export function paystackKeyMode(key: string | undefined): PaymentMode | null {
  const match = /^sk_(test|live)_\S+$/.exec(key?.trim() ?? '');
  return match?.[1] === 'test' ? 'test' : match?.[1] === 'live' ? 'live' : null;
}

export function orderPaymentMode(order: Record<string, unknown>): PaymentMode {
  if (order.paymentMode === 'test' || order.paymentMode === 'live') return order.paymentMode;
  // Orders saved before paymentMode used a boolean marker for test payments.
  return order.testCheckout === true ? 'test' : 'live';
}
