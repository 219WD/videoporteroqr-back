
const { randomUUID } = require('crypto');
const { Expo } = require('expo-server-sdk');
const PushToken = require('../models/PushToken');
const { errorJson, logJson, warnJson } = require('../utils/logging');
const { hasHostPresence } = require('../websocket/presence');
const { PORTEROQR_ENVIRONMENT, STAGING_PUSH_ENABLED, STAGING_PUSH_TOKEN_ALLOWLIST } = require('../config/env');
const { filterStagingPushMessages } = require('../config/stagingSafety');

const expo = new Expo();
const recentNotificationIds = new Map();
const NOTIFICATION_DEDUPE_WINDOW_MS = 30 * 1000;

function toObjectIdString(value) {
  return value ? value.toString() : null;
}

function normalizeToken(token) {
  return typeof token === 'string' ? token.trim() : '';
}

async function upsertPushToken({
  expoPushToken,
  userId = null,
  deviceId = null,
  platform = 'unknown',
  expoProjectId = null,
  appVersion = null,
  metadata = {},
  enabled = true,
}) {
  const token = normalizeToken(expoPushToken);

  logJson('[push:token:upsert:start]', {
    platform: platform || 'unknown',
    expoProjectId: expoProjectId || null,
    appVersion: appVersion || null,
    enabled: enabled !== false,
    metadataKeys: metadata && typeof metadata === 'object' ? Object.keys(metadata) : [],
  });

  if (!token) {
    warnJson('[push:token:upsert:missing-token]', {
      platform: platform || 'unknown',
    });
    throw new Error('Push token requerido');
  }

  const now = new Date();
  const user = userId ? toObjectIdString(userId) : null;

  return PushToken.findOneAndUpdate(
    { token },
    {
      $set: {
        token,
        user,
        deviceId: deviceId || null,
        platform: platform || 'unknown',
        expoProjectId: expoProjectId || null,
        appVersion: appVersion || null,
        metadata: metadata || {},
        enabled: enabled !== false,
        lastSeenAt: now,
      },
      $setOnInsert: {
        createdAt: now,
      },
    },
    {
      new: true,
      upsert: true,
    },
  ).then((savedToken) => {
    logJson('[push:token:upsert:done]', {
      platform: savedToken?.platform || null,
      expoProjectId: savedToken?.expoProjectId || null,
      enabled: savedToken?.enabled ?? null,
      lastSeenAt: savedToken?.lastSeenAt || null,
    });

    return savedToken;
  });
}

async function listPushTokensForUser(userId) {
  if (!userId) {
    warnJson('[push:tokens:list:user:missing-user]', {});
    return [];
  }

  logJson('[push:tokens:list:user:start]', {
    operation: 'list-user-tokens',
  });

  const tokens = await PushToken.find({
    enabled: true,
    user: toObjectIdString(userId),
  }).lean();

  logJson('[push:tokens:list:user:done]', {
    tokenCount: tokens.length,
  });

  return tokens;
}

async function listAllEnabledPushTokens() {
  logJson('[push:tokens:list:all:start]', {});

  const tokens = await PushToken.find({
    enabled: true,
  }).lean();

  logJson('[push:tokens:list:all:done]', {
    tokenCount: tokens.length,
  });

  return tokens;
}

async function clearPushTokenAssociation(expoPushToken) {
  const token = normalizeToken(expoPushToken);

  logJson('[push:token:clear:start]', {
    operation: 'clear-association',
  });

  if (!token) {
    warnJson('[push:token:clear:missing-token]', {});
    throw new Error('Push token requerido');
  }

  return PushToken.findOneAndUpdate(
    { token },
    {
      $set: {
        user: null,
        enabled: true,
        lastSeenAt: new Date(),
      },
    },
    {
      new: true,
    },
  ).then((savedToken) => {
    logJson('[push:token:clear:done]', {
      enabled: savedToken?.enabled ?? null,
      lastSeenAt: savedToken?.lastSeenAt || null,
    });

    return savedToken;
  });
}

function buildExpoMessage({
  token,
  title,
  body,
  data = {},
  sound = 'doorbell.wav',
  channelId = 'doorbell',
}) {
  return {
    to: token,
    title,
    body,
    data,
    sound,
    channelId,
  };
}

