import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

let authChangeCallback = null;
const mockGetSession = vi.fn();
const mockFrom = vi.fn();

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: () => mockGetSession(),
      onAuthStateChange: (cb) => {
        authChangeCallback = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
      signOut: vi.fn().mockResolvedValue({}),
    },
    from: (...args) => mockFrom(...args),
  },
}));

import { AuthProvider, useAuth } from '../src/lib/auth.jsx';

function Probe() {
  const { loading, profile, session, isRecovery } = useAuth();
  if (loading) return <div>loading</div>;
  return (
    <div>
      <span data-testid="uid">{session?.user?.id || 'none'}</span>
      <span data-testid="name">{profile?.full_name || 'none'}</span>
      <span data-testid="rec">{String(isRecovery)}</span>
    </div>
  );
}

describe('AuthProvider listener & stale profile race protection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authChangeCallback = null;
  });

  it('ignores stale profile response when session changes rapidly and keeps onAuthStateChange synchronous', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });

    let resolveUser1;
    let resolveUser2;
    mockFrom.mockImplementation(() => ({
      select: () => ({
        eq: (_col, uid) => ({
          single: () =>
            new Promise((resolve) => {
              if (uid === 'u1') resolveUser1 = resolve;
              else resolveUser2 = resolve;
            }),
        }),
      }),
    }));

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByTestId('uid')).toHaveTextContent('none'));

    // Emit SIGNED_IN for u1 and let its profile request start in-flight
    await act(async () => {
      const ret1 = authChangeCallback('SIGNED_IN', { user: { id: 'u1' } });
      expect(ret1).toBeUndefined(); // strictly synchronous callback
      await Promise.resolve();
    });
    await waitFor(() => expect(typeof resolveUser1).toBe('function'));

    // Immediately switch to u2 before u1 resolves
    await act(async () => {
      const ret2 = authChangeCallback('SIGNED_IN', { user: { id: 'u2' } });
      expect(ret2).toBeUndefined();
      await Promise.resolve();
    });
    await waitFor(() => expect(typeof resolveUser2).toBe('function'));

    // Resolve u2 first, then stale u1 later
    await act(async () => {
      resolveUser2({ data: { id: 'u2', full_name: 'User Two', role: 'participant', status: 'approved' }, error: null });
    });
    await act(async () => {
      resolveUser1({ data: { id: 'u1', full_name: 'Stale User One', role: 'participant', status: 'approved' }, error: null });
    });

    await waitFor(() => expect(screen.getByTestId('uid')).toHaveTextContent('u2'));
    expect(screen.getByTestId('name')).toHaveTextContent('User Two');
  });

  it('marks recovery state synchronously on PASSWORD_RECOVERY', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { id: 'u1', full_name: 'Alice', role: 'participant', status: 'approved' }, error: null }),
        }),
      }),
    });

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByTestId('uid')).toHaveTextContent('none'));

    act(() => {
      authChangeCallback('PASSWORD_RECOVERY', { user: { id: 'u1' } });
    });

    await waitFor(() => expect(screen.getByTestId('rec')).toHaveTextContent('true'));
  });
});
