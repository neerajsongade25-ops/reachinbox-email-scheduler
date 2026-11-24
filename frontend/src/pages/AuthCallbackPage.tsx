import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Spinner } from '../components/ui/Spinner';

export function AuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { setSession } = useAuth();

  useEffect(() => {
    const token = searchParams.get('token');
    if (!token) {
      navigate('/login?error=missing_token', { replace: true });
      return;
    }

    setSession(token)
      .then(() => navigate('/dashboard', { replace: true }))
      .catch(() => navigate('/login?error=session_failed', { replace: true }));
  }, [searchParams, setSession, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-white">
      <Spinner label="Completing Google sign-in..." />
    </div>
  );
}