async function sendExpoPushMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    warnJson('[push:expo:send:skip-empty]', {});
    return [];
  }

  if (PORTEROQR_ENVIRONMENT === 'staging') {
    const allowedMessages = filterStagingPushMessages(messages, {
      PORTEROQR_ENVIRONMENT,
      STAGING_PUSH_ENABLED: String(STAGING_PUSH_ENABLED),
      STAGING_PUSH_TOKEN_ALLOWLIST,
    });
    if (allowedMessages.length === 0) {
      warnJson('[push:expo:send:staging-blocked]', { requestedCount: messages.length });
      return [];
    }
    if (allowedMessages.length !== messages.length) {
      warnJson('[push:expo:send:staging-filtered]', {
        requestedCount: messages.length,
        allowedCount: allowedMessages.length,
      });
    }
    messages = allowedMessages;
  }

  const results = [];
  const chunks = expo.chunkPushNotifications(messages);
  logJson('[push:expo:send:start]', {
    messageCount: messages.length,
    chunkCount: chunks.length,
  });

  for (const [chunkIndex, chunk] of chunks.entries()) {
    try {
      logJson('[push:expo:send:chunk:start]', {
        chunkIndex,
        chunkSize: chunk.length,
      });

      const tickets = await expo.sendPushNotificationsAsync(chunk);
      logJson('[push:expo:send:chunk:tickets]', {
        chunkIndex,
        ticketCount: tickets.length,
        tickets: tickets.map((ticket) => ({
          status: ticket?.status || null,
          hasError: ticket?.status === 'error',
        })),
      });

      const receiptIds = tickets
        .filter((ticket) => ticket?.status === 'ok' && ticket?.id)
        .map((ticket) => ticket.id);

      const receiptResults = [];
      logJson('[push:expo:send:chunk:receipt-ids]', {
        chunkIndex,
        receiptIdCount: receiptIds.length,
      });

      if (receiptIds.length > 0) {
        const receiptIdChunks = expo.chunkPushNotificationReceiptIds(receiptIds);
        logJson('[push:expo:send:chunk:receipt-chunks]', {
          chunkIndex,
          receiptChunkCount: receiptIdChunks.length,
          receiptChunkSizes: receiptIdChunks.map((receiptChunk) => receiptChunk.length),
        });

        for (const [receiptChunkIndex, receiptIdChunk] of receiptIdChunks.entries()) {
          try {
            logJson('[push:expo:send:chunk:receipt:start]', {
              chunkIndex,
              receiptChunkIndex,
              receiptCount: receiptIdChunk.length,
            });

            const receipts = await expo.getPushNotificationReceiptsAsync(receiptIdChunk);
            logJson('[push:expo:send:chunk:receipt:done]', {
              chunkIndex,
              receiptChunkIndex,
              receiptCount: receiptIdChunk.length,
              receiptCountReturned: Object.keys(receipts || {}).length,
            });

            receiptResults.push({
              ok: true,
              status: 200,
              count: receiptIdChunk.length,
              payload: receipts,
            });
          } catch (error) {
            errorJson('[push:expo:send:chunk:receipt:error]', {
              chunkIndex,
              receiptChunkIndex,
              receiptCount: receiptIdChunk.length,
              errorName: error?.name || 'Error',
              errorCode: error?.code || null,
            });
            receiptResults.push({
              ok: false,
              status: 500,
              count: receiptIdChunk.length,
              payload: {
                message: error?.message || 'Error obteniendo receipts',
              },
            });
          }
        }
      }

      const ticketErrors = tickets.filter((ticket) => ticket?.status === 'error');
      logJson('[push:expo:send:chunk:summary]', {
        chunkIndex,
        chunkSize: chunk.length,
        okTicketCount: tickets.length - ticketErrors.length,
        errorTicketCount: ticketErrors.length,
        receiptResultCount: receiptResults.length,
      });

      results.push({
        ok: ticketErrors.length === 0,
        status: 200,
        payload: {
          tickets,
          receipts: receiptResults,
        },
        count: chunk.length,
      });
    } catch (error) {
      errorJson('[push:expo:send:chunk:error]', {
        chunkIndex,
        chunkSize: chunk.length,
        errorName: error?.name || 'Error',
        errorCode: error?.code || null,
      });
      results.push({
        ok: false,
        status: 500,
        payload: {
          message: error?.message || 'Error enviando chunk a Expo',
        },
        count: chunk.length,
      });
    }
  }

  return results;
}

