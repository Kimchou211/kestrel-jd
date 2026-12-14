import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';

const MESSAGES: Record<string, string> = {
  'auth/email-already-in-use': 'This email already has an account. Log in instead.',
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/weak-password': 'Use a password with at least 6 characters.',
  'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
  'auth/operation-not-allowed': 'Email/Password sign-in is not enabled in the Firebase console yet.',
  'auth/unauthorized-domain': `Add "${window.location.hostname}" to Firebase Authentication authorized domains, or use email and password.`,
  'auth/popup-blocked': 'The browser blocked the Google window. Allow pop-ups and try again.',
  'auth/network-request-failed': 'Network error. Check your connection or ad blocker.',
};

const explain = (error: unknown) => {
  const code = (error as { code?: string })?.code || '';
  return MESSAGES[code] || (error as Error)?.message || 'Something went wrong.';
};

export const AuthModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [unverified, setUnverified] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await task();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code !== 'auth/popup-closed-by-user') setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (mode === 'register') {
        const { user } = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (name.trim()) await updateProfile(user, { displayName: name.trim() });
        await sendEmailVerification(user);
        setUnverified(true);
        return;
      }
      const { user } = await signInWithEmailAndPassword(auth, email.trim(), password);
      if (user.emailVerified) onClose();
      else setUnverified(true);
    });
  };

  const checkVerified = () =>
    run(async () => {
      await auth.currentUser?.reload();
      if (!auth.currentUser?.emailVerified) {
        setNotice('Not verified yet. Open the link in your email, then press the button again.');
        return;
      }
      await auth.currentUser.getIdToken(true);
      window.location.reload();
    });

  return createPortal(
    <div className="fx-auth" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fx-auth-card" role="dialog" aria-modal="true" aria-label="Account">
        <button type="button" className="fx-auth-close" onClick={onClose} aria-label="Close">×</button>

        {unverified ? (
          <>
            <h2>Verify your email</h2>
            <p className="fx-auth-hint">
              A verification link is needed for {auth.currentUser?.email} before cloud sync works. Check your inbox and spam folder.
            </p>
            <button type="button" className="fx-auth-primary" disabled={busy} onClick={checkVerified}>
              I have verified
            </button>
            <button
              type="button"
              className="fx-auth-link"
              disabled={busy}
              onClick={() => run(async () => {
                if (auth.currentUser) await sendEmailVerification(auth.currentUser);
                setNotice('Verification email sent again.');
              })}
            >
              Send the email again
            </button>
            <button type="button" className="fx-auth-link" onClick={() => run(async () => { await signOut(auth); setUnverified(false); })}>
              Use another account
            </button>
          </>
        ) : (
          <>
            <h2>{mode === 'login' ? 'Log in' : 'Create account'}</h2>
            <div className="fx-auth-tabs">
              {(['login', 'register'] as const).map((m) => (
                <button key={m} type="button" className={mode === m ? 'is-on' : ''} onClick={() => { setMode(m); setError(''); setNotice(''); }}>
                  {m === 'login' ? 'Log in' : 'Register'}
                </button>
              ))}
            </div>
            <form onSubmit={submit}>
              {mode === 'register' && (
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" aria-label="Name" autoComplete="name" maxLength={100} />
              )}
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" aria-label="Email" autoComplete="email" />
              <input
                type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="Password" aria-label="Password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
              <button type="submit" className="fx-auth-primary" disabled={busy}>
                {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Register'}
              </button>
            </form>
            {mode === 'login' && (
              <button
                type="button"
                className="fx-auth-link"
                disabled={busy}
                onClick={() => run(async () => {
                  await sendPasswordResetEmail(auth, email.trim());
                  setNotice('If that email has an account, a reset link has been sent.');
                })}
              >
                Forgot password?
              </button>
            )}
            <button type="button" className="fx-auth-google" disabled={busy} onClick={() => run(async () => { await signInWithPopup(auth, googleAuthProvider); onClose(); })}>
              Continue with Google
            </button>
          </>
        )}

        {error && <p className="fx-auth-error" role="alert">{error}</p>}
        {notice && <p className="fx-auth-hint" role="status">{notice}</p>}
      </div>
    </div>,
    document.body
  );
};
