import {useEffect,useState} from 'react';import {Link} from 'react-router-dom';import {supabase} from '../lib/supabase';
const faq=[['How do I join?','Register, verify your email and wait for approval.'],['Who is my Secret Buddy?','Revealed on your dashboard once assignments are generated.'],['Can I send many dares?','Yes, within limits set by the organisers. All dares are moderated.']];
const DEFAULT_DATE='2026-12-25T18:00:00Z';
export default function Home(){
 const [s,setS]=useState(null),[ann,setAnn]=useState([]),[t,setT]=useState(Date.now());
 useEffect(()=>{supabase.from('settings').select('*').single().then(r=>{if(r.data)setS(r.data)});supabase.from('announcements').select('*').order('created_at',{ascending:false}).limit(5).then(r=>setAnn(r.data||[]));const i=setInterval(()=>setT(Date.now()),1000);return()=>clearInterval(i)},[]);
 const target=Date.parse(s?.event_date)||Date.parse(DEFAULT_DATE),d=Math.max(0,target-t),u=[['Days',86400000],['Hrs',3600000],['Min',60000],['Sec',1000]];
 return <main className="max-w-4xl mx-auto px-4 py-12 text-center">
  <div className="text-6xl">🎄</div><h1 className="font-display text-5xl md:text-7xl text-gold mt-2">{s?.event_title||'CRIESMA CRISTAL'}</h1>
  <p className="mt-2 text-lg">Beyond Club Boundaries. Beyond Expectations.</p>
  {d===0?<p className="text-2xl text-gold font-bold my-8">🎉 The Event is Live!</p>:
  <div className="flex justify-center gap-3 my-8">{u.map(([n,m],i)=>{const val=Math.floor(d/m)%(i?[0,24,60,60][i]:1e9);return <div key={n} className="card w-20"><div className="text-3xl text-gold">{i?String(val).padStart(2,'0'):val}</div><div className="text-xs">{n}</div></div>})}</div>}
  <div className="flex flex-wrap justify-center gap-3"><Link to="/register" className="btn">Register Now</Link><Link to="/login" className="btn2">Participant Login</Link></div>
  <section className="grid md:grid-cols-3 gap-4 my-12 text-left">{[['🎁 Secret Buddy','Get a mystery recipient and gift wishlist.'],['🎯 Dares','Send moderated, friendly dares to your buddy.'],['🎅 Final Reveal','Discover who your Secret Santa was.']].map(([a,b])=><div key={a} className="card"><h3 className="text-gold font-bold">{a}</h3><p className="text-sm mt-1">{b}</p></div>)}</section>
  {ann.length>0&&<section className="card text-left mb-8"><h2 className="text-gold font-bold mb-2">📣 Announcements</h2>{ann.map(a=><p key={a.id} className="text-sm mb-1"><b>{a.title}</b> — {a.body}</p>)}</section>}
  <section className="text-left space-y-2"><h2 className="text-gold font-bold">FAQ</h2>{faq.map(([q,a])=><details key={q} className="card"><summary className="cursor-pointer">{q}</summary><p className="text-sm mt-2">{a}</p></details>)}</section>
  <footer className="mt-12 text-sm opacity-70">Contact organisers via your institution club · © Criesma Cristal</footer></main>}
