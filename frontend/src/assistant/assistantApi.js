// REST client of the Smart OPD Care Navigator (backend /api/ai-assistant/*).
// Works signed out (landing / sign-in page); a stored patient session unlocks token status and
// booking. Unlike the portal client, a 401 here never signs the tab out: the assistant just
// answers as signed out and offers a sign-in button.
import { API_URL } from '../api/client.js';
import { SESSION_KEYS } from '../utils/unifiedSession.js';
import { parseSse } from './format.js';

export class AssistantError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function storedPatientToken() {
  try {
    return window.localStorage.getItem(SESSION_KEYS.patient.token);
  } catch {
    return null;
  }
}

export function storedPatientUser() {
  try {
    return JSON.parse(window.localStorage.getItem(SESSION_KEYS.patient.user) || 'null');
  } catch {
    return null;
  }
}

async function call(method, path, body, { auth = true } = {}) {
  const token = auth ? storedPatientToken() : null;
  let res;
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new AssistantError(0, 'NETWORK', 'Cannot reach the Smart OPD server. Check the connection and try again.');
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    throw new AssistantError(res.status, json?.error?.code || 'ERROR', json?.error?.message || `Request failed (${res.status})`);
  }
  return json;
}

/**
 * Streamed chat (Server-Sent Events). Calls handlers.onDelta(text) / onTool(name) / onReset() while
 * the answer is written and resolves with the final payload (same shape as POST /chat). If the
 * server answers with plain JSON (older backend, proxy) that JSON is the final payload.
 */
async function chatStream(body, { signal, onDelta, onTool, onReset } = {}) {
  const token = storedPatientToken();
  let res;
  try {
    res = await fetch(`${API_URL}/api/ai-assistant/chat/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new AssistantError(0, 'NETWORK', 'Cannot reach the Smart OPD server. Check the connection and try again.');
  }
  const type = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
  if (!res.ok || !type.includes('text/event-stream') || !res.body || !res.body.getReader) {
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* empty body */
    }
    if (!res.ok) throw new AssistantError(res.status, json?.error?.code || 'ERROR', json?.error?.message || `Request failed (${res.status})`);
    return json;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = null;
  for (;;) {
    const { value, done: finished } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    const parsed = parseSse(finished ? `${buffer}\n\n` : buffer);
    buffer = parsed.rest || '';
    for (const { event, data } of parsed.events) {
      if (event === 'delta' && onDelta) onDelta(data.text || '');
      else if (event === 'tool' && onTool) onTool(data.name);
      else if (event === 'reset' && onReset) onReset();
      else if (event === 'done') done = data;
      else if (event === 'error') throw new AssistantError(500, 'ASSISTANT_ERROR', data.message || 'The assistant could not answer right now.');
    }
    if (finished) break;
  }
  if (!done) throw new AssistantError(0, 'NETWORK', 'The answer was cut off. Please try again.');
  return done;
}

export const assistantApi = {
  status: () => call('GET', '/ai-assistant/status', undefined, { auth: false }),
  /** body: { messages, intent?, params?, lang, location? } */
  chat: (body) => call('POST', '/ai-assistant/chat', body),
  chatStream,
  /** Thumbs up / down on an answer. */
  feedback: (body) => call('POST', '/ai-assistant/feedback', body),
  /** Cancel a waiting token the patient confirmed in a cancel card (same endpoint as the token pass). */
  cancelToken: (id) => call('DELETE', `/tokens/${id}`),
  /** Issue the OPD token the patient confirmed in a booking card (same endpoint as the portal). */
  confirmToken: (doctorId) => call('POST', '/tokens', { doctorId }),
};
