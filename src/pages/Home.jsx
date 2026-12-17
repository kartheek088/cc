import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { formatIST } from '../lib/date';
import { Err } from '../components/UI.jsx';

const FAQ = [
  ['How do I join?', 'Register, verify your email and wait for approval from the event organisers.'],
  ['Who is my Secret Buddy?', 'Revealed on your dashboard once assignments are generated.'],
  ['Can I send many dares?', 'Yes, within limits set by the organisers. All dares are moderated before delivery.'],
];

const DEFAULT_DATE = '2026-12-25T18:00:00Z';

export default function Home() {
  const [settings, setSettings] = useState(null);
  const [announcements, setAnnouncements] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;

    Promise.all([
      supabase.from('settings').select('event_title,event_date').single(),
      supabase
        .from('announcements')
        .select('id,title,body,created_at')
        .order('created_at', { ascending: false })
        .limit(5),
    ]).then(([settingsRes, annRes]) => {
      if (!active) return;
      if (settingsRes.data) setSettings(settingsRes.data);
      if (annRes.data) setAnnouncements(annRes.data);
      if (settingsRes.error && annRes.error) {
        setLoadError('Unable to load live event details right now.');
      }
    });

    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const target = Date.parse(settings?.event_date) || Date.parse(DEFAULT_DATE);
  const diff = Math.max(0, target - now);
  const units = [
    ['Days', 86400000, 1e9],
    ['Hrs', 3600000, 24],
    ['Min', 60000, 60],
    ['Sec', 1000, 60],
  ];

  return (
    <main className="max-w-4xl mx-auto px-4 py-12 text-center">
      <div className="text-6xl" aria-hidden="true">🎄</div>
      <h1 className="font-display text-5xl md:text-7xl text-gold mt-2">
        {settings?.event_title || 'CRIESMA CRISTAL'}
      </h1>
      <p className="mt-2 text-lg">Beyond Club Boundaries. Beyond Expectations.</p>
      {settings?.event_date && (
        <p className="mt-1 text-xs opacity-75">Event Date: {formatIST(settings.event_date)}</p>
      )}

      <Err e={loadError} />

      {diff === 0 ? (
        <p className="text-2xl text-gold font-bold my-8">🎉 The Event is Live!</p>
      ) : (
        <div className="flex justify-center gap-3 my-8" aria-label="Event countdown">
          {units.map(([label, divisor, mod], idx) => {
            const val = Math.floor(diff / divisor) % mod;
            return (
              <div key={label} className="card w-20">
                <div className="text-3xl text-gold">
                  {idx ? String(val).padStart(2, '0') : val}
                </div>
                <div className="text-xs">{label}</div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap justify-center gap-3">
        <Link to="/register" className="btn">
          Register Now
        </Link>
        <Link to="/login" className="btn2">
          Participant Login
        </Link>
      </div>

      <section className="grid md:grid-cols-3 gap-4 my-12 text-left">
        {[
          ['🎁 Secret Buddy', 'Get a mystery recipient and gift wishlist.'],
          ['🎯 Dares', 'Send moderated, friendly dares to your buddy.'],
          ['🎅 Final Reveal', 'Discover who your Secret Santa was.'],
        ].map(([title, desc]) => (
          <div key={title} className="card">
            <h2 className="text-gold font-bold">{title}</h2>
            <p className="text-sm mt-1">{desc}</p>
          </div>
        ))}
      </section>

      {announcements.length > 0 && (
        <section className="card text-left mb-8">
          <h2 className="text-gold font-bold mb-2">📣 Announcements</h2>
          {announcements.map((a) => (
            <p key={a.id} className="text-sm mb-1">
              <b>{a.title}</b> — {a.body}
            </p>
          ))}
        </section>
      )}

      <section className="text-left space-y-2">
        <h2 className="text-gold font-bold">FAQ</h2>
        {FAQ.map(([q, a]) => (
          <details key={q} className="card">
            <summary className="cursor-pointer font-medium">{q}</summary>
            <p className="text-sm mt-2">{a}</p>
          </details>
        ))}
      </section>

      <footer className="mt-12 text-sm opacity-70">
        Contact organisers via your institution club · © Criesma Cristal
      </footer>
    </main>
  );
}
