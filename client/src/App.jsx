import { useState, useCallback } from 'react';

function getStoredToken() {
  const stored = localStorage.getItem('voxroom_token');
  if (!stored) return null;
  try {
    // Check if JWT is expired (decode payload, check exp)
    const payload = JSON.parse(atob(stored.split('.')[1]));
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

// Placeholder components — will be replaced in Tasks 4 and 5
function JoinForm({ onJoin }) {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center text-gray-400">JoinForm — Task 4</div>
    </div>
  );
}

function Room({ token, onLeave }) {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center text-gray-400">Room — Task 5</div>
    </div>
  );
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
