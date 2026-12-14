import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { verifyFirebaseIdToken } from '../src/server/firebaseAuth.ts';

const projectId = 'kestrel-desk-f4b57';
const issuer = `https://securetoken.google.com/${projectId}`;
const jwksUrl = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('Firebase API authorization requires a signed token with verified email and correct audience', async (context) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'test-firebase-key';
  publicJwk.alg = 'RS256';
  publicJwk.use = 'sig';

  globalThis.fetch = (async (input) => {
    assert.equal(String(input), jwksUrl);
    return Response.json(
      { keys: [publicJwk] },
      { headers: { 'Cache-Control': 'public, max-age=3600' } }
    );
  }) as typeof fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });

  const createToken = (emailVerified: boolean, audience = projectId) =>
    new SignJWT({ email: 'user@example.com', email_verified: emailVerified })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-firebase-key', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject('test-user')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

  const validToken = await createToken(true);
  const unverifiedToken = await createToken(false);
  const wrongAudienceToken = await createToken(true, 'another-project');

  assert.equal(await verifyFirebaseIdToken(undefined), 'unauthenticated');
  assert.equal(await verifyFirebaseIdToken('Bearer not-a-jwt'), 'unauthenticated');
  assert.equal(await verifyFirebaseIdToken(`Bearer ${validToken}`), 'authenticated');
  assert.equal(await verifyFirebaseIdToken(`Bearer ${unverifiedToken}`), 'unauthenticated');
  assert.equal(await verifyFirebaseIdToken(`Bearer ${wrongAudienceToken}`), 'unauthenticated');
});
