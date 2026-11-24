import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { authApi } from '../api/endpoints';
import { TOKEN_STORAGE_KEY } from '../api/client';
import type { SlackStatus, User } from '../types';

interface AuthContextValue {
  user: User | null;
  slack: SlackStatus;
  loading: boolean;
  setSession: (token: string, user?: User) => Promise<void>;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [slack, setSlack] = useState<SlackStatus>({ connected: false });
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!token) {
      setUser(null);
      setSlack({ connected: false });
      setLoading(false);
      return;
    }

    try {
      const { data } = await authApi.me();
      setUser(data.user);
      setSlack(data.slack);
    } catch {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      setUser(null);
      setSlack({ connected: false });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const setSession = useCallback(
    async (token: string, incomingUser?: User) => {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
      if (incomingUser) {
        setUser(incomingUser);
      }
      await refreshUser();
    },
    [refreshUser]
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // ignore network error on logout
    }
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setUser(null);
    setSlack({ connected: false });
  }, []);

  return (
    <AuthContext.Provider value={{ user, slack, loading, setSession, refreshUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}