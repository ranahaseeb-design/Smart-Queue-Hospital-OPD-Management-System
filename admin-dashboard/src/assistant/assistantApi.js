// REST client of the Smart OPD Care Navigator (backend /api/ai-assistant/*).
// Works signed out (landing / sign-in page); a stored patient session unlocks token status and
// booking. Unlike the portal client, a 401 here never signs the tab out: the assistant just
// answers as signed out and offers a sign-in button.
import { API_URL } from '../api/client.js';
import { SESSION_KEYS } from '../utils/unifiedSession.js';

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

export const assistantApi = {
  status: () => call('GET', '/ai-assistant/status', undefined, { auth: false }),
  /** body: { messages, intent?, params?, lang, location? } */
  chat: (body) => call('POST', '/ai-assistant/chat', body),
  /** Issue the OPD token the patient confirmed in a booking card (same endpoint as the portal). */
  confirmToken: (doctorId) => call('POST', '/tokens', { doctorId }),
};
