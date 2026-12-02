import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import Product from '../models/Product.js';
import { uploadImage } from '../utils/cloudinary.js';
import { getCache, setCache, deleteCache } from '../utils/cache.js';
import { AppError, NotFoundError, BadRequestError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

type ProductQuery = {
  $or?: Array<{
    name?: { $regex: string; $options: 'i' };
    description?: { $regex: string; $options: 'i' };
  }>;
  category?: string;
  price?: { $gte?: number; $lte?: number };
  brand?: { $regex: string; $options: 'i' } | string;
  events?: { $in: string[] } | string;
};

import { config } from '../config.js';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const sendControllerError = (res: Response, error: unknown) => {
  const status = error instanceof AppError ? error.statusCode : 500;
  const message =
    error instanceof AppError || config.node_env !== 'production'
      ? error instanceof Error
        ? error.message
        : 'Unknown error'
      : 'Internal server error';
  res.status(status).json({ message });
};

export const getProducts = async (req: Request, res: Response) => {
  try {
    const { search, category, minPrice, maxPrice, sort, brand, event, limit: rawLimit, page: rawPage } = req.query;
    const searchValue = typeof search === 'string' ? search : undefined;
    const categoryValue = typeof category === 'string' ? category : undefined;
    const minPriceValue = typeof minPrice === 'string' ? minPrice : undefined;
    const maxPriceValue = typeof maxPrice === 'string' ? maxPrice : undefined;
    const sortValue = typeof sort === 'string' ? sort : undefined;
    const brandValue = typeof brand === 'string' ? brand : undefined;
    const eventValue = typeof event === 'string' ? event : undefined;
    const limit = Math.min(Math.max(Number(rawLimit) || 200, 1), 500);
    const page = Math.max(Number(rawPage) || 1, 1);

    const isDefaultQuery =
      !searchValue && !categoryValue && !minPriceValue && !maxPriceValue && !sortValue && !brandValue && !eventValue && !rawLimit && !rawPage;

    if (isDefaultQuery) {
      const cachedProducts = await getCache('products');
      if (cachedProducts) {
        return res.status(200).json(cachedProducts);
      }
    }

    const query: ProductQuery = {};
    if (searchValue) {
      const safeSearch = escapeRegex(searchValue);
      query.$or = [
        { name: { $regex: safeSearch, $options: 'i' } },
        { description: { $regex: safeSearch, $options: 'i' } },
      ];
    }
    if (categoryValue) query.category = categoryValue;
    if (brandValue) query.brand = brandValue;
    if (eventValue) query.events = { $in: [eventValue] };
    if (minPriceValue || maxPriceValue) {
      const min = minPriceValue ? Number(minPriceValue) : undefined;
      const max = maxPriceValue ? Number(maxPriceValue) : undefined;
      if ((min !== undefined && !Number.isNaN(min)) || (max !== undefined && !Number.isNaN(max))) {
        query.price = {};
        if (min !== undefined && !Number.isNaN(min)) query.price.$gte = min;
        if (max !== undefined && !Number.isNaN(max)) query.price.$lte = max;
      }
    }

    let sortOption: Record<string, 1 | -1> = { createdAt: -1 };
    if (sortValue === 'priceLow') sortOption = { price: 1 };
    if (sortValue === 'priceHigh') sortOption = { price: -1 };
    if (sortValue === 'name') sortOption = { name: 1 };

    const products = await Product.find(query)
      .sort(sortOption)
      .skip((page - 1) * limit)
      .limit(limit);

    if (isDefaultQuery) {
      await setCache('products', products, 3600);
    }

    res.status(200).json(products);
  } catch (error: unknown) {
    logger.error('Error fetching products:', error);
    sendControllerError(res, error);
  }
};

export const getProductById = async (req: Request<{ id: string }>, res: Response) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new BadRequestError('Invalid Product ID format');
    }
    const product = await Product.findById(req.params.id);
    if (!product) throw new NotFoundError('Product not found');
    res.status(200).json(product);
  } catch (error: unknown) {
    sendControllerError(res, error);
  }
};

export const getRelatedProducts = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new BadRequestError('Invalid Product ID format');
    }
    const product = await Product.findById(id);
    if (!product) throw new NotFoundError('Product not found');

    const related = await Product.find({
      category: product.category,
      _id: { $ne: product._id },
    }).limit(4);

    res.status(200).json(related);
  } catch (error: unknown) {
    sendControllerError(res, error);
  }
};

export const createProduct = async (req: Request, res: Response) => {
  try {
    const product = { ...req.body };
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;

    if (files?.image?.[0]) {
      product.image = await uploadImage(files.image[0].buffer);
    }

    const galleryUrls: string[] = [];
    if (files?.images) {
      for (const file of files.images) {
        const url = await uploadImage(file.buffer);
        galleryUrls.push(url as string);
      }
    }
    if (req.body.images) {
      const existingImages = Array.isArray(req.body.images) ? req.body.images : [req.body.images];
      galleryUrls.push(...existingImages.filter((url: unknown): url is string => typeof url === 'string'));
    }
    product.images = galleryUrls;

    const newProduct = new Product(product);
    await newProduct.save();

    await deleteCache('products');

    const io = req.app.get('socketio');
    if (io) io.emit('productCreated', newProduct);

    res.status(201).json(newProduct);
  } catch (error: unknown) {
    logger.error('Create Product Error:', error);
    sendControllerError(res, error);
  }
};

export const updateProduct = async (req: Request<{ id: string }>, res: Response) => {
  const { id } = req.params;
  const product = { ...req.body };
  const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;

  delete product._id;
  delete product.__v;
  delete product.createdAt;
  delete product.updatedAt;

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new BadRequestError('Invalid Product ID format');
    }

    if (files?.image?.[0]) {
      product.image = await uploadImage(files.image[0].buffer);
    }

    const hasGalleryUpdate = Boolean(files?.images?.length) || req.body.images !== undefined;
    if (hasGalleryUpdate) {
      const galleryUrls: string[] = [];
      if (files?.images) {
        for (const file of files.images) {
          const url = await uploadImage(file.buffer);
          galleryUrls.push(url as string);
        }
      }
      if (req.body.images) {
        const existingImages = Array.isArray(req.body.images) ? req.body.images : [req.body.images];
        galleryUrls.push(...existingImages.filter((url: unknown): url is string => typeof url === 'string'));
      }
      product.images = galleryUrls;
    }

    const updatedProduct = await Product.findByIdAndUpdate(id, product, { new: true });
    if (!updatedProduct) throw new NotFoundError('Product not found');

    await deleteCache('products');

    try {
      const io = req.app.get('socketio');
      if (io) io.emit('productUpdated', updatedProduct);
    } catch (socketErr) {
      logger.warn('Socket.io Emit Error (non-fatal):', socketErr);
    }

    res.status(200).json(updatedProduct);
  } catch (error: unknown) {
    logger.error('Update Product Error:', error);
    sendControllerError(res, error);
  }
};

export const deleteProduct = async (req: Request<{ id: string }>, res: Response) => {
  const { id } = req.params;
  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new BadRequestError('Invalid Product ID format');
    }
    const deletedProduct = await Product.findByIdAndDelete(id);
    if (!deletedProduct) throw new NotFoundError('Product not found');

    await deleteCache('products');

    const io = req.app.get('socketio');
    if (io) io.emit('productDeleted', id);

    res.status(200).json({ message: 'Product deleted successfully' });
  } catch (error: unknown) {
    logger.error('Delete Product Error:', error);
    sendControllerError(res, error);
  }
};
