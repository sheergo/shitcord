import { useState } from 'react';
import JoinForm from './JoinForm';
import AdminPanel from './components/AdminPanel';
import Room from './Room';
import { getStorage, setStorage, removeStorage } from './utils/storage';

function getStoredToken() {
  const token = getStorage('token');
  if (!token) return null;
  try {
    // JWT payloads are base64url — normalize before atob (atob mishandles -/_)
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.exp * 1000 < Date.now()) {
      removeStorage('token');
      return null;
    }
  } catch {
    removeStorage('token');
    return null;
  }
  return token;
}

export default function App() {
  const [token, setToken] = useState(getStoredToken);
  const [showAdmin, setShowAdmin] = useState(false);

  const handleJoin = (newToken) => {
    setStorage('token', newToken);
    setToken(newToken);
  };

  const handleLeave = () => {
    removeStorage('token');
    setToken(null);
  };

  if (showAdmin) {
    return <AdminPanel onBack={() => setShowAdmin(false)} />;
  }

  if (!token) {
    return <JoinForm onJoin={handleJoin} onAdmin={() => setShowAdmin(true)} />;
  }

  return <Room token={token} onLeave={handleLeave} />;
}
