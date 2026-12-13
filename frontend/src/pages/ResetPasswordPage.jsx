// Reset password (UC-01, alternative flow A2): opened from the e-mailed link /reset-password?code=…
// The patient chooses a new password; the code works once and for 30 minutes.
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import AppLogo from '@staff/components/AppLogo.jsx';
import { api, errorMessage } from '../api/client.js';
import '@staff/styles/portal.css';

export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const code = params.get('code') || '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const pwId = useId();
  const confirmId = useId();

  async function submit(e) {
    e.preventDefault();
    if (password.length < 6) return setError('The password needs at least 6 characters.');
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    setError(null);
    try {
      await api.resetPassword(code, password);
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
    return undefined;
  }

  return (
    <main className="portal-reset">
      <div className="portal-reset-card">
        <AppLogo />
        <h1>Choose a new password</h1>
        {!code ? (
          <p className="portal-error" role="alert">This link is incomplete. Ask for a new one from the sign-in page.</p>
        ) : done ? (
          <p role="status">Your password has been changed. You can now sign in with it.</p>
        ) : (
          <form onSubmit={submit} noValidate>
            <div className="portal-field">
              <label className="portal-label" htmlFor={pwId}>New password (6+ characters)</label>
              <input id={pwId} className="portal-input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
            </div>
            <div className="portal-field">
              <label className="portal-label" htmlFor={confirmId}>Repeat new password</label>
              <input id={confirmId} className="portal-input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={busy} />
            </div>
            {error && <p className="portal-error" role="alert">{error}</p>}
            <button type="submit" className="portal-submit" disabled={busy}>{busy ? 'Saving…' : 'Save new password'}</button>
          </form>
        )}
        <Link className="portal-link-btn" to="/login">Back to sign in</Link>
      </div>
    </main>
  );
}
