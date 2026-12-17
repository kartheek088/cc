import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';

export function Snow() {
  const [on, setOn] = useState(true);
  const flakes = useMemo(
    () =>
      Array.from({ length: 28 }, (_, i) => ({
        l: (i * 37) % 100,
        d: 8 + (i % 9),
        s: 9 + (i % 12),
        o: -(i % 10),
      })),
    []
  );

  return (
    <>
      {on &&
        flakes.map((x, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="flake"
            style={{
              left: `${x.l}%`,
              animationDuration: `${x.d}s`,
              animationDelay: `${x.o}s`,
              fontSize: x.s,
            }}
          >
            ❄
          </span>
        ))}
      <button
        type="button"
        onClick={() => setOn((v) => !v)}
        aria-label={on ? 'Turn snow animation off' : 'Turn snow animation on'}
        className="fixed bottom-3 right-3 z-50 btn2 text-xs bg-navy"
      >
        ❄ {on ? 'Off' : 'On'}
      </button>
    </>
  );
}

export function Guard({ children, admin = false }) {
  const { session, profile, loading, isRecovery } = useAuth();

  if (loading) {
    return (
      <div className="p-10 text-center" role="status" aria-live="polite">
        🎄 Loading…
      </div>
    );
  }

  if (isRecovery) {
    return <Navigate to="/reset-password" replace />;
  }

  if (!session) {
    return <Navigate to="/login" replace />;
  }

  if (admin) {
    if (!profile || profile.role === 'participant' || profile.status !== 'approved') {
      return <Navigate to="/dashboard" replace />;
    }
  }

  return children;
}

export function Err({ e }) {
  if (!e) return null;
  return (
    <p className="text-red text-sm my-2 bg-red/10 border border-red/30 rounded-lg px-3 py-2" role="alert">
      {e}
    </p>
  );
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  withNote = false,
  noteLabel = 'Note (optional)',
  notePlaceholder = 'Add an optional note…',
  busy = false,
  onConfirm,
  onCancel,
}) {
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (ev) => {
      if (ev.key === 'Escape' && !busy) {
        setNote('');
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const handleCancel = () => {
    setNote('');
    onCancel();
  };

  const handleConfirm = () => {
    const current = note;
    setNote('');
    onConfirm(current);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="card max-w-md w-full bg-navy border-gold/40 space-y-4 shadow-2xl">
        <h2 id="confirm-modal-title" className="font-display text-xl text-gold">
          {title}
        </h2>
        {message && <p className="text-sm text-snow/90">{message}</p>}
        {withNote && (
          <label className="block text-sm space-y-1">
            <span>{noteLabel}</span>
            <textarea
              className="inp"
              rows={3}
              maxLength={1000}
              placeholder={notePlaceholder}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="btn2"
            disabled={busy}
            onClick={handleCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={handleConfirm}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export { Link };
