import { createRemoteJWKSet, jwtVerify } from 'jose';

const FIREBASE_PROJECT_ID = 'kestrel-desk-f4b57';
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export type FirebaseAuthStatus = 'authenticated' | 'unauthenticated' | 'unavailable';

export async function verifyFirebaseIdToken(authorization: string | undefined): Promise<FirebaseAuthStatus> {
  const tokenMatch = authorization?.match(/^Bearer ([A-Za-z0-9._-]+)$/);
  if (!tokenMatch) return 'unauthenticated';

  try {
    const { payload } = await jwtVerify(tokenMatch[1], FIREBASE_JWKS, {
      algorithms: ['RS256'],
      audience: FIREBASE_PROJECT_ID,
      issuer: FIREBASE_ISSUER,
    });
    return typeof payload.sub === 'string' && payload.email_verified === true
      ? 'authenticated'
      : 'unauthenticated';
  } catch (error) {
    return error instanceof TypeError ? 'unavailable' : 'unauthenticated';
  }
}
