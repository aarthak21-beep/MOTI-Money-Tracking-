export const CLOUD_WORKER_URL = 'https://moti-cloud-storage.motidiagnostics.workers.dev';
const SESSION_KEY = 'moti_finova_cloud_session_v1';

type SessionPayload = { token: string; expiresAt: number };

export function getPinSession(): string | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as SessionPayload;
    if (!session.token || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return session.token;
  } catch {
    return null;
  }
}

export function clearPinSession(): void {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* storage unavailable */ }
}

export async function loginWithPin(pin: string): Promise<string> {
  const response = await fetch(`${CLOUD_WORKER_URL}/api/auth/pin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin }),
    cache: 'no-store',
  });
  const body = await response.json().catch(() => ({})) as { token?: string; expiresAt?: number; error?: string; retryAfterSeconds?: number };
  if (!response.ok || !body.token || !body.expiresAt) {
    const suffix = body.retryAfterSeconds ? ` Try again in ${Math.ceil(body.retryAfterSeconds / 60)} minute(s).` : '';
    throw new Error((body.error || `PIN verification failed (${response.status}).`) + suffix);
  }
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token: body.token, expiresAt: body.expiresAt }));
  return body.token;
}

export async function getCloudSessionToken(): Promise<string> {
  const token = getPinSession();
  if (!token) {
    clearPinSession();
    window.dispatchEvent(new Event('moti-cloud-session-expired'));
    throw new Error('Secure session expired. Unlock MOTI Finova again.');
  }
  return token;
}
