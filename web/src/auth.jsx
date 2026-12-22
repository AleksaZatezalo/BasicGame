import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, setUnauthorizedHandler } from './api.js';
import { arena } from './arenaSocket.js';
import { clearDraft } from './drafts.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const res = await api.me();
      setAccount(res.account || null);
      if (!res.account) arena.setPlayerState(null);
      else if (res.state && !arena.getUi().playerState) arena.setPlayerState(res.state);
    } catch (err) {
      setAccount(null);
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Any 401 means the session is gone: forget the account so protected pages show the login prompt.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAccount(null);
      arena.setPlayerState(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const signIn = useCallback(async (call) => {
    const res = await call();
    setAccount(res.account);
    setError(null);
    arena.setPlayerState(res.state || null);
    arena.reconnect();
    return res.account;
  }, []);

  const login = useCallback((handle, password) => signIn(() => api.login(handle, password)), [signIn]);
  const register = useCallback((handle, password) => signIn(() => api.register(handle, password)), [signIn]);

  const accountId = account ? account.id : null;

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // the session is gone either way
    }
    if (accountId !== null) clearDraft(accountId);
    setAccount(null);
    arena.setPlayerState(null);
    arena.reconnect();
  }, [accountId]);

  const setApiToken = useCallback((apiToken) => {
    setAccount((current) => (current ? { ...current, apiToken } : current));
  }, []);

  const value = useMemo(
    () => ({ account, loading, error, refresh, login, register, logout, setApiToken }),
    [account, loading, error, refresh, login, register, logout, setApiToken],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
