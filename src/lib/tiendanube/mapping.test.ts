import { describe, expect, it } from 'vitest'
import {
  computeSignature,
  customerOf,
  normalizeArPhone,
  orderRef,
  productsSummary,
  shouldMoveStage,
  targetStageFor,
  trackingOf,
  verifySignature,
  type TnOrder,
} from './mapping'

const base: TnOrder = { id: 1, number: 130 }

describe('targetStageFor', () => {
  it('maps the order lifecycle onto the Online funnel', () => {
    expect(targetStageFor({ ...base, payment_status: 'pending' })).toBe('online_payment_pending')
    expect(targetStageFor({ ...base, payment_status: 'paid', shipping_status: 'unpacked' })).toBe('online_confirmed')
    expect(targetStageFor({ ...base, payment_status: 'paid', shipping_status: 'shipped' })).toBe('online_shipped')
    expect(targetStageFor({ ...base, payment_status: 'paid', shipping_status: 'delivered' })).toBe('online_delivered')
  })

  it('treats cancelled / voided / refunded orders as lost', () => {
    expect(targetStageFor({ ...base, status: 'cancelled', payment_status: 'paid' })).toBe('online_lost')
    expect(targetStageFor({ ...base, payment_status: 'voided' })).toBe('online_lost')
    expect(targetStageFor({ ...base, payment_status: 'refunded' })).toBe('online_lost')
  })
})

describe('shouldMoveStage', () => {
  it('only moves forward, so out-of-order webhooks cannot regress a deal', () => {
    expect(shouldMoveStage('online_payment_pending', 'online_confirmed')).toBe(true)
    expect(shouldMoveStage('online_shipped', 'online_confirmed')).toBe(false)
    expect(shouldMoveStage('online_shipped', 'online_shipped')).toBe(false)
  })

  it('cancellation wins from any stage, but lost is terminal', () => {
    expect(shouldMoveStage('online_shipped', 'online_lost')).toBe(true)
    expect(shouldMoveStage('online_lost', 'online_confirmed')).toBe(false)
  })

  it('leaves manual stages alone until the order is paid', () => {
    expect(shouldMoveStage('online_paused', 'online_payment_pending')).toBe(false)
    expect(shouldMoveStage('online_quote_sent', 'online_confirmed')).toBe(true)
  })
})

describe('normalizeArPhone', () => {
  it('adds the mobile 9 that Tienda Nube omits', () => {
    expect(normalizeArPhone('+543515642105')).toBe('+5493515642105')
    expect(normalizeArPhone('+5493515642105')).toBe('+5493515642105')
    expect(normalizeArPhone('03515642105')).toBe('+5493515642105')
    expect(normalizeArPhone('(351) 564-2105')).toBe('+5493515642105')
  })

  it('rejects garbage', () => {
    expect(normalizeArPhone('')).toBeNull()
    expect(normalizeArPhone('123')).toBeNull()
    expect(normalizeArPhone(null)).toBeNull()
  })
})

describe('order details', () => {
  const order: TnOrder = {
    ...base,
    contact_name: ' Lucía Pérez ',
    contact_phone: '+543515551234',
    contact_email: 'LUCIA@MAIL.COM',
    products: [
      { name: 'Hub Zigbee', quantity: '1' },
      { name: 'Foco RGB', quantity: 2 },
      { name: 'Sensor', quantity: 1 },
      { name: 'Enchufe', quantity: 1 },
    ],
    fulfillment_orders: [
      { shipping: { carrier: { name: 'Andreani' } }, tracking_info: { code: 'AB123', url: null } },
    ],
  }

  it('extracts customer, tracking and a product summary', () => {
    expect(orderRef(order)).toBe('TN-130')
    expect(customerOf(order)).toEqual({ name: 'Lucía Pérez', phone: '+5493515551234', email: 'lucia@mail.com' })
    expect(trackingOf(order)).toEqual({ code: 'AB123', carrier: 'Andreani' })
    expect(productsSummary(order)).toBe('Hub Zigbee, 2× Foco RGB, Sensor y 1 más')
  })

  it('falls back to the customer object and the shipping phone', () => {
    expect(customerOf({ ...base, customer: { name: 'Ana', phone: '3515551234' } }).phone).toBe('+5493515551234')
    expect(customerOf({ ...base, shipping_address: { phone: '+5491150001234' } }).phone).toBe('+5491150001234')
  })
})

describe('verifySignature', () => {
  it('accepts the hex HMAC of the raw body and rejects anything else', async () => {
    const body = '{"store_id":1,"event":"order/paid","id":2}'
    const sig = await computeSignature(body, 's3cret')
    expect(await verifySignature(body, sig, 's3cret')).toBe(true)
    expect(await verifySignature(body, sig.toUpperCase(), 's3cret')).toBe(true)
    expect(await verifySignature(body + ' ', sig, 's3cret')).toBe(false)
    expect(await verifySignature(body, sig, 'other')).toBe(false)
    expect(await verifySignature(body, null, 's3cret')).toBe(false)
    expect(await verifySignature(body, sig, undefined)).toBe(false)
  })
})
