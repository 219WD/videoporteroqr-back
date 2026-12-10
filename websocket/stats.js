function createWebSocketStats() {
  let totalConnections = 0;
  let disconnects = 0;
  const connectionsByProtocol = { legacy: 0, v2: 0 };
  const eventsByProtocol = { legacy: {}, v2: {} };
  const knownEvents = new Set(['host:join', 'chat:join', 'chat:session:start', 'chat:message:send', 'chat:typing', 'chat:message:delivered', 'chat:message:read']);

  return {
    trackConnect(protocolVersion = 1) {
      totalConnections += 1;
      connectionsByProtocol[Number(protocolVersion) >= 2 ? 'v2' : 'legacy'] += 1;
    },
    trackEvent(protocolVersion = 1, eventName = 'unknown') {
      const protocol = Number(protocolVersion) >= 2 ? 'v2' : 'legacy';
      const safeName = knownEvents.has(eventName) ? eventName : 'other';
      eventsByProtocol[protocol][safeName] = (eventsByProtocol[protocol][safeName] || 0) + 1;
    },
    trackDisconnect() {
      disconnects += 1;
    },
    snapshot(extra = {}) {
      return {
        activeConnections: extra.activeConnections || 0,
        totalConnections,
        disconnects,
        connectionsByProtocol: { ...connectionsByProtocol },
        eventsByProtocol: { legacy: { ...eventsByProtocol.legacy }, v2: { ...eventsByProtocol.v2 } },
      };
    },
  };
}

module.exports = {
  createWebSocketStats,
};
