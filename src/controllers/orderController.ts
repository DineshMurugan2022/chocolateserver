import type { Request, Response } from 'express';
import mongoose, { type Types } from 'mongoose';
import Razorpay from 'razorpay';
import crypto from 'crypto';
import Order, { type IOrder } from '../models/Order.js';
import Product from '../models/Product.js';
import { config } from '../config.js';
import type { AuthRequest } from '../types/requests.js';
import type { SubscriptionTier } from '../types/shared.js';
import { AppError, BadRequestError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

type CartItemInput = {
  product?: string;
  subscriptionTier?: SubscriptionTier;
  quantity?: number;
  name?: string;
};

type OrderItem = {
  product?: Types.ObjectId | string;
  subscriptionTier?: SubscriptionTier;
  name: string;
  price: number;
  quantity: number;
};

type ShippingAddress = {
  name: string;
  email: string;
  phoneNumber: string;
  address: string;
  city: string;
  postalCode: string;
};

type OrderStatus = 'pending' | 'processing' | 'completed' | 'cancelled' | 'paid';

type RazorpayOrderBody = {
  items: CartItemInput[];
  receipt?: string;
  shippingAddress?: ShippingAddress;
};

type VerifyPaymentBody = {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
};

type UpdateOrderStatusBody = {
  status: OrderStatus;
};

const SUBSCRIPTION_TIERS: Record<SubscriptionTier, { name: string; price: number }> = {
  bronze: { name: 'Bronze Box (Monthly)', price: 3000 },
  silver: { name: 'Silver Box (Monthly)', price: 5000 },
  gold: { name: 'Gold Box (Monthly)', price: 10000 },
};

const getRazorpayClient = () => {
  if (!config.razorpay.key_id || !config.razorpay.key_secret) {
    throw new AppError('Razorpay credentials are not configured on the server', 500);
  }
  return new Razorpay({
    key_id: config.razorpay.key_id,
    key_secret: config.razorpay.key_secret,
  });
};

export const extractErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const errObj = error as { error?: { description?: string }; description?: string; message?: string };
    if (errObj.error?.description) return errObj.error.description;
    if (errObj.description) return errObj.description;
    if (errObj.message) return errObj.message;
    try {
      return JSON.stringify(error);
    } catch {
      return 'Unknown error';
    }
  }
  return 'Unknown error';
};

export const verifyRazorpaySignature = (
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string
): boolean => {
  const expected = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
};

const updateProductStock = async (items: OrderItem[], session?: mongoose.ClientSession) => {
  const decremented: Array<{ product: Types.ObjectId | string; quantity: number }> = [];
  try {
    for (const item of items) {
      if (!item.product) continue;
      const updated = await Product.findOneAndUpdate(
        { _id: item.product, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
        { new: true, session: session ?? null }
      );
      if (!updated) {
        throw new BadRequestError(`Insufficient stock for product: ${item.name}`);
      }
      decremented.push({ product: item.product, quantity: item.quantity });
    }
  } catch (err) {
    // Roll back manually when running without a multi-document transaction (standalone MongoDB)
    if (!session) {
      for (const prev of decremented) {
        await Product.findByIdAndUpdate(prev.product, { $inc: { stock: prev.quantity } });
      }
    }
    throw err;
  }
};

const isStandaloneTransactionError = (err: unknown): boolean => {
  const msg = extractErrorMessage(err);
  return (err as { code?: number })?.code === 20 || msg.includes('Transaction numbers are only allowed on a replica set');
};

export const createRazorpayOrder = async (req: AuthRequest<RazorpayOrderBody>, res: Response) => {
  try {
    const { items, receipt, shippingAddress } = req.body;
    if (!req.user?._id) return res.status(401).json({ message: 'Authentication required' });

    const razorpay = getRazorpayClient();

    let calculatedAmount = 0;
    const orderItems: OrderItem[] = [];
    for (const item of items) {
      const quantity = Number(item.quantity || 1);
      if (item.subscriptionTier) {
        const tier = SUBSCRIPTION_TIERS[item.subscriptionTier];
        if (!tier) throw new BadRequestError(`Invalid subscription tier: ${item.subscriptionTier}`);
        calculatedAmount += tier.price * quantity;
        orderItems.push({
          subscriptionTier: item.subscriptionTier,
          name: tier.name,
          price: tier.price,
          quantity,
        });
        continue;
      }

      if (!item.product) throw new BadRequestError('Order item is missing product ID');
      const product = await Product.findById(item.product);
      if (!product) throw new BadRequestError(`Product ${item.name || item.product} not found`);
      if (product.stock < quantity) throw new BadRequestError(`Insufficient stock for product: ${product.name}`);

      calculatedAmount += product.price * quantity;
      orderItems.push({
        product: product._id,
        name: product.name,
        price: product.price,
        quantity,
      });
    }

    const amountInPaise = Math.round(calculatedAmount * 100);
    if (amountInPaise < 100) {
      throw new BadRequestError('Order total must be at least ₹1');
    }

    const order = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: receipt || `receipt_${Date.now()}`,
    });

    const pendingOrder = await Order.create({
      user: req.user._id,
      items: orderItems,
      totalPrice: calculatedAmount,
      status: 'pending',
      razorpay_order_id: order.id,
      ...(shippingAddress ? { shippingAddress } : {}),
    });

    res.status(200).json({
      order,
      orderId: (pendingOrder as IOrder)._id,
      razorpayOrderId: order.id,
    });
  } catch (error: unknown) {
    logger.error('Razorpay Order Error:', error);
    const status = error instanceof AppError ? error.statusCode : 500;
    res.status(status).json({ message: 'Error creating Razorpay order', error: extractErrorMessage(error) });
  }
};

