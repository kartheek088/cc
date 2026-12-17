import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';

const AuthContext = createContext(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState(null);
  const [profileError, setProfileError] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const [isRecovery, setIsRecovery] = useState(() =>
    typeof window !== 'undefined' &&
    (window.location.hash.includes('type=recovery') ||
      window.location.search.includes('type=recovery'))
  );
  const requestSeqRef = useRef(0);

  const loadProfile = useCallback(async (userId) => {
    const seq = ++requestSeqRef.current;

    if (!userId) {
      setProfile(null);
      setProfileError('');
      setProfileLoading(false);
      return;
    }

    setProfileLoading(true);
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select(
          'id,pid,full_name,email,phone,institution,department,year_of_study,wishlist,role,status,created_at'
        )
        .eq('id', userId)
        .single();

      if (seq !== requestSeqRef.current) return;

      if (error) {
        setProfile(null);
        setProfileError(error.message || 'Unable to load profile.');
      } else {
        setProfile(data);
        setProfileError('');
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setProfile(null);
      setProfileError(err?.message || 'Unable to load profile.');
    } finally {
      if (seq === requestSeqRef.current) {
        setProfileLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let active = true;

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          setSession(null);
          setProfileError(error.message);
        } else {
          setSession(data.session ?? null);
        }
        setAuthReady(true);
      })
      .catch((err) => {
        if (!active) return;
        setSession(null);
        setProfileError(err?.message || 'Failed to restore session.');
        setAuthReady(true);
      });

    // Keep onAuthStateChange strictly synchronous to avoid Supabase auth lock deadlocks.
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!active || event === 'INITIAL_SESSION') return;
      if (event === 'PASSWORD_RECOVERY') {
        setIsRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        setIsRecovery(false);
      }
      setSession(nextSession ?? null);
      setAuthReady(true);
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  const userId = session?.user?.id ?? null;

  useEffect(() => {
    if (!authReady) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadProfile(userId);
    });
    return () => {
      active = false;
    };
  }, [authReady, userId, loadProfile]);

  const refresh = useCallback(() => loadProfile(userId), [loadProfile, userId]);

  const logout = useCallback(async () => {
    setIsRecovery(false);
    await supabase.auth.signOut();
  }, []);

  const clearRecovery = useCallback(() => setIsRecovery(false), []);

  const loading = !authReady || (Boolean(userId) && profileLoading);

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        profileError,
        loading,
        isRecovery,
        clearRecovery,
        refresh,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
