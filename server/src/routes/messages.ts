// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Required Notice: Copyright (c) 2026 Rudy Wolf (https://github.com/therudywolf)

import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { db } from '../db/index.js'
import { chatMembers, chats, devices, messageDeliveries, messageReactions, messages, users } from '../db/schema.js'
import { assertAuthed, getAuthUser, verifySessionJwt } from '../lib/auth-user.js'
import { uuidSchema } from '../lib/zod-uuid.js'
import { channelRoleAllowsPost } from '../lib/chat-permissions.js'
import {
  isOwnedMediaKey,
  persistChatMessageAndFanOut,
  persistedRowToClientJson,
} from '../lib/chat-message-persist.js'
import { parseOptionalBurnAt } from '../lib/burn-at.js'
import { resolveMediaOriginalBytes } from '../lib/message-send-helpers.js'
import { isBlocked } from '../lib/block-check.js'
import { markMessageReadByReader, markMessagesReadByReader } from '../lib/mark-message-read.js'
import { broadcastToUsers } from '../ws/registry.js'
import { scheduleMediaCleanupForMessage } from '../lib/media-cleanup.js'

const deleteMessageSchema = z.object({
  for_everyone: z.boolean().default(false),
})

// Stage 4 legacy schema (single ciphertext)
const sendMessageBodySchema = z.object({
  chat_id: z.string().uuid(),
  content: z.string().nullable().optional(),
  iv: z.string().nullable().optional(),
  media_path: z.string().nullable().optional(),
  media_type: z.string().nullable().optional(),
  media_iv: z.string().nullable().optional(),
  // Album items 2..N (item 1 is media_path) — linked to the message so they
  // survive orphan cleanup. Validated identically to media_path below.
  attachment_keys: z.array(z.string().min(1)).max(20).optional(),
  reply_to_id: z.string().uuid().nullable().optional(),
  media_original_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  burn_at: z.string().nullable().optional(),
  burn_duration_secs: z.number().int().min(1).max(2592000).nullable().optional(),
  // Stage 5: per-device fan-out ciphertexts
  ciphertexts: z
    .array(
      z.object({
        device_id: z.string().uuid(),
        ciphertext: z.string().min(1),
        iv: z.string().min(1),
      })
    )
    .min(1)
    .max(50)
    .optional(),
  // Phase 6: Double Ratchet v2 transport fields.
  // protocol_version=2 messages carry a drHeader (always) and drInit (first
  // message of a new session only).  Legacy v1 clients send neither.
  protocol_version: z.union([z.literal(1), z.literal(2)]).optional(),
  dr_header: z.string().min(1).max(4096).nullable().optional(),
  dr_init: z.string().min(1).max(8192).nullable().optional(),
}).refine(
  // protocol_version=2 needs a Double Ratchet header — but it arrives two ways.
  // Legacy single-session v2 carries one top-level `dr_header`; the track-A4
  // per-device fan-out instead packs a self-describing header inside every
  // `ciphertexts[]` slot (the DrDeviceEnvelope `h` field) and sends no
  // top-level header. Accept either form.
  (v) =>
    v.protocol_version !== 2 ||
    (Array.isArray(v.ciphertexts) && v.ciphertexts.length > 0) ||
    (typeof v.dr_header === 'string' && v.dr_header.length > 0),
  { message: 'DR_HEADER_REQUIRED_FOR_V2', path: ['dr_header'] }
)

/**
 * `iv` doubles as a provenance marker on the message row: the rows the SERVER
 * writes for itself carry a reserved sentinel where a real nonce would be —
 * `system:v1` for the join/leave/rename/tombstone rows written from ws.ts,
 * users.ts and admin-purge-user.ts, `poll:v1` for the poll payloads polls.ts
 * writes. Clients key on that value to render the row as trusted, unencrypted
 * system text, so a client that simply puts `iv: 'system:v1'` on its own
 * message forges one — "X покинул чат" in the sender's own words. Nothing
 * legitimate ever sends these, so refuse them by name rather than letting them
 * through to persist. (The client-side half is a provenance flag on the row;
 * this is the door.)
 */
const RESERVED_IV_SENTINELS: ReadonlySet<string> = new Set(['system:v1', 'poll:v1'])

function usesReservedIvSentinel(iv: string | null | undefined): boolean {
  return typeof iv === 'string' && RESERVED_IV_SENTINELS.has(iv.trim())
}

/** Flat per-minute send budget for everyone who is not a temp-chat guest. */
const SEND_PER_MINUTE = 30
const GUEST_MSG_PER_MINUTE_DEFAULT = 20

/**
 * `GUEST_MSG_PER_MINUTE` is the documented guest anti-flood tunable
 * (DEPLOY.md, docs/project/GUEST_MODE_CONCEPT.ru.md) and until now no code read
 * it: the only cap on a guest was this route's flat 30/min, so an operator who
 * tightened it to 5 got a silent no-op.
 *
 * A bad value must not be honoured. @fastify/rate-limit compares `current > max`,
 * so a NaN max (`Number('five')`) is never exceeded — i.e. garbage in the env
 * would REMOVE the limiter it was set to tighten — and a negative one rejects
 * every request. Both fall back to the documented default, loudly.
 */
export function guestMsgPerMinute(log?: { warn: (obj: object, msg: string) => void }): number {
  const raw = process.env.GUEST_MSG_PER_MINUTE?.trim()
  if (!raw) return GUEST_MSG_PER_MINUTE_DEFAULT
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1) {
    log?.warn(
      { GUEST_MSG_PER_MINUTE: raw },
      `GUEST_MSG_PER_MINUTE must be a positive integer; falling back to ${GUEST_MSG_PER_MINUTE_DEFAULT}/min`
    )
    return GUEST_MSG_PER_MINUTE_DEFAULT
  }
  return parsed
}

