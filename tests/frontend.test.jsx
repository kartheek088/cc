import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { formatIST, fromISTInputValue, toISTInputValue } from '../src/lib/date';

const mockSignIn = vi.fn();
const mockSignUp = vi.fn();
const mockResetPassword = vi.fn();
const mockUpdateUser = vi.fn();
const mockRpc = vi.fn();
const mockFrom = vi.fn();

let mockAuthState = {
  session: null,
  profile: null,
  profileError: '',
  loading: false,
  isRecovery: false,
  clearRecovery: vi.fn(),
  refresh: vi.fn(),
  logout: vi.fn(),
};

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      signInWithPassword: (...args) => mockSignIn(...args),
      signUp: (...args) => mockSignUp(...args),
      resetPasswordForEmail: (...args) => mockResetPassword(...args),
      updateUser: (...args) => mockUpdateUser(...args),
      getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn().mockResolvedValue({}),
    },
    from: (...args) => mockFrom(...args),
    rpc: (...args) => mockRpc(...args),
  },
  rpc: (...args) => mockRpc(...args),
}));

vi.mock('../src/lib/auth.jsx', () => ({
  useAuth: () => mockAuthState,
  AuthProvider: ({ children }) => children,
}));

import { Guard } from '../src/components/UI.jsx';
import { Login, Register, ResetPassword } from '../src/pages/Auth.jsx';
import Dashboard from '../src/pages/Dashboard.jsx';
import Admin from '../src/admin/Admin.jsx';

describe('IST Date Helpers', () => {
  it('converts UTC ISO to IST datetime-local and back accurately', () => {
    const utcIso = '2026-12-25T18:00:00.000Z'; // 23:30 IST
    const inputVal = toISTInputValue(utcIso);
    expect(inputVal).toBe('2026-12-25T23:30');
    expect(fromISTInputValue(inputVal)).toBe(utcIso);
    expect(formatIST(utcIso)).toContain('IST');
  });
});

describe('Route Guards & RBAC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redirects unauthenticated users to /login', () => {
    mockAuthState = { ...mockAuthState, session: null, profile: null, loading: false, isRecovery: false };
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/login" element={<div>Login Page</div>} />
          <Route path="/dashboard" element={<Guard><div>Secret Dashboard</div></Guard>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Login Page')).toBeInTheDocument();
  });

  it('redirects participants away from /admin to /dashboard', () => {
    mockAuthState = {
      ...mockAuthState,
      session: { user: { id: 'u1' } },
      profile: { id: 'u1', role: 'participant', status: 'approved' },
      loading: false,
      isRecovery: false,
    };
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route path="/dashboard" element={<div>Participant Dashboard</div>} />
          <Route path="/admin" element={<Guard admin><div>Admin Panel</div></Guard>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Participant Dashboard')).toBeInTheDocument();
  });

  it('redirects recovery sessions to /reset-password', () => {
    mockAuthState = {
      ...mockAuthState,
      session: { user: { id: 'u1' } },
      profile: { id: 'u1', role: 'participant', status: 'approved' },
      loading: false,
      isRecovery: true,
    };
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/reset-password" element={<div>Reset Password Page</div>} />
          <Route path="/dashboard" element={<Guard><div>Dashboard</div></Guard>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Reset Password Page')).toBeInTheDocument();
  });
});

describe('Authentication & Password Recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState = {
      session: null,
      profile: null,
      profileError: '',
      loading: false,
      isRecovery: false,
      clearRecovery: vi.fn(),
      refresh: vi.fn(),
      logout: vi.fn(),
    };
  });

  it('validates registration fields and never sends role or status in metadata', async () => {
    mockSignUp.mockResolvedValue({ error: null });
    render(
      <MemoryRouter>
        <Register />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByPlaceholderText('Full Name'), { target: { value: 'Alice Doe' } });
    fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'alice@college.edu' } });
    fireEvent.change(screen.getByPlaceholderText('Mobile Number'), { target: { value: '+91 9876543210' } });
    fireEvent.change(screen.getByPlaceholderText('Institution / College / Club'), { target: { value: 'Rotaract Club' } });
    fireEvent.change(screen.getByPlaceholderText('Department'), { target: { value: 'CSE' } });
    fireEvent.change(screen.getByPlaceholderText('Year of Study'), { target: { value: '3' } });
    fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'StrongPass123' } });
    fireEvent.change(screen.getByPlaceholderText('Confirm Password'), { target: { value: 'StrongPass123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    await waitFor(() => expect(mockSignUp).toHaveBeenCalledTimes(1));
    const callArg = mockSignUp.mock.calls[0][0];
    expect(callArg.options.data.role).toBeUndefined();
    expect(callArg.options.data.status).toBeUndefined();
    expect(screen.getByText(/Check your email to verify/i)).toBeInTheDocument();
  });

  it('updates password during recovery session', async () => {
    mockUpdateUser.mockResolvedValue({ error: null });
    mockAuthState.session = { user: { id: 'u1' } };
    mockAuthState.isRecovery = true;

    render(
      <MemoryRouter>
        <ResetPassword />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByPlaceholderText('Minimum 8 characters'), { target: { value: 'NewStrongPass1' } });
    fireEvent.change(screen.getByPlaceholderText('Re-enter password'), { target: { value: 'NewStrongPass1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update Password' }));

    await waitFor(() => expect(mockUpdateUser).toHaveBeenCalledWith({ password: 'NewStrongPass1' }));
    expect(screen.getByText(/updated successfully/i)).toBeInTheDocument();
  });

  it('applies cooldown on forgot password requests', async () => {
    mockResetPassword.mockResolvedValue({ error: null });
    render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'user@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));

    await waitFor(() => expect(mockResetPassword).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /Wait \d+s/ })).toBeDisabled();
  });
});

describe('Participant Status Restrictions & Admin Modal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }),
    });
  });

  it('hides restricted navigation for suspended participants', async () => {
    mockAuthState = {
      ...mockAuthState,
      session: { user: { id: 'u2' } },
      profile: { id: 'u2', pid: 'CC-123456', full_name: 'Suspended User', role: 'participant', status: 'suspended' },
      loading: false,
      isRecovery: false,
    };

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/dashboard/*" element={<Dashboard />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Account Status: suspended/i)).toBeInTheDocument();
    expect(screen.queryByText('My Secret Buddy')).not.toBeInTheDocument();
    expect(screen.queryByText('Send a Dare')).not.toBeInTheDocument();
    expect(screen.queryByText('Final Reveal')).not.toBeInTheDocument();
  });

  it('renders accessible modal instead of window.confirm for assignment generation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    mockAuthState = {
      ...mockAuthState,
      session: { user: { id: 'a1' } },
      profile: { id: 'a1', pid: 'CC-ADMIN1', full_name: 'Admin User', role: 'super_admin', status: 'approved' },
      loading: false,
      isRecovery: false,
    };
    mockRpc.mockResolvedValue(10);

    render(
      <MemoryRouter initialEntries={['/admin/assign']}>
        <Routes>
          <Route path="/admin/*" element={<Admin />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Generate Assignments' }));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('generate_assignments'));
  });
});
