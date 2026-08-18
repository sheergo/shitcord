import { useState } from 'react';
import JoinForm from './JoinForm';
import AdminPanel from './components/AdminPanel';
import Room from './Room';

function getStoredToken() {
  const token = localStorage.getItem('voxroom_token');
  if (!token) return null;
  try {
    // JWT payloads are base64url — normalize before atob (atob mishandles -/_)
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (payload.exp * 1000 < Date.now()) {
      localStorage.removeItem('voxroom_token');
      return null;
    }
  } catch {
    localStorage.removeItem('voxroom_token');
    return null;
  }
  return token;
}

export default function App() {
  const [token, setToken] = useState(getStoredToken);
  const [showAdmin, setShowAdmin] = useState(false);

  const handleJoin = (newToken) => {
    localStorage.setItem('voxroom_token', newToken);
    setToken(newToken);
  };

  const handleLeave = () => {
    localStorage.removeItem('voxroom_token');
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
