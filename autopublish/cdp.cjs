/** 建立轻量 CDP 会话；断线或超时会立即结束对应请求。 */
async function connectSocket(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error('WS_OPEN_TIMEOUT')); }, 8000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('WS_ERROR')); };
    ws.onclose = () => { clearTimeout(timer); reject(new Error('WS_CLOSED')); };
  });
  let seq = 0;
  const pending = new Map();
  const listeners = [];
  const rejectPending = () => {
    for (const q of pending.values()) { clearTimeout(q.timer); q.reject(new Error('CDP_CLOSED')); }
    pending.clear();
  };
  ws.onclose = rejectPending;
  ws.onerror = rejectPending;
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const q = pending.get(message.id);
    if (q) {
      pending.delete(message.id);
      clearTimeout(q.timer);
      message.error ? q.reject(new Error(JSON.stringify(message.error))) : q.resolve(message.result);
    } else if (message.method) {
      listeners.forEach((fn) => fn(message));
    }
  };
  return {
    send(method, params = {}, timeoutMs = 20000) {
      if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP_CLOSED'));
      return new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('CDP_TIMEOUT ' + method));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try { ws.send(JSON.stringify({ id, method, params })); }
        catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    },
    close() { rejectPending(); ws.close(); },
    on(fn) { listeners.push(fn); },
  };
}

async function getJSON(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('CDP_HTTP_' + response.status);
  return response.json();
}

module.exports = { connectSocket, getJSON };
