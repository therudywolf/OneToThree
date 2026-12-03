// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Required Notice: Copyright (c) 2026 Rudy Wolf (https://github.com/therudywolf)

'use client'

/**
 * Stage 3 :: CHAT MESSAGE TRANSPORT (unified contract dispatcher)
 * DIRECT  -> per-device fan-out slots
 * SECTOR  -> shared-key legacy ciphertext
 * PUBLIC  -> plaintext-b64 legacy payload
 */

import { API_URL } from '@/lib/api/auth'
import { fetchWithTimeout } from '@/lib/api/fetch'
import type { SendChatMessageBody } from '@/lib/api/messages'
import { buildFanoutSlotsDetailed } from './fanout-crypto'
import { getClientDeviceId } from './client-device'
import { enqueueOutbox, registerOutboxSync } from './outbox'
import type { ApiMessageRow } from './decrypt-chat-api-message'

export type SendMessageOptions = {
  chatId: string
  plaintext: string
  /** Required for fan-out mode (direct_e2e) */
  senderPrivateKey?: CryptoKey
  myUserId?: string
  peerUserId?: string
  /** Legacy single-ciphertext fields (group_e2e / public_open) */
  content?: string | null
  iv?: string | null
  mediaPath?: string | null
  mediaType?: string | null
  mediaIv?: string | null
  replyToId?: string | null
  mediaOriginalBytes?: number
  burnAt?: string | null
  /** 'fanout' = per-device slots, 'legacy' = single ciphertext payload */
  mode: 'fanout' | 'legacy'
}

export type SendResult =
  | { ok: true; message: ApiMessageRow; partialDelivery?: PartialDeliveryWarning }
  | { ok: false; error: string }

export type PartialDeliveryWarning = {
  failedDeviceIds: string[]
  attemptedDeviceIds: string[]
}

export type SendChatMessageTransportInput = {
  chat_id: string
  transport_mode: 'DIRECT' | 'SELF' | 'SECTOR' | 'PUBLIC'
  plaintext?: string
  sender_private_key?: CryptoKey
  my_user_id?: string
  peer_user_id?: string
  content?: string | null
  iv?: string | null
  media_path?: string | null
  media_type?: string | null
  media_iv?: string | null
  /** Album items 2..N object keys (item 1 is media_path) — linked so they survive cleanup. */
  attachment_keys?: string[]
  reply_to_id?: string | null
  media_original_bytes?: number
  burn_at?: string | null
  burn_duration_secs?: number | null
  /** DR v2 fields — populated by encryptOutboundTextV2 */
  protocol_version?: 1 | 2
  dr_header?: string | null
  dr_init?: string | null
  /**
   * DR v2 per-device fan-out slots. Each slot's `ciphertext` is a
   * self-describing `DrDeviceEnvelope` JSON addressed to one device. When
   * present, the transport posts these directly as `ciphertexts[]`.
   */
  dr_slots?: Array<{ device_id: string; ciphertext: string; iv: string }> | null
  /** Sender's ECDH public JWK at send time. Stamped on the outbox entry so
   *  a queued send is dropped (instead of replayed) if the user re-imports
   *  their vault while the message was waiting for connectivity. */
  my_ecdh_public_key_jwk?: string | null
  /**
   * Server-marked temp-chat guest peer. The ONE case where a DIRECT send may
   * use v1 static-ECDH fan-out (guests cannot run the Double Ratchet) — see
   * ChatCryptoContext.peerIsGuest.
   */
  peer_is_guest?: boolean
}

export type SendChatMessageTransportResult = {
  via: 'REST' | 'QUEUED'
  serverMessage?: ApiMessageRow
  outboxId?: string
  partialDelivery?: PartialDeliveryWarning
}

/**
 * Send a message via REST fallback (when WS unavailable).
 * Automatically builds fan-out slots in 'fanout' mode.
 */
