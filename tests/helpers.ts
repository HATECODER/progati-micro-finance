import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.DEMO_MODE = 'true';
// Tests compute dates in UTC; pin the business date to UTC so they agree at any hour.
process.env.BUSINESS_TIMEZONE = 'UTC';
process.env.DEMO_PASSWORD = 'test-password-123';
export const PASSWORD = 'test-password-123';

export interface TestApi {
  base: string;
  server: Server;
  call: (path: string, opts?: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> }) => Promise<{ status: number; data: any; headers: Headers }>;
  login: (email: string) => Promise<string>;
  key: () => string;
  close: () => Promise<void>;
}

export async function startTestServer(options: { rateLimits?: boolean } = {}): Promise<TestApi> {
  const { initDb } = await import('../src/server/db/client.ts');
  await initDb({ pgliteDir: 'memory', databaseUrl: '' }); // fresh embedded Postgres per test file
  const { createApp } = await import('../server.ts');
  const app = createApp({ rateLimits: options.rateLimits ?? false });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call: TestApi['call'] = async (path, { method = 'GET', token, body, headers = {} } = {}) => {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h.Authorization = `Bearer ${token}`;
    const r = await fetch(base + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const data = await r.json().catch(() => null);
    return { status: r.status, data, headers: r.headers };
  };

  const login = async (email: string) => {
    const r = await call('/api/public/login', { method: 'POST', body: { email, password: PASSWORD } });
    if (r.status !== 200) throw new Error(`login ${email} failed: ${r.status} ${JSON.stringify(r.data)}`);
    return r.data.token as string;
  };

  return {
    base,
    server,
    call,
    login,
    key: () => crypto.randomUUID(),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Disburse a loan through the full workflow: `applicant` applies, `approver` (a different person)
 * approves, `disburser` (default: the approver) disburses. Returns the first response that fails, or
 * the disbursement response: `{ status: 201, data: { loan, application, warnings } }`.
 */
export async function disburseLoan(
  api: TestApi,
  body: Record<string, unknown>,
  tokens: { applicant: string; approver: string; disburser?: string },
) {
  const applied = await api.call('/api/loan-applications', { method: 'POST', token: tokens.applicant, body });
  if (applied.status !== 201) return applied;
  const id = applied.data.application.id as string;
  const approved = await api.call(`/api/loan-applications/${id}/approve`, { method: 'POST', token: tokens.approver, body: {} });
  if (approved.status !== 200) return approved;
  return api.call(`/api/loan-applications/${id}/disburse`, {
    method: 'POST',
    token: tokens.disburser ?? tokens.approver,
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  });
}
