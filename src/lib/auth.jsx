import { createContext, useCallback, useContext, useEffect, useState } from 'react';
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
  const [profile, setProfile] = useState(null);
  const [profileError, setProfileError] = useState('');
  const [loading, setLoading] = useState(true);
  const [isRecovery, setIsRecovery] = useState(() =>
    typeof window !== 'undefined' &&
    (window.location.hash.includes('type=recovery') ||
      window.location.search.includes('type=recovery'))
  );

  const loadProfile = useCallback(async (nextSession) => {
    if (!nextSession?.user?.id) {
      setProfile(null);
      setProfileError('');
      return;
    }

    const { data, error } = await supabase
      .from('profiles')
      .select('id,pid,full_name,email,phone,institution,department,year_of_study,wishlist,role,status,created_at')
      .eq('id', nextSession.user.id)
      .single();

    if (error) {
      setProfile(null);
      setProfileError(error.message || 'Unable to load profile.');
      return;
    }

    setProfile(data);
    setProfileError('');
  }, []);

  useEffect(() => {
    let active = true;

    supabase.auth
      .getSession()
      .then(async ({ data, error }) => {
        if (!active) return;
        if (error) {
          setSession(null);
          setProfile(null);
          setProfileError(error.message);
          setLoading(false);
          return;
        }
        setSession(data.session);
        await loadProfile(data.session);
        if (active) setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setProfileError(err.message || 'Failed to restore session.');
        setLoading(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange(
      async (event, nextSession) => {
        if (!active || event === 'INITIAL_SESSION') return;
        if (event === 'PASSWORD_RECOVERY') {
          setIsRecovery(true);
        } else if (event === 'SIGNED_OUT') {
          setIsRecovery(false);
        }
        setSession(nextSession);
        await loadProfile(nextSession);
        if (active) setLoading(false);
      }
    );

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const refresh = useCallback(() => loadProfile(session), [loadProfile, session]);

  const logout = useCallback(async () => {
    setIsRecovery(false);
    await supabase.auth.signOut();
  }, []);

  const clearRecovery = useCallback(() => setIsRecovery(false), []);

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
