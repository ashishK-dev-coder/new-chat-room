import webpush from 'web-push';
import { getRedisClient, isRedisWritable, markRedisNonWritable } from '@/lib/redis';

export const VAPID_PUBLIC_KEY =
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ||
  'BJoR3CU5b1ewC5Wl_6bivArwSQW3hI_WweyJfqYHEU-3olmFPExu6sHgxOhhsc6GucQ_5NmHa4w30ueVW4Rvdk0';

export const VAPID_PRIVATE_KEY =
  process.env.VAPID_PRIVATE_KEY ||
  'WxIguBwg-eFiYM8UZ4sTc0sQp28BXTHMrcX9xh8zSh8';

export const VAPID_SUBJECT =
  process.env.VAPID_SUBJECT ||
  'mailto:admin@local-document-sync.internal';

try {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
} catch (e) {
  console.warn('VAPID initialization notice:', e);
}

// Multi-device in-memory subscription cache: roomId:authorId -> Map<endpoint, PushSubscription>
const inMemorySubscriptions = new Map<string, Map<string, webpush.PushSubscription>>();

async function loadAuthorSubsFromStore(
  roomId: string,
  authorId: string
): Promise<Map<string, webpush.PushSubscription>> {
  const key = `${roomId}:${authorId}`;
  const merged = new Map<string, webpush.PushSubscription>();

  // Start with whatever is in memory first
  const memSubs = inMemorySubscriptions.get(key);
  if (memSubs) {
    memSubs.forEach((s, ep) => merged.set(ep, s));
  }

  // Always hydrate from Redis so multi-instance Lambdas never hold stale device lists
  const redis = getRedisClient();
  if (redis) {
    try {
      const raw = await redis.get<string | object>(`room:${roomId}:push:${authorId}`);
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const list: webpush.PushSubscription[] = Array.isArray(parsed) ? parsed : [parsed];
        // Redis is the canonical source when available; merge in case memory has newer local item
        const redisMap = new Map<string, webpush.PushSubscription>();
        for (const s of list) {
          if (s && s.endpoint) redisMap.set(s.endpoint, s);
        }
        inMemorySubscriptions.set(key, redisMap);
        return redisMap;
      } else {
        // Redis key doesn't exist (empty/deleted)
        const emptyMap = new Map<string, webpush.PushSubscription>();
        inMemorySubscriptions.set(key, emptyMap);
        return emptyMap;
      }
    } catch {
      // Fallback to in-memory map on Redis read error
    }
  }

  inMemorySubscriptions.set(key, merged);
  return merged;
}

async function persistAuthorSubs(
  roomId: string,
  authorId: string,
  authorSubs: Map<string, webpush.PushSubscription>
): Promise<void> {
  const key = `${roomId}:${authorId}`;
  inMemorySubscriptions.set(key, authorSubs);

  const redis = getRedisClient();
  if (redis && isRedisWritable()) {
    try {
      const subsList = Array.from(authorSubs.values());
      if (subsList.length > 0) {
        await redis.set(`room:${roomId}:push:${authorId}`, JSON.stringify(subsList), {
          ex: 30 * 24 * 3600, // 30 days
        });
      } else {
        await redis.del(`room:${roomId}:push:${authorId}`);
      }
    } catch (err) {
      markRedisNonWritable(err);
    }
  }
}

export async function removeEndpointFromAuthor(
  roomId: string,
  authorId: string,
  endpoint: string
): Promise<void> {
  if (!endpoint) return;
  const subs = await loadAuthorSubsFromStore(roomId, authorId);
  if (subs.has(endpoint)) {
    subs.delete(endpoint);
    await persistAuthorSubs(roomId, authorId, subs);
  }
}

export async function savePushSubscription(
  roomId: string,
  authorId: string,
  subscription: webpush.PushSubscription
): Promise<void> {
  if (!subscription || !subscription.endpoint) return;

  const normalizedAuthor = authorId === 'author-2' ? 'author-2' : 'author-1';
  const oppositeAuthor = normalizedAuthor === 'author-2' ? 'author-1' : 'author-2';

  // CRITICAL: A browser push endpoint belongs exclusively to ONE author at a time.
  // Remove this endpoint from the opposite author first so Author 1's device never receives Author 2 pushes (or vice versa).
  await removeEndpointFromAuthor(roomId, oppositeAuthor, subscription.endpoint);

  const authorSubs = await loadAuthorSubsFromStore(roomId, normalizedAuthor);

  // Register device endpoint (cap at 6 devices per author to prevent memory bloat)
  authorSubs.set(subscription.endpoint, subscription);
  if (authorSubs.size > 6) {
    const oldest = authorSubs.keys().next().value;
    if (oldest) authorSubs.delete(oldest);
  }

  await persistAuthorSubs(roomId, normalizedAuthor, authorSubs);
}

export async function getPushSubscriptions(
  roomId: string,
  authorId: string
): Promise<webpush.PushSubscription[]> {
  const normalizedAuthor = authorId === 'author-2' ? 'author-2' : 'author-1';
  const authorSubs = await loadAuthorSubsFromStore(roomId, normalizedAuthor);
  return Array.from(authorSubs.values());
}

export async function sendPushToAuthor(
  roomId: string,
  authorId: string,
  payload: {
    title: string;
    body: string;
    targetAuthorId?: string;
    senderId?: string;
    messageId?: string;
    tag?: string;
  }
): Promise<boolean> {
  try {
    const normalizedTarget = authorId === 'author-2' ? 'author-2' : 'author-1';
    const subs = await getPushSubscriptions(roomId, normalizedTarget);
    if (!subs.length) return false;

    const fullPayload = {
      ...payload,
      targetAuthorId: normalizedTarget,
    };

    let anyDelivered = false;
    const deadEndpoints: string[] = [];

    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(sub, JSON.stringify(fullPayload), {
            TTL: 86400, // 24-hour guarantee so mobile receives immediately when unlocked or reconnected
            urgency: 'high', // Maximum priority: wakes Android & iOS from Doze and deep sleep
          });
          anyDelivered = true;
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          if (statusCode === 404 || statusCode === 410 || statusCode === 400 || statusCode === 401 || statusCode === 403) {
            deadEndpoints.push(sub.endpoint);
          }
        }
      })
    );

    // Prune expired, invalid, or unsubscribed endpoints cleanly
    if (deadEndpoints.length > 0) {
      const authorSubs = await loadAuthorSubsFromStore(roomId, normalizedTarget);
      let modified = false;
      deadEndpoints.forEach((ep) => {
        if (authorSubs.delete(ep)) modified = true;
      });
      if (modified) {
        await persistAuthorSubs(roomId, normalizedTarget, authorSubs);
      }
    }

    return anyDelivered;
  } catch (err) {
    console.warn('sendPushToAuthor notice:', err);
    return false;
  }
}
