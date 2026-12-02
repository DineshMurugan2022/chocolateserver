import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import Review from '../models/Review.js';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import type { AuthRequest } from '../types/requests.js';

type AddReviewParams = { productId: string };
type AddReviewBody = { rating: number; comment: string };

export const addReview = async (
  req: AuthRequest<AddReviewBody, AddReviewParams>,
  res: Response
) => {
  try {
    const { productId } = req.params;
    const { rating, comment } = req.body;
    const userId = req.user?._id?.toString();
    if (!userId) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({ message: 'Invalid Product ID format' });
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const existingReview = await Review.findOne({ user: userId, product: productId });
    if (existingReview) {
      return res.status(400).json({ message: 'You have already reviewed this product' });
    }

    const hasPurchased = await Order.findOne({
      user: userId,
      status: 'paid',
      'items.product': productId,
    });

    const review = new Review({
      user: userId,
      product: productId,
      rating,
      comment,
      isVerified: !!hasPurchased,
    });

    await review.save();

    const [stats] = await Review.aggregate([
      { $match: { product: product._id } },
      {
        $group: {
          _id: '$product',
          numReviews: { $sum: 1 },
          avgRating: { $avg: '$rating' },
        },
      },
    ]);

    if (stats) {
      await Product.findByIdAndUpdate(product._id, {
        rating: parseFloat(stats.avgRating.toFixed(1)),
        reviews: stats.numReviews,
      });
    }

    res.status(201).json(review);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ message });
  }
};

export const getProductReviews = async (req: Request<{ productId: string }>, res: Response) => {
  try {
    const { productId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({ message: 'Invalid Product ID format' });
    }
    const reviews = await Review.find({ product: productId })
      .populate('user', 'name')
      .sort({ createdAt: -1 });

    res.json(reviews);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    res.status(500).json({ message });
  }
};
