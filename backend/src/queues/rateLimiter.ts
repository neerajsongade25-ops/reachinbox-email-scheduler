import { redis } from '../config/redis';

export function getHourWindowKey(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const h = String(date.getUTCHours()).padStart(2, '0');
  return `${y}-${m}-${d}-${h}`;
}

export function getNextHourStartMs(now: Date = new Date()): number {
  const next = new Date(now.getTime());
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(next.getUTCHours() + 1);
  return next.getTime();
}

// Atomic check-and-increment for hourly limit
const INCREMENT_HOURLY_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local limit = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])

if current >= limit then
  return {0, current}
end

local updated = redis.call('INCR', KEYS[1])
if updated == 1 then
  redis.call('EXPIRE', KEYS[1], ttl)
end
return {1, updated}
`;

// Atomic per-sender minimum delay reservation
// Returns {reserved (1/0), waitMs}
const RESERVE_THROTTLE_LUA = `
local now = tonumber(ARGV[1])
local minDelay = tonumber(ARGV[2])
local maxInlineWait = tonumber(ARGV[3])

local nextAllowed = tonumber(redis.call('GET', KEYS[1]) or '0')
local slot = now
if nextAllowed > now then
  slot = nextAllowed
end

local waitMs = slot - now
if waitMs > maxInlineWait then
  return {0, waitMs}
end

local newNextAllowed = slot + minDelay
local ttlMs = math.max(minDelay * 2 + waitMs, 60000)
redis.call('SET', KEYS[1], tostring(newNextAllowed), 'PX', ttlMs)
return {1, waitMs}
`;

export async function isHourlyLimitReached(
  senderId: string,
  hourlyLimit: number
): Promise<{ reached: boolean; currentCount: number; hourKey: string }> {
  const hourKey = getHourWindowKey();
  const key = `rate:sender:${senderId}:${hourKey}`;
  const raw = await redis.get(key);
  const currentCount = raw ? Number(raw) : 0;

  return {
    reached: currentCount >= hourlyLimit,
    currentCount,
    hourKey,
  };
}

export async function claimHourlySlot(
  senderId: string,
  hourlyLimit: number
): Promise<{ allowed: boolean; count: number; hourKey: string }> {
  const hourKey = getHourWindowKey();
  const key = `rate:sender:${senderId}:${hourKey}`;

  // TTL = 75 minutes so the key outlives the current hour cleanly
  const result = (await redis.eval(
    INCREMENT_HOURLY_LUA,
    1,
    key,
    String(hourlyLimit),
    '4500'
  )) as [number, number];

  return {
    allowed: Number(result[0]) === 1,
    count: Number(result[1]),
    hourKey,
  };
}

export async function releaseHourlySlot(senderId: string, hourKey: string): Promise<void> {
  const key = `rate:sender:${senderId}:${hourKey}`;
  const val = await redis.decr(key);
  if (val < 0) {
    await redis.set(key, '0', 'EX', 4500);
  }
}

export async function reserveSenderDelaySlot(
  senderId: string,
  minDelayMs: number,
  maxInlineWaitMs = 10000
): Promise<{ reserved: boolean; waitMs: number }> {
  if (minDelayMs <= 0) {
    return { reserved: true, waitMs: 0 };
  }

  const key = `throttle:sender:${senderId}:next_allowed_at`;
  const result = (await redis.eval(
    RESERVE_THROTTLE_LUA,
    1,
    key,
    String(Date.now()),
    String(minDelayMs),
    String(maxInlineWaitMs)
  )) as [number, number];

  return {
    reserved: Number(result[0]) === 1,
    waitMs: Number(result[1]),
  };
}

/**
 * Distributes overflow jobs evenly into the next available hour windows
 * while preserving order and respecting hourlyLimit + delayBetweenMs.
 */
export async function computeNextAvailableSlotMs(
  senderId: string,
  hourlyLimit: number,
  delayBetweenMs: number
): Promise<number> {
  const baseNextHourMs = getNextHourStartMs();
  const nextHourKey = getHourWindowKey(new Date(baseNextHourMs));
  const counterKey = `reschedule:sender:${senderId}:${nextHourKey}`;

  const slotNumber = await redis.incr(counterKey);
  if (slotNumber === 1) {
    await redis.expire(counterKey, 7200);
  }

  const zeroBased = slotNumber - 1;
  const extraHours = Math.floor(zeroBased / Math.max(1, hourlyLimit));
  const positionInHour = zeroBased % Math.max(1, hourlyLimit);

  // Small 1s buffer past the exact top of the hour to avoid clock skew
  const spacingMs = Math.max(delayBetweenMs, 1000);
  return baseNextHourMs + 1000 + extraHours * 3600_000 + positionInHour * spacingMs;
}

/**
 * Returns true only once per sender per hour window so Slack isn't spammed
 * when 1000+ jobs hit the rate limit simultaneously.
 */
export async function shouldNotifyRateLimitHit(
  senderId: string,
  hourKey: string
): Promise<boolean> {
  const dedupKey = `slack:ratelimit_notified:${senderId}:${hourKey}`;
  const set = await redis.set(dedupKey, '1', 'EX', 4500, 'NX');
  return set === 'OK';
}