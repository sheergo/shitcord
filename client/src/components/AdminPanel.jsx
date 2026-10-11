import { useState, useCallback } from 'react';

export default function AdminPanel({ onBack }) {
  const [adminToken, setAdminToken] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [invites, setInvites] = useState([]);
  const [users, setUsers] = useState([]);
  const [lastLink, setLastLink] = useState('');
  const [lastCode, setLastCode] = useState('');
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);

  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  const refresh = useCallback(async (token = adminToken) => {
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    try {
      const [invRes, usrRes] = await Promise.all([
        fetch('/api/admin/invites', { headers: auth }),
        fetch('/api/admin/users', { headers: auth }),
      ]);
      if (invRes.status === 401 || usrRes.status === 401) {
        setAdminToken('');
        return;
      }
      setInvites((await invRes.json()).invites || []);
      setUsers((await usrRes.json()).users || []);
    } catch {
      setError('Connection failed');
    }
  }, [adminToken]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Login failed');
        return;
      }
      setAdminToken(data.token);
      setPassword('');
      await refresh(data.token);
    } catch {
      setError('Connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleNewInvite = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/invites', { method: 'POST', headers });
      const data = await res.json();
      setLastLink(data.link);
      setLastCode(data.code);
      await refresh();
    } catch {
      setError('Connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (code) => {
    await fetch(`/api/admin/invites/${code}`, { method: 'DELETE', headers });
    await refresh();
  };

  const handleDeleteUser = async (user) => {
    if (!window.confirm(`Delete ${user.nickname}? They'll need a fresh invite to rejoin.`)) return;
    await fetch(`/api/admin/users/${user.id}`, { method: 'DELETE', headers });
    await refresh();
  };

  const handleToggleAdmin = async (user) => {
    const makeAdmin = !user.is_admin;
    if (makeAdmin && !window.confirm(`Make ${user.nickname} an admin? They'll be able to kick people from the room.`)) return;
    await fetch(`/api/admin/users/${user.id}/admin`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ isAdmin: makeAdmin }),
    });
    await refresh();
  };

  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  // Admin login screen
  if (!adminToken) {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <form onSubmit={handleLogin} className="w-full max-w-sm bg-ink2 border-4 border-line shadow-brut p-8 space-y-6">
          <div className="text-center">
            <h1 className="font-display text-2xl text-paper">ADMIN</h1>
          </div>
          <div>
            <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="adminpw">
              Admin password
            </label>
            <input
              id="adminpw"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
              autoComplete="off"
            />
          </div>
          {error && (
            <p className="text-danger text-sm font-bold text-center bg-danger/10 border-2 border-danger py-2 px-3">{error}</p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 bg-electric text-paper font-bold uppercase tracking-wider text-base border-4 border-line shadow-brut active:translate-x-2 active:translate-y-2 active:shadow-none transition-all duration-100"
          >
            {busy ? 'Checking...' : 'Enter'}
          </button>
          <button
            type="button"
            onClick={onBack}
            className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] text-paper/30 hover:text-blaze transition-colors"
          >
            Back
          </button>
        </form>
      </div>
    );
  }

  // Dashboard
  return (
    <div className="h-full bg-ink p-4 overflow-y-auto">
      <div className="max-w-xl mx-auto space-y-4">
        <div className="flex items-center justify-between bg-ink2 border-4 border-line shadow-brut p-4">
          <h1 className="font-display text-xl text-paper">ADMIN PANEL</h1>
          <button
            onClick={onBack}
            className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
          >
            ← Back
          </button>
        </div>

        <div className="bg-ink2 border-4 border-line shadow-brut p-4 space-y-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-paper/60">Invites</h2>
          <button
            onClick={handleNewInvite}
            disabled={busy}
            className="w-full py-2.5 bg-electric text-paper font-bold uppercase tracking-wider text-sm border-4 border-line shadow-brut-sm active:translate-x-1 active:translate-y-1 active:shadow-none transition-all duration-100 disabled:opacity-50"
          >
            + New invite
          </button>
          {lastCode && (
            <div className="bg-ink border-2 border-blaze p-3 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-blaze">Fresh invite</p>
              <p className="text-paper text-sm font-mono break-all">{lastLink}</p>
              <div className="flex gap-2">
                <button onClick={() => copy(lastLink, 'link')} className="flex-1 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink2 border-2 border-line text-paper/80 active:translate-x-0.5 active:translate-y-0.5 transition-all duration-100">
                  {copied === 'link' ? 'Copied!' : 'Copy link'}
                </button>
                <button onClick={() => copy(lastCode, 'code')} className="flex-1 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink2 border-2 border-line text-paper/80 active:translate-x-0.5 active:translate-y-0.5 transition-all duration-100">
                  {copied === 'code' ? 'Copied!' : 'Copy code'}
                </button>
              </div>
            </div>
          )}
          {invites.length > 0 && (
            <ul className="space-y-1">
              {invites.map((i) => (
                <li key={i.code} className="flex items-center justify-between gap-2 bg-ink border-2 border-line px-3 py-2">
                  <span className="text-sm font-mono text-paper/80">{i.code}</span>
                  <button onClick={() => handleRevoke(i.code)} className="text-[11px] font-bold uppercase tracking-wider text-danger hover:underline">
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-ink2 border-4 border-line shadow-brut p-4 space-y-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-paper/60">Users ({users.length})</h2>
          <ul className="space-y-1">
            {users.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-2 bg-ink border-2 border-line px-3 py-2">
                <span className="flex items-center gap-2 min-w-0">
                  <span className="text-sm font-bold uppercase tracking-wide text-paper truncate">{u.nickname}</span>
                  {u.is_admin && (
                    <span className="text-[10px] font-bold uppercase tracking-wider text-ink bg-blaze px-1.5 py-0.5 border border-line shrink-0">
                      Admin
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-3 shrink-0">
                  <button onClick={() => handleToggleAdmin(u)} className="text-[11px] font-bold uppercase tracking-wider text-electric hover:underline">
                    {u.is_admin ? 'Revoke admin' : 'Make admin'}
                  </button>
                  <button onClick={() => handleDeleteUser(u)} className="text-[11px] font-bold uppercase tracking-wider text-danger hover:underline">
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <p className="text-danger text-sm font-bold text-center bg-danger/10 border-2 border-danger py-2 px-3">{error}</p>
        )}
      </div>
    </div>
  );
}
