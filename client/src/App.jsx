import { useState, useCallback } from 'react';
import JoinForm from './JoinForm';
import Room from './Room';

function getStoredToken() {
  const stored = localStorage.getItem('voxroom_token');
  if (!stored) return null;
  try {
    // Check if JWT is expired (decode payload, check exp)
    const base64 = stored.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64));
    if (payload.exp && payload.exp * 1000 < Date.now()) {
      localStorage.removeItem('voxroom_token');
      return null;
    }
    return stored;
  } catch {
    localStorage.removeItem('voxroom_token');
    return null;
  }
}

export default function App() {
  const [token, setToken] = useState(getStoredToken);

  const handleJoin = useCallback((newToken) => {
    localStorage.setItem('voxroom_token', newToken);
    setToken(newToken);
  }, []);

  const handleLeave = useCallback(() => {
    localStorage.removeItem('voxroom_token');
    setToken(null);
  }, []);

  if (!token) {
    return <JoinForm onJoin={handleJoin} />;
  }

  return <Room token={token} onLeave={handleLeave} />;
}
