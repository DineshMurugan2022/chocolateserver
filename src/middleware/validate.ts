import type { Request, Response, NextFunction } from 'express';
import { type ZodTypeAny, ZodError } from 'zod';
import { logger } from '../utils/logger.js';

export const validate = (schema: ZodTypeAny) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = (await schema.parseAsync({
        body: req.body,
        query: req.query,
        params: req.params,
      })) as { body?: unknown };

      if (parsed && typeof parsed === 'object' && parsed.body !== undefined) {
        req.body = parsed.body;
      }

      next();
    } catch (error: unknown) {
      if (error instanceof ZodError) {
        logger.warn(`Validation failed: ${req.method} ${req.path}`, { issues: error.issues });
        return res.status(400).json({
          status: 'error',
          message: 'Validation failed',
          details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
        });
      }
      next(error);
    }
  };
};