export async function sendMessageRest(opts: SendMessageOptions): Promise<SendResult> {
  const body: Record<string, unknown> = {
    chat_id: opts.chatId,
    reply_to_id: opts.replyToId ?? null,
    media_path: opts.mediaPath ?? null,
    media_type: opts.mediaType ?? null,
    media_iv: opts.mediaIv ?? null,
    media_original_bytes: opts.mediaOriginalBytes,
    burn_at: opts.burnAt ?? null,
  }
  let partialDelivery: PartialDeliveryWarning | undefined

  if (opts.mode === 'fanout') {
    if (!opts.senderPrivateKey || !opts.myUserId || !opts.peerUserId) {
      return { ok: false, error: 'FANOUT_MISSING_KEYS' }
    }
    const excludeDeviceId = getClientDeviceId() ?? undefined
    const fanout = await buildFanoutSlotsDetailed(
      opts.senderPrivateKey,
      opts.myUserId,
      opts.peerUserId,
      opts.plaintext,
      excludeDeviceId
    )
    if (fanout.failedDeviceIds.length > 0) {
      partialDelivery = {
        failedDeviceIds: fanout.failedDeviceIds,
        attemptedDeviceIds: fanout.attemptedDeviceIds,
      }
    }
    if (fanout.slots.length === 0) {
      // Device registry unavailable or empty: keep a single-ciphertext fallback
      body.content = opts.content ?? null
      body.iv = opts.iv ?? null
    } else {
      body.ciphertexts = fanout.slots
    }
  } else {
    // Legacy mode: group_e2e or public_open
    body.content = opts.content ?? null
    body.iv = opts.iv ?? null
  }

  try {
    const res = await fetchWithTimeout(`${API_URL}/messages/send`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string }
      return { ok: false, error: err.error ?? 'SEND_FAILED' }
    }
    const data = (await res.json()) as { message: ApiMessageRow }
    return { ok: true, message: data.message, partialDelivery }
  } catch {
    return { ok: false, error: 'NETWORK_ERROR' }
  }
}

async function postUnifiedSend(
  body: Record<string, unknown>
): Promise<{ ok: true; message: ApiMessageRow } | { ok: false; error: string; network: boolean }> {
  try {
    const res = await fetchWithTimeout(`${API_URL}/messages/send`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await res.json().catch(() => ({}))) as {
      message?: ApiMessageRow
      error?: string
    }
    if (!res.ok || !data.message) {
      return { ok: false, error: data.error ?? 'SEND_FAILED', network: false }
    }
    return { ok: true, message: data.message }
  } catch {
    return { ok: false, error: 'NETWORK_ERROR', network: true }
  }
}

