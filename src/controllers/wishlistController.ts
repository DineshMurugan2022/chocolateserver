import type { Response } from 'express';
import { Types } from 'mongoose';
import User from '../models/User.js';
import { AppError, BadRequestError, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import type { AuthRequest } from '../types/requests.js';

type ToggleWishlistBody = { productId: string };

const sendWishlistError = (res: Response, error: unknown, fallback: string) => {
  const status = error instanceof AppError ? error.statusCode : 500;
  const message = error instanceof Error ? error.message : fallback;
  res.status(status).json({ message });
};

export const getWishlist = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?._id;
    if (!userId) throw new UnauthorizedError('Authentication required');

    const user = await User.findById(userId).populate('wishlist');
    if (!user) throw new NotFoundError('User profile not found');

    res.status(200).json(user.wishlist);
  } catch (error: unknown) {
    sendWishlistError(res, error, 'Internal Server Error during wishlist retrieval');
  }
};

export const toggleWishlist = async (
  req: AuthRequest<ToggleWishlistBody>,
  res: Response
) => {
  try {
    const { productId } = req.body;
    const userId = req.user?._id;

    if (!userId) throw new UnauthorizedError('Authentication required');
    if (!productId || !Types.ObjectId.isValid(productId)) {
      throw new BadRequestError('Valid product identifier is required');
    }

    const user = await User.findById(userId);
    if (!user) throw new NotFoundError('User profile not found');

    const productObjectId = new Types.ObjectId(productId);
    const wishlist = user.wishlist || [];
    const itemIndex = wishlist.findIndex((id) => id.toString() === productId);

    if (itemIndex === -1) {
      wishlist.push(productObjectId as any);
    } else {
      wishlist.splice(itemIndex, 1);
    }

    user.wishlist = wishlist;
    await user.save();

    const updatedUser = await User.findById(userId).populate('wishlist');
    res.status(200).json(updatedUser?.wishlist || []);
  } catch (error: unknown) {
    sendWishlistError(res, error, 'Internal Server Error during wishlist modification');
  }
};
