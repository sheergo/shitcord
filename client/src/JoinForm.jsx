import { useState } from 'react';
import { unlockAudio } from './sounds';
import { getStorage, setStorage } from './utils/storage';

function getStoredNickname() {
  return getStorage('nickname') || '';
}

export default function JoinForm({ onJoin, onAdmin }) {
  const invite = new URLSearchParams(window.location.search).get('invite') || '';
  const isRegister = invite.length > 0;

  const [nickname, setNickname] = useState(getStoredNickname);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    // Prime the UI sounds while the tap's user activation is still live. This
    // must run BEFORE the login fetch: awaiting yields to the event loop, and a
    // play() issued after that falls outside the gesture and is ignored by iOS —
    // which is why chat sounds were silent on iPhone.
    unlockAudio();
    setError('');
    if (isRegister && password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      const body = isRegister
        ? { code: invite, nickname: nickname.trim() || 'Anonymous', password }
        : { nickname: nickname.trim() || 'Anonymous', password };
      const res = await fetch(isRegister ? '/api/register' : '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Connection failed');
        return;
      }
      setStorage('nickname', nickname.trim() || 'Anonymous');
      onJoin(data.token);
    } catch {
      setError('Connection failed — is the server running?');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex items-center justify-center h-full bg-ink p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm bg-ink2 border-4 border-line shadow-brut p-8 space-y-6"
      >
        <div className="text-center space-y-2">
          <h1 className="font-display text-4xl text-paper">💩 SHITCORD</h1>
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-paper/50">
            {isRegister ? 'Create account' : 'Voice chat'}
          </p>
        </div>

        {isRegister && (
          <div className="bg-ink border-2 border-blaze px-3 py-2 text-xs font-bold uppercase tracking-wider text-blaze">
            Invite code: {invite}
          </div>
        )}

        <div>
          <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="nickname">
            Nickname
          </label>
          <input
            id="nickname"
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            onBlur={(e) => setNickname(e.target.value.trim())}
            className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
            placeholder="How others see you"
            autoComplete="off"
          />
        </div>

        <div>
          <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
            placeholder={isRegister ? 'At least 8 characters' : 'Your password'}
          />
        </div>

        {isRegister && (
          <div>
            <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="confirm">
              Confirm password
            </label>
            <input
              id="confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
              placeholder="Same again"
            />
          </div>
        )}

        {error && (
          <p className="text-danger text-sm font-bold text-center bg-danger/10 border-2 border-danger py-2 px-3">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-3 bg-electric text-paper font-bold uppercase tracking-wider text-base border-4 border-line shadow-brut hover:brightness-110 disabled:opacity-50 active:translate-x-2 active:translate-y-2 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2"
        >
          {loading ? 'Working...' : isRegister ? 'Create account & join' : 'Log in'}
        </button>

        {onAdmin && (
          <button
            type="button"
            onClick={onAdmin}
            className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] text-paper/30 hover:text-blaze transition-colors"
          >
            Admin
          </button>
        )}
      </form>
    </div>
  );
}
