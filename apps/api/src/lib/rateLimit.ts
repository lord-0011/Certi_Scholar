import type { NextFunction, Request, Response } from 'express';
import { Redis } from 'ioredis';
import { HttpError } from './errors.js';

/**
 * Fixed-window counters for rate limits. The API uses Redis so every API process shares the counts; tests and the
 * inline queue use memory.
 */
export interface LimitStore {
  /** Adds one to the counter and returns the new count and the milliseconds until the window resets. */
  hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
  /** The current count without adding to it. */
  peek(key: string): Promise<{ count: number; resetMs: number }>;
  reset(key: string): Promise<void>;
}

export class MemoryLimitStore implements LimitStore {
  private counters = new Map<string, { count: number; until: number }>();
  private live(key: string) {
    const c = this.counters.get(key);
    if (c && c.until <= Date.now()) this.counters.delete(key);
    return this.counters.get(key);
  }
  async hit(key: string, windowMs: number) {
    const c = this.live(key) ?? { count: 0, until: Date.now() + windowMs };
    c.count++;
    this.counters.set(key, c);
    return { count: c.count, resetMs: c.until - Date.now() };
  }
  async peek(key: string) {
    const c = this.live(key);
    return { count: c?.count ?? 0, resetMs: c ? c.until - Date.now() : 0 };
  }
  async reset(key: string) {
    this.counters.delete(key);
  }
}

export class RedisLimitStore implements LimitStore {
  constructor(private redis: Redis) {}
  async hit(key: string, windowMs: number) {
    const k = `ratelimit:${key}`;
    const [[, count], , [, ttl]] = (await this.redis.multi().incr(k).pexpire(k, windowMs, 'NX').pttl(k).exec()) as Array<[unknown, number]>;
    return { count, resetMs: Math.max(0, ttl) };
  }
  async peek(key: string) {
    const k = `ratelimit:${key}`;
    const [[, value], [, ttl]] = (await this.redis.multi().get(k).pttl(k).exec()) as Array<[unknown, string | null | number]>;
    return { count: Number(value ?? 0), resetMs: Math.max(0, Number(ttl)) };
  }
  async reset(key: string) {
    await this.redis.del(`ratelimit:${key}`);
  }
}

let store: LimitStore = new MemoryLimitStore();
export const setLimitStore = (s: LimitStore) => (store = s);
export const limitStore = () => store;

export const tooManyRequests = (res: Response, resetMs: number, message: string) => {
  res.set('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
  return new HttpError(429, 'rate_limited', message);
};

const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

/** Middleware: at most `max` requests per `windowMs` for each key the request maps to (for example the user). */
export const rateLimit =
  (name: string, max: () => number, windowMs: () => number, keyOf: (req: Request) => string) =>
  async (req: Request, res: Response, next: NextFunction) => {
    const { count, resetMs } = await store.hit(`${name}:${keyOf(req)}`, windowMs());
    if (count > max()) throw tooManyRequests(res, resetMs, `Too many requests. Try again in ${minutes(resetMs)} minute${minutes(resetMs) === 1 ? '' : 's'}.`);
    next();
  };

export const minutesText = minutes;