export const verifyPayment = async (
  req: AuthRequest<VerifyPaymentBody>,
  res: Response
) => {
  try {
    if (!req.user?._id) {
      return res.status(401).json({ status: 'failure', message: 'Authentication required' });
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ status: 'failure', message: 'Razorpay payment details are required' });
    }

    if (!config.razorpay.key_secret) {
      return res.status(500).json({ status: 'failure', message: 'Razorpay secret is not configured on the server' });
    }

    if (!verifyRazorpaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature, config.razorpay.key_secret)) {
      return res.status(400).json({ status: 'failure', message: 'Invalid payment signature' });
    }

    const existingOrder = await Order.findOne({ razorpay_order_id, user: req.user._id }) as IOrder | null;
    if (!existingOrder) {
      return res.status(404).json({ status: 'failure', message: 'Order not found' });
    }

    if (existingOrder.status === 'paid') {
      return res.status(200).json({ status: 'success', order: existingOrder });
    }

    let savedOrder: IOrder;
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await updateProductStock(existingOrder.items as OrderItem[], session);
      existingOrder.razorpay_payment_id = razorpay_payment_id;
      existingOrder.status = 'paid';
      savedOrder = await existingOrder.save({ session });
      await session.commitTransaction();
    } catch (txErr) {
      if (session.inTransaction()) await session.abortTransaction();
      if (!isStandaloneTransactionError(txErr)) throw txErr;

      // Fallback for standalone MongoDB instances (e.g. local Docker without replica set)
      await updateProductStock(existingOrder.items as OrderItem[]);
      existingOrder.razorpay_payment_id = razorpay_payment_id;
      existingOrder.status = 'paid';
      savedOrder = await existingOrder.save();
    } finally {
      await session.endSession();
    }

    const io = req.app.get('socketio');
    if (io) {
      io.emit('newOrder', savedOrder);
      if (savedOrder.items?.[0] && savedOrder.shippingAddress) {
        io.emit('newSale', {
          productName: savedOrder.items[0].name,
          customerName: savedOrder.shippingAddress.name,
        });
      }
    }

    res.status(200).json({ status: 'success', order: savedOrder });
  } catch (error: unknown) {
    logger.error('Payment Verification Error:', error);
    const status = error instanceof AppError ? error.statusCode : 400;
    res.status(status).json({ status: 'failure', message: extractErrorMessage(error) });
  }
};

export const getOrders = async (req: Request, res: Response) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const orders = await Order.find()
      .populate('user', 'name email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);
    res.json(orders);
  } catch (error: unknown) {
    res.status(500).json({ message: 'Error fetching orders', error: extractErrorMessage(error) });
  }
};

export const getUserOrders = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user?._id) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    const orders = await Order.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(100);
    res.json(orders);
  } catch (error: unknown) {
    res.status(500).json({ message: 'Error fetching user orders', error: extractErrorMessage(error) });
  }
};

export const updateOrderStatus = async (
  req: Request<{ id: string }, unknown, UpdateOrderStatusBody>,
  res: Response
) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const order = await Order.findByIdAndUpdate(id, { status }, { new: true })
      .populate('user', 'name email');

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    res.json(order);
  } catch (error: unknown) {
    res.status(500).json({ message: 'Error updating order status', error: extractErrorMessage(error) });
  }
};
