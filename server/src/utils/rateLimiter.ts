import type { NextFunction, Request, Response } from 'express';

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
}

/**
 * Lightweight in-memory sliding-window rate limiter middleware.
 * Protects team/hosted deployments without requiring external Redis infrastructure.
 */
export function createRateLimiter(options: RateLimiterOptions) {
  const windowMs = Math.max(1000, options.windowMs);
  const maxRequests = Math.max(1, options.maxRequests);
  const buckets = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/health' || req.path === '/api/health') {
      next();
      return;
    }

    const now = Date.now();
    const cutoff = now - windowMs;
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const timestamps = buckets.get(key) ?? [];
    const active = timestamps.filter((t) => t > cutoff);

    if (active.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((active[0]! + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: `Rate limit exceeded (${maxRequests} requests per ${Math.round(windowMs / 1000)}s). Retry in ${retryAfterSec}s.`,
      });
      return;
    }

    active.push(now);
    buckets.set(key, active);

    // Occasional stale-key sweep to keep memory bounded
    if (buckets.size > 2000) {
      for (const [ipKey, list] of buckets.entries()) {
        if (list.length === 0 || list[list.length - 1]! <= cutoff) {
          buckets.delete(ipKey);
        }
      }
    }

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - active.length)));
    next();
  };
}
