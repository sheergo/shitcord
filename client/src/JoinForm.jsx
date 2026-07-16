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
    <div className="flex items-center justify-center h-full bg-gray-950">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm bg-gray-900 rounded-xl p-8 space-y-5 shadow-lg border border-gray-800"
      >
        <h1 className="text-2xl font-bold text-center">🎙️ VoxRoom</h1>

        <div>
          <label className="block text-sm text-gray-400 mb-1" htmlFor="nickname">
            Nickname
          </label>
          <input
            id="nickname"
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            onBlur={(e) => setNickname(e.target.value.trim())}
            className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-white"
            placeholder="How others see you"
            autoComplete="off"
          />
        </div>

        <div>
          <label className="block text-sm text-gray-400 mb-1" htmlFor="password">
            Room password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-white"
            placeholder="Shared room password"
          />
        </div>

        {error && (
          <p className="text-red-400 text-sm text-center bg-red-950/50 py-2 rounded">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg font-semibold transition-colors"
        >
          {loading ? 'Joining...' : 'Join Room'}
        </button>
      </form>
    </div>
  );
}
