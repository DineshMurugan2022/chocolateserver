import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import User from '../models/User.js';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import type { AuthRequest } from '../types/requests.js';

const generateToken = (id: string) => {
  return jwt.sign({ id }, config.jwt_secret, { expiresIn: '14d', algorithm: 'HS256' });
};

const getCookieOptions = () => ({
  httpOnly: true,
  secure: config.node_env === 'production',
  sameSite: (config.node_env === 'production' ? 'none' : 'lax') as 'none' | 'lax',
});

const setTokenCookie = (res: Response, token: string) => {
  res.cookie('token', token, {
    ...getCookieOptions(),
    maxAge: 14 * 24 * 60 * 60 * 1000,
  });
};

export const register = async (req: Request, res: Response) => {
  const { name, password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  try {
    const userExists = await User.findOne({ email });
    if (userExists) return res.status(400).json({ message: 'User already exists' });

    const user = await User.create({ name, email, password });
    const userId = user._id.toString();
    const token = generateToken(userId);
    setTokenCookie(res, token);
    res.status(201).json({
      _id: userId,
      name: user.name,
      email: user.email,
      role: user.role,
    });
  } catch (error: unknown) {
    logger.error('Register Error:', error);
    res.status(500).json({ message: 'Registration failed' });
  }
};

export const login = async (req: Request, res: Response) => {
  const { password } = req.body;
  const email = String(req.body.email || '').trim().toLowerCase();
  try {
    const user = await User.findOne({ email });
    if (user && (await bcrypt.compare(password, user.password))) {
      const userId = user._id.toString();
      const token = generateToken(userId);
      setTokenCookie(res, token);
      res.json({
        _id: userId,
        name: user.name,
        email: user.email,
        role: user.role,
      });
    } else {
      res.status(401).json({ message: 'Invalid email or password' });
    }
  } catch (error: unknown) {
    logger.error('Login Error:', error);
    res.status(500).json({ message: 'Login failed' });
  }
};

export const getMe = (req: AuthRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Not authorized' });
  }
  res.status(200).json({
    _id: req.user._id.toString(),
    name: req.user.name,
    email: req.user.email,
    role: req.user.role,
  });
};

export const logout = (_req: Request, res: Response) => {
  res.cookie('token', '', {
    ...getCookieOptions(),
    expires: new Date(0),
  });
  res.status(200).json({ message: 'Logged out successfully' });
};
