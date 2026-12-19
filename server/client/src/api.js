import { t, localize } from './i18n';

// Thin fetch wrapper. Cookies carry the session; X-CSRF marks the request as same-origin app traffic.
/** What the app says whenever the server cannot be reached (the network is down, or the backend is restarting). */
export const networkMessage = () => t('Cannot reach the server. Check your connection and try again.');

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
  /** No answer from our API (status 0): the request never arrived, or a gateway answered for a backend that is down. */
  static network() {
    return new ApiError(0, networkMessage());
  }
}

const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVER_ERROR = 500;

const handlers = new Set();
export const addUnauthorizedHandler = (fn) => {
  handlers.add(fn);
  return () => handlers.delete(fn);
};

async function request(method, url, body, signal) {
  let res;
  try {
    res = await fetch(url, {
      method,
      signal,
      credentials: 'same-origin',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'X-CSRF': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw ApiError.network();
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    // A 5xx with no JSON body comes from the dev proxy / a gateway, not our API: the backend is down or restarting.
    if (res.status >= HTTP_SERVER_ERROR && !data) throw ApiError.network();
    const err = new ApiError(
      res.status,
      localize(data?.error, 'error') || t('Request failed ({status})', { status: res.status }),
      data?.code,
    );
    if (data?.details) err.details = data.details;
    if (res.status === HTTP_UNAUTHORIZED) handlers.forEach((h) => h(url, err));
    throw err;
  }
  return localize(data);
}

export const api = {
  get: (u, signal) => request('GET', u, undefined, signal),
  post: (u, b = {}) => request('POST', u, b),
  put: (u, b = {}) => request('PUT', u, b),
  patch: (u, b = {}) => request('PATCH', u, b),
  del: (u) => request('DELETE', u),
};