/**
 * Per-request `max` for POST /send. The tier comes from the VERIFIED session's
 * `grp` claim — the same claim the deny-by-default guest gate in app.ts keys on
 * and the same memoized `sessionJwt()` the global keyGenerator already paid
 * for, so this costs no extra verify and no DB round-trip inside the limiter.
 * A forged claim can only lower the forger's own budget.
 */
export async function sendRateLimitMax(request: FastifyRequest): Promise<number> {
  // `grp` is a guest-only claim and is not part of SessionJwtPayload; app.ts's
  // guest gate reads it off the raw claims the same way.
  let session: { grp?: string } | null = null
  try {
    session = (await request.sessionJwt()) as ({ grp?: string } | null)
  } catch {
    /* unauthenticated / unverifiable — the handler 401s, keep the normal budget */
  }
  if (session?.grp !== 'guest') return SEND_PER_MINUTE
  return guestMsgPerMinute(request.log)
}

const deliveredAckSchema = z.object({
  message_ids: z.array(z.string().uuid()).min(1).max(200),
})

const batchReadSchema = z.object({
  message_ids: z.array(z.string().uuid()).min(1).max(200),
})

export const messagesRoutes: FastifyPluginAsync = async (app) => {
  async function getHistoryCutoff(userId: string, request: Parameters<typeof verifySessionJwt>[0]): Promise<Date | null> {
    // D12: reuse the per-request cached session payload instead of re-verifying.
    const sess = await request.sessionJwt()
    const deviceId = sess?.device_id ?? null
    if (!deviceId) return null
    const [deviceRow] = await db
      .select({ linkedAt: devices.linkedAt, historySyncEnabledAt: devices.historySyncEnabledAt })
      .from(devices)
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
      .limit(1)
    if (!deviceRow?.linkedAt) return null
    if (deviceRow.historySyncEnabledAt) return null
    return deviceRow.linkedAt
  }

  /**
   * Stage 5: POST /send
   * Accepts both legacy (single content+iv) and fan-out (ciphertexts[]) modes.
   * When ciphertexts[] is present, writes message_deliveries rows per device.
   */
  app.post('/send', {
    // 2 MiB cap covers the worst case of a 1 MiB attachment envelope
    // base64-encoded for PUBLIC chats. DIRECT/group fan-out ciphertext
    // arrays stay well below this.
    bodyLimit: 2 * 1024 * 1024,
    config: { rateLimit: { max: sendRateLimitMax, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const sess = await request.sessionJwt()
    const callerDeviceId = sess?.device_id ?? null

    const parsed = sendMessageBodySchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      return reply.status(400).send({ error: 'INVALID_BODY' })
    }
    const p = parsed.data

    if (usesReservedIvSentinel(p.iv)) {
      return reply.status(400).send({ error: 'RESERVED_IV_SENTINEL' })
    }

    const memberOk = await db
      .select({ channelRole: chatMembers.channelRole })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, p.chat_id), eq(chatMembers.userId, user.id)))
      .limit(1)
    if (!memberOk.length) {
      return reply.status(403).send({ error: 'NOT_A_MEMBER' })
    }

    // Bind any referenced media object to THIS chat and THIS sender. Object keys
    // are chats/{chatId}/{uploaderId}/{uuid}{ext}, and /storage/download-url
    // authorizes purely on "some message in a chat I belong to references this
    // key" — never on the chat the object was uploaded into. Without this check
    // a member could plant another chat's object key onto a message here and
    // expose that chat's bytes (and hijack its attachment bookkeeping). Require
    // the embedded chatId and uploaderId to match the target chat and sender.
    if (p.media_path != null && p.media_path.trim() !== '') {
      if (!isOwnedMediaKey(p.media_path, p.chat_id, user.id)) {
        return reply.status(400).send({ error: 'INVALID_MEDIA_PATH' })
      }
    }
    // Album items 2..N must be owned by this chat+sender too, exactly like media_path.
    if (p.attachment_keys && p.attachment_keys.length > 0) {
      for (const key of p.attachment_keys) {
        if (!isOwnedMediaKey(key, p.chat_id, user.id)) {
          return reply.status(400).send({ error: 'INVALID_MEDIA_PATH' })
        }
      }
    }

    const allMembers = await db
      .select({ userId: chatMembers.userId })
      .from(chatMembers)
      .where(eq(chatMembers.chatId, p.chat_id))
    const [chatRow] = await db
      .select({ type: chats.type })
      .from(chats)
      .where(eq(chats.id, p.chat_id))
      .limit(1)
    if (!chatRow) return reply.status(404).send({ error: 'CHAT_NOT_FOUND' })
    const isDirectChat = chatRow.type === 'direct_e2e'

    // Channel: only editors/owners may post.
    if (chatRow.type === 'channel' && !channelRoleAllowsPost(memberOk[0].channelRole ?? null)) {
      return reply.status(403).send({ error: 'CHANNEL_SUBSCRIBERS_CANNOT_POST' })
    }

    // Stage 3 finalized contract:
    // direct_e2e must always use device fan-out slots.
    if (isDirectChat && (!p.ciphertexts || p.ciphertexts.length === 0)) {
      return reply.status(400).send({ error: 'DIRECT_FANOUT_REQUIRED' })
    }
    if (isDirectChat) {
      const peerId = allMembers.find((m) => m.userId !== user.id)?.userId
      if (peerId && (await isBlocked(user.id, peerId))) {
        return reply.status(403).send({ error: 'BLOCKED' })
      }
    }

    // burn_duration_secs takes precedence: server computes burn_at at read time.
    // burn_at (legacy absolute) is accepted only when no duration is given.
    //
    // ...and "read time" only exists in DIRECT chats: markMessage(s)ReadByReader
    // rejects every other chat type with READ_RECEIPTS_DIRECT_ONLY, so a
    // duration burn sent to a group/channel/public chat leaves burn_at NULL and
    // the sender sees a countdown badge on a message that actually lives until
    // the 30-day never-read fallback. That is a COSMETIC bug and it stays
    // unfixed here on purpose.
    //
    // Arming the timer at SEND time instead is not the fix — it is burn-after-
    // SEND, and it destroys data: purgeExpiredBurnMessages hard-DELETEs the row
    // (deliveries cascade) within 60s, so on a 500-subscriber channel with a 5s
    // timer every subscriber who was not connected at that exact instant — i.e.
    // nearly all of them — never receives the post and there is no trace it
    // existed. A correct group burn has to start from DELIVERY, not from send,
    // which needs the countdown armed when the last device slot is marked
    // delivered. Until that exists, keep the badge cosmetic rather than lossy,
    // and gate the picker client-side.
    const burnDurationSecs = p.burn_duration_secs ?? null
    const burn = burnDurationSecs == null
      ? parseOptionalBurnAt(p.burn_at ?? null)
      : { ok: true as const, date: null }
    if (!burn.ok) return reply.status(400).send({ error: burn.error })

    // Pin sender's ECDH key at send time so decryption survives multi-device key rotation.
    const [senderDevice] = callerDeviceId
      ? await db
          .select({ ecdhPublicKey: devices.ecdhPublicKey })
          .from(devices)
          .where(and(eq(devices.id, callerDeviceId), eq(devices.userId, user.id)))
          .limit(1)
      : []
    const [senderUser] = await db
      .select({ ecdhPublicKeyJwk: users.ecdhPublicKeyJwk })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1)
    const senderEcdhKey = senderDevice?.ecdhPublicKey ?? senderUser?.ecdhPublicKeyJwk ?? null

    // #5 — resolve the reply parent ONCE, and AUTHORIZE it. `reply_to_id` was
    // previously accepted as a bare uuid whose only constraint was the global FK
    // to messages.id: nothing checked the parent lives in THIS chat. Now that the
    // parent's sender is echoed back as `reply_to_sender_id`, an unvalidated
    // parent would turn this endpoint into a cross-chat "who wrote message
    // <uuid>" oracle. Coerce a foreign/stale parent to null rather than 400, so
    // an in-flight client with a stale id keeps working instead of breaking on
    // deploy.
    let replyToId = p.reply_to_id ?? null
    let replyToSenderId: string | null = null
    if (replyToId) {
      const [parent] = await db
        .select({ id: messages.id, chatId: messages.chatId, senderId: messages.senderId })
        .from(messages)
        .where(eq(messages.id, replyToId))
        .limit(1)
      if (!parent || parent.chatId !== p.chat_id) {
        replyToId = null
      } else {
        replyToSenderId = parent.senderId
      }
    }

    // Resolve per-device delivery slots BEFORE persisting, so the message row
    // and its ciphertext slots are written in one transaction. A recipient
    // must never get the chat_message WS event / push (fired by
    // persistChatMessageAndFanOut after commit) for a message whose slots
    // failed to insert — that is a permanently undecryptable message.
    let deliverySlots: Array<{
      deviceId: string
      userId: string
      ciphertext: string
      iv: string
      deliveredAt: Date | null
    }> = []
    if (p.ciphertexts && p.ciphertexts.length > 0) {
      // Resolve device_id → userId from DB (security: only devices that
      // belong to a chat member may receive a slot).
      const memberUserIds = allMembers.map((m) => m.userId)
      const deviceRows = await db
        .select({ id: devices.id, userId: devices.userId })
        .from(devices)
        .where(
          and(
            inArray(devices.userId, memberUserIds),
            isNull(devices.revokedAt)
          )
        )
      const deviceOwnerMap = new Map(deviceRows.map((d) => [d.id, d.userId]))
      deliverySlots = p.ciphertexts
        .filter((slot) => deviceOwnerMap.has(slot.device_id))
        .map((slot) => ({
          deviceId: slot.device_id,
          userId: deviceOwnerMap.get(slot.device_id)!,
          ciphertext: slot.ciphertext,
          iv: slot.iv,
          deliveredAt: callerDeviceId && slot.device_id === callerDeviceId ? new Date() : null,
        }))
    }

    const persisted = await persistChatMessageAndFanOut({
      chatId: p.chat_id,
      senderId: user.id,
      replyToId,
      replyToSenderId,
      // Direct chats are device-slot only: do not persist legacy shared ciphertext.
      content: isDirectChat ? null : p.content ?? null,
      iv: isDirectChat ? null : p.iv ?? null,
      mediaPath: p.media_path ?? null,
      mediaType: p.media_type ?? null,
      mediaIv: p.media_iv ?? null,
      attachmentKeys: p.attachment_keys,
      mediaOriginalBytes: resolveMediaOriginalBytes(p.media_path ?? null, p.media_original_bytes),
      burnAt: burn.date,
      burnDurationSecs,
      protocolVersion: p.protocol_version ?? 1,
      drHeader: p.dr_header ?? null,
      drInit: p.dr_init ?? null,
      senderEcdhPublicKeyJwk: senderEcdhKey,
      deliverySlots,
    })
    if (!persisted.ok) return reply.status(500).send({ error: 'INSERT_FAILED' })

    const callerSlot =
      callerDeviceId && p.ciphertexts?.length
        ? p.ciphertexts.find((slot) => slot.device_id === callerDeviceId) ?? null
        : null

    return reply.send({
      message: {
        ...persistedRowToClientJson(persisted.row),
        device_ciphertext: callerSlot?.ciphertext ?? null,
        device_iv: callerSlot?.iv ?? null,
        // Use key pinned at send time (stored in messages row by persistChatMessageAndFanOut)
        sender_ecdh_public_key_jwk: senderEcdhKey,
      },
    })
  })

  /**
   * Stage 5: GET /sync/pending
   * Now also returns per-device ciphertext slot for the caller's current device.
   */
  app.get('/sync/pending', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return

    const sess = await request.sessionJwt()
    const callerDeviceId = sess?.device_id ?? null
    if (!callerDeviceId) {
      return reply.status(400).send({ error: 'DEVICE_SESSION_REQUIRED' })
    }

    const q = request.query as { chat_id?: string }
    const chatId = q.chat_id?.trim()
    if (chatId && !z.string().uuid().safeParse(chatId).success) {
      return reply.status(400).send({ error: 'INVALID_CHAT_ID' })
    }

    const memberFilter = chatId
      ? and(
          eq(messageDeliveries.userId, user.id),
          eq(messageDeliveries.deviceId, callerDeviceId),
          isNull(messageDeliveries.deliveredAt),
          eq(messages.chatId, chatId)
        )
      : and(
          eq(messageDeliveries.userId, user.id),
          eq(messageDeliveries.deviceId, callerDeviceId),
          isNull(messageDeliveries.deliveredAt)
        )

    // Self-join to the reply parent (PK lookup, and messages_reply_to_id_idx
    // already exists) so each row can carry its parent's sender (#5).
    const syncReplyParent = alias(messages, 'sync_reply_parent')
    const rows = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        senderId: messages.senderId,
        replyToId: messages.replyToId,
        content: messages.content,
        iv: messages.iv,
        mediaPath: messages.mediaPath,
        mediaType: messages.mediaType,
        mediaIv: messages.mediaIv,
        burnAt: messages.burnAt,
        burnDurationSecs: messages.burnDurationSecs,
        readAt: messages.readAt,
        createdAt: messages.createdAt,
        protocolVersion: messages.protocolVersion,
        drHeader: messages.drHeader,
        drInit: messages.drInit,
        // Stage 5: per-device slot
        deliveryDeviceId: messageDeliveries.deviceId,
        deliveryCiphertext: messageDeliveries.ciphertext,
        deliveryIv: messageDeliveries.iv,
        // Use key pinned at send time — survives multi-device key rotation
        senderEcdhPublicKeyJwk: messages.senderEcdhPublicKeyJwk,
        // #5: the replied-to message's sender, so a client resuming from the
        // background can recompute mention counts without the parent row.
        replyToSenderId: syncReplyParent.senderId,
      })
      .from(messages)
      .innerJoin(messageDeliveries, eq(messages.id, messageDeliveries.messageId))
      .innerJoin(
        chatMembers,
        and(eq(chatMembers.chatId, messages.chatId), eq(chatMembers.userId, user.id))
      )
      .leftJoin(syncReplyParent, eq(syncReplyParent.id, messages.replyToId))
      .where(memberFilter)
      .orderBy(asc(messages.createdAt))
      .limit(200)

    // `read_at` is now PERSISTED even when the reader has receipts disabled (only
    // the live WS notification is suppressed), so every endpoint that returns it
    // has to re-apply the privacy filter. GET /messages/:chatId does; this one
    // did not, and it is reachable for the sender's OWN other devices — so a
    // second device syncing later showed a read tick for a peer who had turned
    // receipts off. Same rule as hidePeerReadAt, but per-chat: this response
    // spans every chat the caller belongs to.
    const ownReadChatIds = [
      ...new Set(rows.filter((m) => m.readAt != null && m.senderId === user.id).map((m) => m.chatId)),
    ]
    const hideReadAtForChat = new Set<string>()
    if (ownReadChatIds.length > 0) {
      const peers = await db
        .select({ chatId: chatMembers.chatId, disableReadReceipts: users.disableReadReceipts })
        .from(chatMembers)
        .innerJoin(users, eq(users.id, chatMembers.userId))
        .where(and(inArray(chatMembers.chatId, ownReadChatIds), ne(chatMembers.userId, user.id)))
      for (const p of peers) {
        if (p.disableReadReceipts) hideReadAtForChat.add(p.chatId)
      }
    }

    return reply.send({
      messages: rows.map((m) => ({
        id: m.id,
        chat_id: m.chatId,
        sender_id: m.senderId,
        reply_to_id: m.replyToId,
        reply_to_sender_id: m.replyToSenderId ?? null,
        // Legacy shared-key fields (may be null in fan-out mode)
        content: m.content,
        iv: m.iv,
        media_path: m.mediaPath,
        media_type: m.mediaType,
        media_iv: m.mediaIv,
        read_at:
          m.readAt == null || (m.senderId === user.id && hideReadAtForChat.has(m.chatId))
            ? null
            : m.readAt instanceof Date
              ? m.readAt.toISOString()
              : String(m.readAt),
        burn_at: m.burnAt == null ? null : m.burnAt instanceof Date ? m.burnAt.toISOString() : String(m.burnAt),
        burn_duration_secs: m.burnDurationSecs ?? null,
        created_at: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
        protocol_version: m.protocolVersion,
        dr_header: m.drHeader,
        dr_init: m.drInit,
        // Stage 5: slot addressed to caller's device (null if legacy or wrong device)
        device_ciphertext: m.deliveryCiphertext ?? null,
        device_iv: m.deliveryIv ?? null,
        sender_ecdh_public_key_jwk: m.senderEcdhPublicKeyJwk ?? null,
      })),
    })
  })

  app.post('/delivered', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const parsed = deliveredAckSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: 'INVALID_BODY' })
    const ids = parsed.data.message_ids
    const sess = await request.sessionJwt()
    const callerDeviceId = sess?.device_id ?? null
    if (!callerDeviceId) return reply.status(400).send({ error: 'DEVICE_SESSION_REQUIRED' })
    const whereClause = and(
      eq(messageDeliveries.userId, user.id),
      eq(messageDeliveries.deviceId, callerDeviceId),
      inArray(messageDeliveries.messageId, ids)
    )
    const updated = await db
      .update(messageDeliveries)
      .set({ deliveredAt: new Date() })
      .where(whereClause)
      .returning({ messageId: messageDeliveries.messageId })
    const updatedIds = new Set(updated.map((r) => r.messageId))
    const missed = ids.filter((id) => !updatedIds.has(id))
    if (missed.length > 0) {
      request.log.warn(
        {
          userId: user.id,
          requested_count: ids.length,
          updated_count: updated.length,
          missed_count: missed.length,
        },
        'messages.delivered ack partial'
      )
    }
    return reply.send({
      ok: true,
      updated_count: updated.length,
      missed_count: missed.length,
    })
  })

  app.post('/read/:messageId', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const params = z.object({ messageId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { messageId } = params.data
    const result = await markMessageReadByReader(user.id, messageId)
    if (!result.ok) {
      const status: Record<string, number> = {
        MESSAGE_NOT_FOUND: 404,
        NOT_A_MEMBER: 403,
        READ_RECEIPTS_DIRECT_ONLY: 400,
        CANNOT_READ_OWN_MESSAGE: 400,
        NOT_READABLE: 400,
        CHAT_MISMATCH: 400,
      }
      return reply.status(status[result.error] ?? 400).send({ error: result.error })
    }
    return reply.send({ ok: true, read_at: result.read_at, burn_at: result.burn_at ?? null })
  })

  app.post('/batch-read', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const parsed = batchReadSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: 'INVALID_BODY' })
    const messageIds = parsed.data.message_ids
    const results = await markMessagesReadByReader(user.id, messageIds)
    const successful = results.filter((r) => r.ok)
    const failed = results.filter((r) => !r.ok)
    if (failed.length > 0) {
      const byReason: Record<string, number> = {}
      for (const f of failed) byReason[f.error] = (byReason[f.error] ?? 0) + 1
      request.log.warn(
        {
          userId: user.id,
          requested_count: messageIds.length,
          marked_count: successful.length,
          failed_count: failed.length,
          failed_by_reason: byReason,
          failed_ratio: Number((failed.length / Math.max(1, messageIds.length)).toFixed(4)),
        },
        'messages.batch-read partial'
      )
    } else {
      request.log.debug(
        {
          userId: user.id,
          requested_count: messageIds.length,
          marked_count: successful.length,
        },
        'messages.batch-read ok'
      )
    }
    return reply.send({
      ok: true,
      marked_count: successful.length,
      failed_count: failed.length,
      results,
    })
  })

  app.get('/:chatId/media', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const params = z.object({ chatId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { chatId } = params.data

    const memberOk = await db
      .select({ one: chatMembers.userId })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, user.id)))
      .limit(1)
    if (!memberOk.length) return reply.status(403).send({ error: 'NOT_A_MEMBER' })

    const cutoff = await getHistoryCutoff(user.id, request)
    const rows = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        senderId: messages.senderId,
        mediaPath: messages.mediaPath,
        mediaType: messages.mediaType,
        mediaIv: messages.mediaIv,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          isNotNull(messages.mediaPath),
          or(eq(messages.mediaType, 'audio'), eq(messages.mediaType, 'video')),
          cutoff ? gte(messages.createdAt, cutoff) : undefined
        )
      )
      .orderBy(desc(messages.createdAt))
      .limit(300)

    return reply.send({
      messages: rows.map((m) => ({
        id: m.id,
        chat_id: m.chatId,
        sender_id: m.senderId,
        media_path: m.mediaPath,
        media_type: m.mediaType,
        media_iv: m.mediaIv,
        created_at: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
      })),
    })
  })

  app.get('/shared-media/:userId', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const params = z.object({ userId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { userId: targetUserId } = params.data
    const cutoff = await getHistoryCutoff(user.id, request)
    const q = request.query as { type?: string }
    const filterType = q.type === 'files' ? 'files' : 'media'

    // Shared direct_e2e chats between `user.id` and `targetUserId` — single
    // query instead of the previous O(chats) per-chat members fetch.
    const meCm = alias(chatMembers, 'me_cm')
    const themCm = alias(chatMembers, 'them_cm')
    const sharedRows = await db
      .select({ chatId: chats.id })
      .from(chats)
      .innerJoin(meCm, and(eq(meCm.chatId, chats.id), eq(meCm.userId, user.id)))
      .innerJoin(themCm, and(eq(themCm.chatId, chats.id), eq(themCm.userId, targetUserId)))
      .where(eq(chats.type, 'direct_e2e'))
    const sharedChatIds = sharedRows.map((r) => r.chatId)

    if (!sharedChatIds.length) return reply.send({ messages: [] })

    const mediaTypeFilter =
      filterType === 'media'
        ? or(eq(messages.mediaType, 'image'), eq(messages.mediaType, 'video'))
        : and(
            isNotNull(messages.mediaType),
            sql`${messages.mediaType} NOT IN ('image', 'video', 'audio')`
          )

    const rows = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        senderId: messages.senderId,
        mediaPath: messages.mediaPath,
        mediaType: messages.mediaType,
        mediaIv: messages.mediaIv,
        content: messages.content,
        iv: messages.iv,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(and(
        inArray(messages.chatId, sharedChatIds),
        isNotNull(messages.mediaPath),
        mediaTypeFilter,
        cutoff ? gte(messages.createdAt, cutoff) : undefined
      ))
      .orderBy(desc(messages.createdAt))
      .limit(100)

    return reply.send({
      messages: rows.map((m) => ({
        id: m.id,
        chat_id: m.chatId,
        sender_id: m.senderId,
        media_path: m.mediaPath,
        media_type: m.mediaType,
        media_iv: m.mediaIv,
        content: m.content,
        iv: m.iv,
        created_at: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
      })),
    })
  })

  app.get('/:chatId', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const params = z.object({ chatId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { chatId } = params.data

    // Optional keyset pagination: `before` (ISO timestamp) walks older pages,
    // `limit` caps the page size. Absent `before` keeps the existing
    // oldest-first load so current clients are unaffected.
    const pageQuery = z
      .object({
        before: z.string().datetime().optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .safeParse(request.query)
    if (!pageQuery.success) return reply.status(400).send({ error: 'INVALID_QUERY' })
    const pageLimit = pageQuery.data.limit ?? 500
    const beforeDate = pageQuery.data.before ? new Date(pageQuery.data.before) : null

    const memberOk = await db
      .select({ one: chatMembers.userId })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, chatId), eq(chatMembers.userId, user.id)))
      .limit(1)
    if (!memberOk.length) return reply.status(403).send({ error: 'NOT_A_MEMBER' })

    const cutoff = await getHistoryCutoff(user.id, request)
    const sess = await request.sessionJwt()
    const callerDeviceId = sess?.device_id ?? null
    // Self-join to the reply parent so scroll-back history carries the parent's
    // sender and mentions can be recomputed after a cold start (#5).
    const histReplyParent = alias(messages, 'hist_reply_parent')
    const rows = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        senderId: messages.senderId,
        replyToId: messages.replyToId,
        replyToSenderId: histReplyParent.senderId,
        content: messages.content,
        iv: messages.iv,
        mediaPath: messages.mediaPath,
        mediaType: messages.mediaType,
        mediaIv: messages.mediaIv,
        burnAt: messages.burnAt,
        burnDurationSecs: messages.burnDurationSecs,
        readAt: messages.readAt,
        isPinned: messages.isPinned,
        pinnedAt: messages.pinnedAt,
        createdAt: messages.createdAt,
        protocolVersion: messages.protocolVersion,
        drHeader: messages.drHeader,
        drInit: messages.drInit,
        deliveryCiphertext: messageDeliveries.ciphertext,
        deliveryIv: messageDeliveries.iv,
        senderEcdhPublicKeyJwk: messages.senderEcdhPublicKeyJwk,
      })
      .from(messages)
      .leftJoin(histReplyParent, eq(histReplyParent.id, messages.replyToId))
      .leftJoin(
        messageDeliveries,
        callerDeviceId
          ? and(
              eq(messageDeliveries.messageId, messages.id),
              eq(messageDeliveries.deviceId, callerDeviceId)
            )
          : sql`false`
      )
      .where(
        and(
          eq(messages.chatId, chatId),
          cutoff ? gte(messages.createdAt, cutoff) : undefined,
          beforeDate ? lt(messages.createdAt, beforeDate) : undefined
        )
      )
      // Always fetch the NEWEST pageLimit rows (desc + limit), for both the
      // initial load and the `before` cursor. Ordering asc on the no-cursor
      // path returned the OLDEST 500 — a chat with >500 messages opened to
      // ancient history with the latest messages missing.
      // seq (monotonic bigserial) is a deterministic tiebreaker so rows sharing
      // a created_at timestamp keep a stable order. (Full composite-cursor
      // pagination on (created_at, seq) is deferred until a paginating client
      // exists — see BUG_BACKLOG L7.)
      .orderBy(desc(messages.createdAt), desc(messages.seq))
      .limit(pageLimit)

    // We fetched newest-first; flip back so the response is always ordered
    // oldest -> newest.
    rows.reverse()

    // Reactions live in a separate table and were previously omitted here, so
    // every reaction vanished on reload/chat-reopen (the client defaults the
    // field to {} and only repopulates from live reaction_update WS events).
    // Aggregate them per message into the same emoji -> userIds shape the WS
    // path emits, in one query for the whole page.
    const reactionsByMsg = new Map<string, Record<string, string[]>>()
    if (rows.length > 0) {
      const reactionRows = await db
        .select({
          messageId: messageReactions.messageId,
          userId: messageReactions.userId,
          emoji: messageReactions.emoji,
        })
        .from(messageReactions)
        .where(inArray(messageReactions.messageId, rows.map((m) => m.id)))
      for (const r of reactionRows) {
        let byEmoji = reactionsByMsg.get(r.messageId)
        if (!byEmoji) {
          byEmoji = {}
          reactionsByMsg.set(r.messageId, byEmoji)
        }
        ;(byEmoji[r.emoji] ??= []).push(r.userId)
      }
    }

    // "Disable read receipts" no longer blocks the read_at UPDATE (that broke
    // the reader's own unread badge and the burn countdown — see
    // mark-message-read.ts), so the suppression has to happen on the way OUT:
    // the peer's read timestamp must not reach the sender through history
    // either. Only messages the CALLER sent can carry someone else's read
    // state, and read_at is only ever set in direct chats — so this costs one
    // extra query, and only when such a row is actually on the page.
    let hidePeerReadAt = false
    if (rows.some((m) => m.readAt != null && m.senderId === user.id)) {
      const [peer] = await db
        .select({ disableReadReceipts: users.disableReadReceipts })
        .from(chatMembers)
        .innerJoin(users, eq(users.id, chatMembers.userId))
        .where(and(eq(chatMembers.chatId, chatId), ne(chatMembers.userId, user.id)))
        .limit(1)
      hidePeerReadAt = peer?.disableReadReceipts === true
    }

    return reply.send({
      messages: rows.map((m) => ({
        id: m.id,
        chat_id: m.chatId,
        sender_id: m.senderId,
        reply_to_id: m.replyToId,
        reply_to_sender_id: m.replyToSenderId ?? null,
        content: m.content,
        iv: m.iv,
        media_path: m.mediaPath,
        media_type: m.mediaType,
        media_iv: m.mediaIv,
        device_ciphertext: m.deliveryCiphertext ?? null,
        device_iv: m.deliveryIv ?? null,
        sender_ecdh_public_key_jwk: m.senderEcdhPublicKeyJwk ?? null,
        read_at: m.readAt == null || (hidePeerReadAt && m.senderId === user.id) ? null : m.readAt instanceof Date ? m.readAt.toISOString() : String(m.readAt),
        burn_at: m.burnAt == null ? null : m.burnAt instanceof Date ? m.burnAt.toISOString() : String(m.burnAt),
        burn_duration_secs: m.burnDurationSecs ?? null,
        is_pinned: m.isPinned,
        pinned_at: m.pinnedAt == null ? null : m.pinnedAt instanceof Date ? m.pinnedAt.toISOString() : String(m.pinnedAt),
        created_at: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt),
        protocol_version: m.protocolVersion,
        dr_header: m.drHeader,
        dr_init: m.drInit,
        reactions: reactionsByMsg.get(m.id) ?? {},
      })),
    })
  })

  /**
   * POST /messages/:messageId/pin
   * Toggles `is_pinned`. Authorization depends on chat type:
   *   - direct_e2e:  any member can pin (no admin concept in 1:1)
   *   - group_e2e:   owner / admin only
   *   - channel:     owner / editor only (subscribers never write)
   *   - public_open: any member can pin
   * Broadcast `message_pin_changed` to everyone in the chat so their UIs
   * update the pinned-header and the in-bubble badge.
   */
  app.post('/:messageId/pin', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const params = z.object({ messageId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { messageId } = params.data

    const [msg] = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        isPinned: messages.isPinned,
      })
      .from(messages)
      .where(eq(messages.id, messageId))
      .limit(1)
    if (!msg) return reply.status(404).send({ error: 'MESSAGE_NOT_FOUND' })

    const [chatRow] = await db
      .select({ type: chats.type })
      .from(chats)
      .where(eq(chats.id, msg.chatId))
      .limit(1)
    if (!chatRow) return reply.status(404).send({ error: 'CHAT_NOT_FOUND' })

    const [membership] = await db
      .select({ role: chatMembers.role, channelRole: chatMembers.channelRole })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, msg.chatId), eq(chatMembers.userId, user.id)))
      .limit(1)
    if (!membership) return reply.status(403).send({ error: 'NOT_A_MEMBER' })

    if (chatRow.type === 'group_e2e') {
      if (membership.role !== 'owner' && membership.role !== 'admin') {
        return reply.status(403).send({ error: 'PIN_FORBIDDEN' })
      }
    } else if (chatRow.type === 'channel') {
      if (membership.channelRole !== 'owner' && membership.channelRole !== 'editor') {
        return reply.status(403).send({ error: 'PIN_FORBIDDEN' })
      }
    }

    const nextPinned = !msg.isPinned
    await db
      .update(messages)
      .set({ isPinned: nextPinned, pinnedAt: nextPinned ? new Date() : null })
      .where(eq(messages.id, messageId))

    const members = await db
      .select({ userId: chatMembers.userId })
      .from(chatMembers)
      .where(eq(chatMembers.chatId, msg.chatId))
    broadcastToUsers(
      members.map((m) => m.userId),
      {
        type: 'message_pin_changed',
        chat_id: msg.chatId,
        message_id: messageId,
        is_pinned: nextPinned,
        by_user_id: user.id,
      }
    )

    return reply.send({ ok: true, is_pinned: nextPinned })
  })

  // ── PATCH /:messageId — edit message content ─────────────────────────────
  // Only the original sender may edit. Content re-encryption is the client's
  // responsibility; we accept the same fan-out shape as the send endpoint.
  // editedAt is set server-side so clients cannot spoof timestamps.
  // WS event `message_edited` is broadcast to all chat members.
  const editMessageBodySchema = z.object({
    // For DIRECT fan-out chats: new per-device ciphertexts.
    ciphertexts: z
      .array(
        z.object({
          device_id: z.string().uuid(),
          ciphertext: z.string().min(1),
          iv: z.string().min(1),
        })
      )
      .max(50)
      .optional(),
    // For SECTOR (group) and PUBLIC chats: single ciphertext / plaintext.
    content: z.string().nullable().optional(),
    iv: z.string().nullable().optional(),
  })

  app.patch('/:messageId', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return

    const params = z.object({ messageId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { messageId } = params.data

    const parsed = editMessageBodySchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: 'INVALID_BODY', details: parsed.error })
    const body = parsed.data

    // An edit writes `iv` onto the row just like a send does, so the same
    // sentinel door has to be shut here — otherwise the forgery is a two-step:
    // send an ordinary message, then edit it into a system row.
    if (usesReservedIvSentinel(body.iv)) {
      return reply.status(400).send({ error: 'RESERVED_IV_SENTINEL' })
    }

    // Load message + verify sender
    const [msg] = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        senderId: messages.senderId,
      })
      .from(messages)
      .where(eq(messages.id, messageId))
      .limit(1)
    if (!msg) return reply.status(404).send({ error: 'MESSAGE_NOT_FOUND' })
    if (msg.senderId !== user.id) return reply.status(403).send({ error: 'NOT_SENDER' })

    // Verify membership
    const memberOk = await db
      .select({ one: chatMembers.userId })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, msg.chatId), eq(chatMembers.userId, user.id)))
      .limit(1)
    if (!memberOk.length) return reply.status(403).send({ error: 'NOT_A_MEMBER' })

    const now = new Date()

    // Update the message row and every per-device delivery slot atomically:
    // a mid-loop failure must not leave some devices on new ciphertext and
    // others on stale.
    await db.transaction(async (tx) => {
      // Legacy / group content, or just editedAt for fan-out.
      await tx
        .update(messages)
        .set({
          content: body.content ?? undefined,
          iv: body.iv ?? undefined,
          editedAt: now,
        })
        .where(eq(messages.id, messageId))

      // Per-device delivery rows for fan-out (DIRECT chats). Reset deliveredAt so
      // the recipient re-pulls the re-encrypted slot — an edit produces a fresh DR
      // ciphertext the peer must decrypt, else it keeps the old plaintext.
      if (body.ciphertexts && body.ciphertexts.length > 0) {
        for (const slot of body.ciphertexts) {
          await tx
            .update(messageDeliveries)
            .set({ ciphertext: slot.ciphertext, iv: slot.iv, deliveredAt: null })
            .where(
              and(
                eq(messageDeliveries.messageId, messageId),
                eq(messageDeliveries.deviceId, slot.device_id)
              )
            )
        }
      }
    })

    // Broadcast to all chat members
    const members = await db
      .select({ userId: chatMembers.userId })
      .from(chatMembers)
      .where(eq(chatMembers.chatId, msg.chatId))
    broadcastToUsers(members.map((m) => m.userId), {
      type: 'message_edited',
      message_id: messageId,
      chat_id: msg.chatId,
      edited_at: now.toISOString(),
      // Include updated content for non-fan-out chats so clients don't need to re-fetch
      content: body.content ?? undefined,
      iv: body.iv ?? undefined,
    })

    return reply.send({ ok: true, edited_at: now.toISOString() })
  })

  app.delete('/:messageId', async (request, reply) => {
    const user = await getAuthUser(request, reply)
    if (!assertAuthed(reply, user)) return
    const params = z.object({ messageId: uuidSchema }).safeParse(request.params)
    if (!params.success) return reply.status(400).send({ error: 'INVALID_PARAMS' })
    const { messageId } = params.data

    const parsed = deleteMessageSchema.safeParse(request.body ?? {})
    const forEveryone = parsed.success ? parsed.data.for_everyone : false

    const [msg] = await db
      .select({ id: messages.id, chatId: messages.chatId, senderId: messages.senderId })
      .from(messages)
      .where(eq(messages.id, messageId))
      .limit(1)

    if (!msg) return reply.status(404).send({ error: 'MESSAGE_NOT_FOUND' })

    const memberOk = await db
      .select({ one: chatMembers.userId })
      .from(chatMembers)
      .where(and(eq(chatMembers.chatId, msg.chatId), eq(chatMembers.userId, user.id)))
      .limit(1)
    if (!memberOk.length) return reply.status(403).send({ error: 'NOT_A_MEMBER' })

    if (forEveryone) {
      if (msg.senderId !== user.id) return reply.status(403).send({ error: 'NOT_SENDER' })
      await scheduleMediaCleanupForMessage(messageId)
      await db.delete(messages).where(eq(messages.id, messageId))
      const members = await db
        .select({ userId: chatMembers.userId })
        .from(chatMembers)
        .where(eq(chatMembers.chatId, msg.chatId))
      broadcastToUsers(
        members.map((m) => m.userId),
        { type: 'message_deleted', message_id: messageId, chat_id: msg.chatId }
      )
    } else {
      // for_everyone:false is implemented as a self-delete restricted to
      // the sender. If the requester is not the sender, the row is left
      // untouched — surface that to the caller instead of pretending the
      // delete succeeded (audit C.P2).
      if (msg.senderId !== user.id) return reply.status(403).send({ error: 'NOT_SENDER' })
      // Collect the S3 keys BEFORE the row goes away, exactly like the
      // for_everyone branch: attachments.message_id is ON DELETE SET NULL, so
      // scheduling the cleanup afterwards found zero attachments and left the
      // blobs in MinIO — still reachable through /storage/download-url, which
      // authorizes on the (chat-scoped) attachments row.
      await scheduleMediaCleanupForMessage(messageId)
      const deleted = await db
        .delete(messages)
        .where(and(eq(messages.id, messageId), eq(messages.senderId, user.id)))
        .returning({ id: messages.id })
      if (deleted.length === 0) {
        return reply.status(403).send({ error: 'NOT_SENDER' })
      }
    }

    return reply.send({ ok: true })
  })
}
