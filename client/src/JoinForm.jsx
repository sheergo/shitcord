import { useState } from 'react';

function getStoredNickname() {
  return localStorage.getItem('voxroom_nickname') || '';
}

export default function JoinForm({ onJoin }) {
  const [nickname, setNickname] = useState(getStoredNickname);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, nickname: nickname.trim() || 'Anonymous' }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || 'Connection failed');
        return;
      }

      localStorage.setItem('voxroom_nickname', nickname.trim() || 'Anonymous');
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
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-paper/50">Voice chat</p>
        </div>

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
            Room password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
            placeholder="Shared room password"
          />
        </div>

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
          {loading ? 'Joining...' : 'Join room'}
        </button>
      </form>
    </div>
  );
}
