// In-memory, per process: enough for a single server; use Redis if you scale out.
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;

const failures = new Map<string, { count: number; firstAt: number }>();

export function isLoginLocked(email: string) {
  const entry = failures.get(email);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > WINDOW_MS) {
    failures.delete(email);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

export function recordLoginFailure(email: string) {
  const entry = failures.get(email);
  if (!entry || Date.now() - entry.firstAt > WINDOW_MS) {
    failures.set(email, { count: 1, firstAt: Date.now() });
  } else {
    entry.count++;
  }
}

export function clearLoginFailures(email: string) {
  failures.delete(email);
}