export async function sendChatMessageOverTransport(
  input: SendChatMessageTransportInput
): Promise<SendChatMessageTransportResult> {
  const body: Record<string, unknown> = {
    chat_id: input.chat_id,
    content: input.content ?? null,
    iv: input.iv ?? null,
    media_path: input.media_path ?? null,
    media_type: input.media_type ?? null,
    media_iv: input.media_iv ?? null,
    ...(input.attachment_keys && input.attachment_keys.length > 0
      ? { attachment_keys: input.attachment_keys }
      : {}),
    reply_to_id: input.reply_to_id ?? null,
    media_original_bytes: input.media_original_bytes,
    burn_at: input.burn_at ?? null,
    burn_duration_secs: input.burn_duration_secs ?? null,
  }
  let partialDelivery: PartialDeliveryWarning | undefined

  if (input.transport_mode === 'DIRECT') {
    if (!input.my_user_id || !input.peer_user_id) {
      throw new Error('DIRECT_FANOUT_KEYS_REQUIRED')
    }

    // v2: per-device Double Ratchet (track A4). encryptOutboundTextV2 has
    // already produced one self-describing envelope per device — post them
    // straight as device-addressed delivery slots. Each slot's ciphertext is
    // distinct (distinct ratchets), so there is no shared dr_header / content.
    if (input.protocol_version === 2 && input.dr_slots && input.dr_slots.length > 0) {
      body.ciphertexts = input.dr_slots
      body.protocol_version = 2
      body.content = null
      body.iv = null
    } else if (input.peer_is_guest) {
      // Temp-chat guest peer: v1 per-device static-ECDH fan-out, the ONE
      // sanctioned exception to DIRECT_V2_REQUIRED (guests have no vault and
      // no X3DH bundle — a DR session cannot exist). The receiving side allows
      // this only for server-marked guest chats (decrypt-chat-api-message).
      if (!input.plaintext?.length) {
        throw new Error('DIRECT_PLAINTEXT_REQUIRED')
      }
      if (!input.sender_private_key) {
        throw new Error('DIRECT_FANOUT_KEYS_REQUIRED')
      }
      const excludeOwnDeviceId = getClientDeviceId() ?? undefined
      const fanout = await buildFanoutSlotsDetailed(
        input.sender_private_key,
        input.my_user_id,
        input.peer_user_id,
        input.plaintext,
        excludeOwnDeviceId
      )
      if (fanout.slots.length === 0) {
        throw new Error('DIRECT_FANOUT_UNAVAILABLE')
      }
      if (fanout.failedDeviceIds.length > 0) {
        partialDelivery = {
          failedDeviceIds: fanout.failedDeviceIds,
          attemptedDeviceIds: fanout.attemptedDeviceIds,
        }
      }
      body.ciphertexts = fanout.slots
      body.content = null
      body.iv = null
    } else {
      // v1: per-device ECDH fan-out — NOT reachable for DIRECT any more.
      //
      // This branch is long-term static ECDH: no forward secrecy and no sender
      // authentication. The recipient already refuses such a row outright
      // (ERR_DIRECT_V1_REJECTED in decrypt-chat-api-message), so anything that
      // lands here produces ciphertext nobody can read while the sender is told
      // the send succeeded. Forward did exactly that for every 1:1 forward,
      // simply by omitting protocol_version/dr_slots. Fail loudly instead of
      // silently downgrading, so a caller that forgets the v2 fields is a
      // crash in review rather than an unreadable message and a weaker cipher
      // in production.
      throw new Error('DIRECT_V2_REQUIRED')
    }
  } else if (input.transport_mode === 'SELF') {
    // Saved Messages: same contract as DIRECT — server requires per-device slots.
    if (!input.plaintext?.length) {
      throw new Error('SELF_PLAINTEXT_REQUIRED')
    }
    if (!input.sender_private_key || !input.my_user_id) {
      throw new Error('SELF_FANOUT_KEYS_REQUIRED')
    }
    const excludeDeviceId = getClientDeviceId() ?? undefined
    const fanout = await buildFanoutSlotsDetailed(
      input.sender_private_key,
      input.my_user_id,
      input.my_user_id,
      input.plaintext,
      excludeDeviceId
    )
    if (fanout.slots.length === 0) {
      throw new Error('SELF_FANOUT_UNAVAILABLE')
    }
    if (fanout.failedDeviceIds.length > 0) {
      partialDelivery = {
        failedDeviceIds: fanout.failedDeviceIds,
        attemptedDeviceIds: fanout.attemptedDeviceIds,
      }
    }
    body.ciphertexts = fanout.slots
    body.content = null
    body.iv = null
  }

  const sent = await postUnifiedSend(body)
  if (sent.ok) {
    return {
      via: 'REST',
      serverMessage: sent.message,
      partialDelivery,
    }
  }

  if (sent.network) {
    const outboxId = await enqueueOutbox(
      body as SendChatMessageBody,
      input.my_ecdh_public_key_jwk ?? null
    )
    void registerOutboxSync().catch(() => {
      /* best effort */
    })
    return { via: 'QUEUED', outboxId, partialDelivery }
  }

  throw new Error(sent.error)
}

/**
 * Resolve per-device slot payload when provided by API.
 */
export function extractDeviceSlot(
  row: { device_ciphertext?: string | null; device_iv?: string | null }
): { ciphertext: string; iv: string } | null {
  if (row.device_ciphertext && row.device_iv) {
    return { ciphertext: row.device_ciphertext, iv: row.device_iv }
  }
  return null
}