async function sendPushNotificationToUser({
  userId,
  title,
  body,
  data = {},
}) {
  const tokens = await listPushTokensForUser(userId);
  logJson('[push:delivery:user:tokens]', {
    tokenCount: tokens.length,
  });

  if (!tokens.length) {
    warnJson('[push:delivery:user:no-tokens]', {
      event: 'no_tokens',
    });
    return {
      delivered: false,
      reason: 'no_tokens',
      tokenCount: 0,
      results: [],
    };
  }

  const validTokens = tokens.filter((item) => {
    const isValid = Expo.isExpoPushToken(item.token);

    logJson('[push:delivery:user:token-check]', {
      isValid,
    });

    if (!isValid) {
      warnJson('[push:delivery:user:invalid-token]', {
        event: 'invalid_token',
      });
    }

    return isValid;
  });

  if (!validTokens.length) {
    return {
      delivered: false,
      reason: 'invalid_tokens',
      tokenCount: 0,
      results: [],
    };
  }

  const messages = validTokens.map((item) =>
    buildExpoMessage({
      token: item.token,
      title,
      body,
      data,
      sound: 'doorbell.wav',
      channelId: 'doorbell',
    }),
  );

  logJson('[push:delivery:user:messages]', {
    messageCount: messages.length,
    bodyLength: typeof body === 'string' ? body.length : 0,
  });

  const results = await sendExpoPushMessages(messages);

  const accepted = results.length > 0 && results.every((result) => result.ok);

  logJson('[push:delivery:user:results]', {
    tokenCount: validTokens.length,
    results: results.map((result) => ({
      ok: result.ok,
      status: result.status,
      count: result.count,
      payloadKeys: result.payload && typeof result.payload === 'object' ? Object.keys(result.payload) : [],
    })),
  });

  return {
    delivered: accepted,
    tokenCount: validTokens.length,
    results,
  };
}

async function sendPushNotificationToAll({
  title,
  body,
  data = {},
}) {
  const tokens = await listAllEnabledPushTokens();
  logJson('[push:delivery:all:tokens]', {
    tokenCount: tokens.length,
  });

  if (!tokens.length) {
    warnJson('[push:delivery:all:no-tokens]', {
    });
    return {
      delivered: false,
      reason: 'no_tokens',
      tokenCount: 0,
      results: [],
    };
  }

  const validTokens = tokens.filter((item) => Expo.isExpoPushToken(item.token));

  logJson('[push:delivery:all:valid-tokens]', {
    tokenCount: validTokens.length,
  });

  const messages = validTokens.map((item) =>
    buildExpoMessage({
      token: item.token,
      title,
      body,
      data,
      sound: 'doorbell.wav',
      channelId: 'doorbell',
    }),
  );

  logJson('[push:delivery:all:messages]', {
    messageCount: messages.length,
    bodyLength: typeof body === 'string' ? body.length : 0,
  });

  const results = await sendExpoPushMessages(messages);

  const accepted = results.length > 0 && results.every((result) => result.ok);

  logJson('[push:delivery:all:results]', {
    tokenCount: validTokens.length,
    results: results.map((result) => ({
      ok: result.ok,
      status: result.status,
      count: result.count,
      payloadKeys: result.payload && typeof result.payload === 'object' ? Object.keys(result.payload) : [],
    })),
  });

  return {
    delivered: accepted,
    tokenCount: validTokens.length,
    results,
  };
}

