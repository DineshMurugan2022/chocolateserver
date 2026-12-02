import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test_secret_123456';
});

vi.mock('mongoose', async (importOriginal) => {
  const actual = await importOriginal<typeof import('mongoose')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      connection: { ...actual.default.connection, readyState: 1, close: vi.fn() },
    },
  };
});

import { app } from '../src/index.js';
import { verifyRazorpaySignature, extractErrorMessage } from '../src/controllers/orderController.js';
import { orderCreateSchema } from '../src/validations/orderSchema.js';
import { registerSchema } from '../src/validations/authSchema.js';
import { escapeHtml } from '../src/utils/mailer.js';
import { isOriginAllowed } from '../src/config.js';
import { validate } from '../src/middleware/validate.js';
import { z } from 'zod';

describe('Razorpay & order security', () => {
  it('verifies valid Razorpay signatures and rejects tampered or wrong-length ones', () => {
    const secret = 'test_secret_key';
    const orderId = 'order_123';
    const paymentId = 'pay_456';
    const validSig = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

    expect(verifyRazorpaySignature(orderId, paymentId, validSig, secret)).toBe(true);
    expect(verifyRazorpaySignature(orderId, paymentId, 'short', secret)).toBe(false);
    expect(verifyRazorpaySignature(orderId, 'pay_tampered', validSig, secret)).toBe(false);
  });

  it('extracts descriptions from Razorpay plain error objects', () => {
    const rzpErr = { statusCode: 401, error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } };
    expect(extractErrorMessage(rzpErr)).toBe('Authentication failed');
    expect(extractErrorMessage(new Error('DB down'))).toBe('DB down');
  });

  it('validates product ObjectIds and subscription tiers while rejecting fake IDs', () => {
    const baseShipping = {
      name: 'Alice',
      email: 'alice@example.com',
      phoneNumber: '9876543210',
      address: '123 Cocoa Lane',
      city: 'Chennai',
      postalCode: '600001',
    };

    expect(
      orderCreateSchema.safeParse({
        body: { items: [{ product: '507f1f77bcf86cd799439011', quantity: 2 }], shippingAddress: baseShipping },
      }).success
    ).toBe(true);

    expect(
      orderCreateSchema.safeParse({
        body: { items: [{ subscriptionTier: 'silver', quantity: 1 }], shippingAddress: baseShipping },
      }).success
    ).toBe(true);

    expect(
      orderCreateSchema.safeParse({
        body: { items: [{ product: 'unified-box-12345', quantity: 1 }], shippingAddress: baseShipping },
      }).success
    ).toBe(false);
  });

  it('disables unpaid POST /api/orders and protects /api/orders/razorpay/order', async () => {
    const unpaidRes = await request(app).post('/api/orders').send({});
    expect(unpaidRes.status).toBe(404);

    const unauthRes = await request(app).post('/api/orders/razorpay/order').send({});
    expect(unauthRes.status).toBe(401);
  });
});

describe('Auth, CORS, and Mailer', () => {
  it('clears auth cookie with matching security attributes on /api/auth/logout', async () => {
    const res = await request(app).post('/api/auth/logout');
    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie']?.[0] || '';
    expect(setCookie).toContain('token=;');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
  });

  it('escapes HTML tags in inquiry/contact email inputs', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  });

  it('allows trusted origins and blocks untrusted origins', () => {
    expect(isOriginAllowed('https://chocolate1-gamma.vercel.app')).toBe(true);
    expect(isOriginAllowed('https://evil.example.com')).toBe(false);
  });

  it('requires 8+ char passwords on register and blocks unauthenticated /api/auth/me', async () => {
    expect(
      registerSchema.safeParse({
        body: { name: 'Bob', email: 'Bob@Example.com', password: 'short' },
      }).success
    ).toBe(false);

    const parsed = registerSchema.safeParse({
      body: { name: 'Bob', email: '  Bob@Example.com ', password: 'strongpassword1' },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.body.email).toBe('bob@example.com');

    const meRes = await request(app).get('/api/auth/me');
    expect(meRes.status).toBe(401);
  });

  it('strips unknown fields in validate middleware to prevent mass assignment', async () => {
    const schema = z.object({ body: z.object({ name: z.string() }) });
    const req: any = { body: { name: 'Truffle', role: 'admin', rating: 5 }, query: {}, params: {} };
    const next = vi.fn();
    await validate(schema)(req, {} as any, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.body).toEqual({ name: 'Truffle' });
  });
});
