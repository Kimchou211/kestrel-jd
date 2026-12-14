import { auth } from './firebase';

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : input.toString(), window.location.origin);
  if (target.origin !== window.location.origin || !target.pathname.startsWith('/api/')) {
    throw new Error("Authenticated requests are limited to this app's API.");
  }

  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with a verified account to use this feature.');
  }

  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  headers.set('Authorization', `Bearer ${await user.getIdToken()}`);
  return fetch(input, { ...init, headers });
}