async function dispatchNotification({
  io = null,
  userId,
  socketEvent = 'notification:incoming',
  payload = {},
  title,
  body,
  data = {},
  sendPush = true,
  protocolVersion = 1,
}) {
  const notificationId = payload.notificationId || randomUUID();
  const previousDispatchAt = recentNotificationIds.get(notificationId);
  if (previousDispatchAt && Date.now() - previousDispatchAt < NOTIFICATION_DEDUPE_WINDOW_MS) {
    logJson('[push:dispatch:deduplicated]', { socketEvent });
    return {
      notificationId,
      socketDelivered: false,
      pushResult: { delivered: false, reason: 'duplicate', tokenCount: 0, results: [] },
      payload: { notificationId },
    };
  }
  recentNotificationIds.set(notificationId, Date.now());
  if (recentNotificationIds.size > 1000) {
    const oldest = recentNotificationIds.keys().next().value;
    if (oldest) recentNotificationIds.delete(oldest);
  }
  const payloadData = payload && typeof payload.data === 'object' && payload.data !== null
    ? payload.data
    : {};
  const notificationCallId = payload.callId || payloadData.callId || payload.params?.callId || payload.conversationId || payloadData.conversationId || null;
  const notificationScreen = payload.screen || payloadData.screen || null;
  const candidateParams = payload.params || payloadData.params;
  const notificationParams = candidateParams && typeof candidateParams === 'object'
    ? candidateParams
    : (notificationCallId ? { callId: notificationCallId } : null);
  const notificationType = payload.type || payloadData.type || null;
  const conversationHostPresent = notificationCallId && userId
    ? hasHostPresence({ conversationId: notificationCallId, hostId: userId })
    : false;
  logJson('[push:dispatch:start]', {
    socketEvent,
    sendPush,
    conversationHostPresent,
  });

  logJson('[push:dispatch:payload]', {
    payloadKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
    dataKeys: data && typeof data === 'object' ? Object.keys(data) : [],
  });

  const notificationPayload = {
    ...payload,
    notificationId,
    title: title || payload.title || 'Nueva notificación',
    body: body || payload.body || '',
    data: {
      ...data,
      ...payloadData,
      ...(notificationScreen ? { screen: notificationScreen } : {}),
      ...(notificationParams ? { params: notificationParams } : {}),
      ...(payload.conversationId ? { conversationId: payload.conversationId } : {}),
      ...(notificationCallId ? { callId: notificationCallId } : {}),
      ...(payload.guestName ? { guestName: payload.guestName } : {}),
      ...(notificationType ? { type: notificationType } : {}),
      groupKey: notificationCallId ? `chat:${notificationCallId}` : `notification:${notificationType || 'general'}`,
      notificationId,
    },
    notificationId,
  };

  logJson('[push:dispatch:route]', {
    socketEvent,
    type: notificationPayload.data.type || null,
  });

  const socketDelivered = Boolean(io && userId && !conversationHostPresent);

  let pushResult = {
    delivered: false,
    reason: 'disabled',
    tokenCount: 0,
    results: [],
  };

  if (socketDelivered) {
    const room = Number(protocolVersion) >= 2 ? `v2:host:${toObjectIdString(userId)}` : `host:${toObjectIdString(userId)}`;
    io.to(room).emit('notification:incoming', notificationPayload);
  }

  if (sendPush && !conversationHostPresent) {
    logJson('[push:dispatch:push:start]', {
      socketEvent,
    });
    pushResult = userId
      ? await sendPushNotificationToUser({
        userId,
        title: notificationPayload.title,
        body: notificationPayload.body,
        data: notificationPayload.data,
      })
      : await sendPushNotificationToAll({
        title: notificationPayload.title,
        body: notificationPayload.body,
        data: notificationPayload.data,
      });
  }

  if (!sendPush || conversationHostPresent) {
    warnJson('[push:dispatch:push-disabled]', {
      socketEvent,
      reason: conversationHostPresent ? 'host_in_conversation' : 'disabled',
    });
  }

  logJson('[push:dispatch:done]', {
    socketEvent,
    socketDelivered,
    pushDelivered: pushResult.delivered || false,
    pushReason: pushResult.reason || null,
    tokenCount: pushResult.tokenCount || 0,
    pushResultStatuses: Array.isArray(pushResult.results)
      ? pushResult.results.map((result) => ({
        ok: result.ok,
        status: result.status,
        count: result.count,
      }))
      : [],
  });

  return {
    notificationId,
    socketDelivered,
    pushResult,
    payload: notificationPayload,
  };
}

module.exports = {
  clearPushTokenAssociation,
  dispatchNotification,
  listPushTokensForUser,
  listAllEnabledPushTokens,
  sendExpoPushMessages,
  sendPushNotificationToUser,
  sendPushNotificationToAll,
  upsertPushToken,
};
