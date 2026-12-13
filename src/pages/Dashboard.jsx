import {useEffect,useState,useCallback} from 'react';import {NavLink,Routes,Route,Link} from 'react-router-dom';
import {supabase,rpc} from '../lib/supabase';import {useAuth} from '../lib/auth.jsx';import {Err} from '../components/UI.jsx';
const useLoad=(fn,deps=[])=>{const [d,setD]=useState(null),[e,setE]=useState('');const r=useCallback(()=>fn().then(setD).catch(x=>setE(x.message)),deps);useEffect(()=>{r()},[r]);return [d,e,r]};
function Overview(){const {profile}=useAuth();const [n,ne,r]=useLoad(async()=>{const {data,error}=await supabase.from('notifications').select('*').eq('user_id',profile.id).order('created_at',{ascending:false}).limit(20);if(error)throw error;return data},[profile.id]);
 const [rd]=useLoad(()=>rpc('my_received_dares'));const [er,setEr]=useState('');
 return <div className="space-y-4"><h1 className="font-display text-3xl text-gold">Welcome, {profile.full_name} 🎅</h1>
 <div className="grid grid-cols-3 gap-3 text-center">{[['Status',profile.status],['ID',profile.pid],['Dares received',rd?.length??'…']].map(([a,b])=><div key={a} className="card"><div className="text-xs">{a}</div><div className="text-gold font-bold">{b}</div></div>)}</div>
 {profile.status!=='approved'&&<p className="card">Your registration is awaiting approval.</p>}
 <div className="card"><div className="flex justify-between"><h2 className="font-bold text-gold">Notifications</h2><button className="text-sm" onClick={async()=>{setEr('');const {error}=await supabase.from('notifications').update({read:true}).eq('user_id',profile.id);if(error)setEr(error.message);else r()}}>Mark all read</button></div><Err e={ne||er}/>
 {n?.length?n.map(x=><p key={x.id} className={'text-sm py-1 '+(x.read?'opacity-50':'')}>🔔 {x.body}</p>):<p className="text-sm">Nothing yet.</p>}</div></div>}
function Buddy(){const [b,e]=useLoad(()=>rpc('my_buddy'));const [show,setShow]=useState(false);const x=b?.[0];
 return <div className="card text-center"><h1 className="font-display text-3xl text-gold mb-4">My Secret Buddy</h1><Err e={e}/>
 {b&&!x&&<p>Assignments haven't been generated yet.</p>}
 {x&&(!show?<button className="btn text-xl" onClick={()=>setShow(true)}>🎁 REVEAL YOUR SECRET BUDDY</button>:
 <div className="text-left space-y-1"><p className="text-2xl text-gold">{x.full_name}</p><p>🏫 {x.institution}</p>{Object.entries(x.wishlist||{}).map(([k,v])=>v&&<p key={k}><b className="capitalize">{k}:</b> {v}</p>)}</div>)}</div>}
const cats=['Funny','Creative','Social','Talent','Mystery','Christmas','Photography','Friendship','General'];
function SendDare(){const [f,setF]=useState({title:'',desc:'',cat:'General',diff:'Easy'}),[m,setM]=useState(''),[e,setE]=useState('');
 const [mine,me,r]=useLoad(async()=>{const {data,error}=await supabase.from('dares').select('id,title,status,created_at,deadline').order('created_at',{ascending:false});if(error)throw error;return data});
 const go=async ev=>{ev.preventDefault();setE('');setM('');try{await rpc('send_dare',{p_title:f.title,p_desc:f.desc,p_cat:f.cat,p_diff:f.diff});setM('Dare sent for admin approval!');setF({...f,title:'',desc:''});r()}catch(x){setE(x.message)}};
 return <div className="space-y-4"><form onSubmit={go} className="card space-y-3"><h1 className="font-display text-3xl text-gold">Send a Dare</h1>
 <input className="inp" placeholder="Title" required value={f.title} onChange={x=>setF({...f,title:x.target.value})}/>
 <textarea className="inp" rows={4} placeholder="Describe the dare (be kind & safe!)" required value={f.desc} onChange={x=>setF({...f,desc:x.target.value})}/>
 <div className="flex gap-2"><select className="inp" value={f.cat} onChange={x=>setF({...f,cat:x.target.value})}>{cats.map(c=><option key={c}>{c}</option>)}</select><select className="inp" value={f.diff} onChange={x=>setF({...f,diff:x.target.value})}>{['Easy','Medium','Hard'].map(c=><option key={c}>{c}</option>)}</select></div>
 <Err e={e||me}/>{m&&<p className="text-gold">{m}</p>}<button className="btn">Submit Dare</button></form>
 <div className="card"><h2 className="text-gold font-bold mb-2">My submitted dares</h2>{mine?.map(d=><div key={d.id} className="flex justify-between text-sm py-1 border-b border-white/10"><span>{d.title} <i className="opacity-60">· {d.status}</i></span>{d.status==='pending_approval'&&<button className="text-red" onClick={async()=>{try{await rpc('withdraw_dare',{p_id:d.id});r()}catch(x){setE(x.message)}}}>Withdraw</button>}</div>)}</div></div>}
const tabs={New:['delivered'],Accepted:['accepted','changes_requested'],Submitted:['submitted'],Completed:['completed'],Declined:['declined'],Expired:['expired']};
function Received(){const [d,e,r]=useLoad(()=>rpc('my_received_dares'));const [t,setT]=useState('New'),[txt,setTxt]=useState({}),[er,setEr]=useState('');
 const act=async(id,a)=>{setEr('');try{await rpc('respond_dare',{p_id:id,p_action:a,p_text:txt[id]||''});r()}catch(x){setEr(x.message)}};
 return <div className="space-y-3"><h1 className="font-display text-3xl text-gold">Received Dares</h1><Err e={e||er}/>
 <div className="flex gap-2 flex-wrap">{Object.keys(tabs).map(k=><button key={k} onClick={()=>setT(k)} className={t===k?'btn':'btn2'}>{k}</button>)}</div>
 {d?.filter(x=>tabs[t].includes(x.status)).map(x=><div key={x.id} className="card space-y-2"><h3 className="font-bold text-gold">{x.title} <span className="text-xs">({x.category}·{x.difficulty})</span></h3><p>{x.description}</p>{x.deadline&&<p className="text-xs">Due {new Date(x.deadline).toLocaleString()}</p>}
 {['delivered','accepted','changes_requested'].includes(x.status)&&<textarea className="inp" placeholder={x.status==='delivered'?'Decline reason (optional)':'Describe how you completed it (proof)'} value={txt[x.id]||''} onChange={v=>setTxt({...txt,[x.id]:v.target.value})}/>}
 <div className="flex gap-2">{x.status==='delivered'&&<><button className="btn" onClick={()=>act(x.id,'accept')}>Accept</button><button className="btn2" onClick={()=>act(x.id,'decline')}>Decline</button></>}
 {['accepted','changes_requested'].includes(x.status)&&<button className="btn" onClick={()=>act(x.id,'submit')}>Submit proof</button>}</div></div>)}</div>}
function Wishlist(){const {profile,refresh}=useAuth();const [w,setW]=useState(profile.wishlist||{}),[m,setM]=useState('');
 useEffect(()=>{setW(profile.wishlist||{})},[profile.wishlist]);
 const F=['favourite colours','hobbies','favourite snacks','gift categories','likes','dislikes','budget'];
 return <div className="card space-y-3"><h1 className="font-display text-3xl text-gold">Gift Wishlist</h1>{F.map(k=><input key={k} className="inp" placeholder={k} value={w[k]||''} onChange={x=>setW({...w,[k]:x.target.value})}/>)}
 <button className="btn" onClick={async()=>{const {error}=await supabase.from('profiles').update({wishlist:w}).eq('id',profile.id);setM(error?error.message:'Saved ✔');if(!error)refresh()}}>Save</button><p>{m}</p></div>}
function Reveal(){const [r,e]=useLoad(()=>rpc('my_giver'));return <div className="card text-center"><h1 className="font-display text-3xl text-gold">Final Reveal 🎅</h1>{e?<p>🔒 {e}</p>:<p className="text-xl mt-3">Your Secret Santa was <b className="text-gold">{r??'…'}</b></p>}</div>}
const nav=[['','My Dashboard'],['buddy','My Secret Buddy'],['send','Send a Dare'],['received','Received Dares'],['wishlist','Gift Wishlist'],['reveal','Final Reveal']];
export default function Dashboard(){
 const {profile,logout,loading,profileError}=useAuth();

 if(loading) return <div className="p-6">Loading dashboard...</div>;

 if(!profile) return (
   <div className="p-6 text-center">
     <h2>Unable to load your profile</h2>
     <p>{profileError || 'Profile not found. Please try again.'}</p>
     <button className="btn" onClick={logout}>Logout</button>
   </div>
 );
 return <div className="md:flex min-h-screen"><aside className="md:w-56 p-3 md:border-r border-white/10 flex md:block gap-2 overflow-x-auto md:space-y-1">
 {nav.map(([p,l])=><NavLink key={p} end={!p} to={'/dashboard/'+p} className={({isActive})=>'block whitespace-nowrap rounded-lg px-3 py-2 '+(isActive?'bg-red':'hover:bg-white/10')}>{l}</NavLink>)}
 {profile.role!=='participant'&&profile.status==='approved'&&<Link to="/admin" className="block px-3 py-2 text-gold">Admin Panel</Link>}<button className="px-3 py-2" onClick={logout}>Logout</button></aside>
 <main className="flex-1 p-4 max-w-3xl"><Routes><Route index element={<Overview/>}/><Route path="buddy" element={<Buddy/>}/><Route path="send" element={<SendDare/>}/><Route path="received" element={<Received/>}/><Route path="wishlist" element={<Wishlist/>}/><Route path="reveal" element={<Reveal/>}/></Routes></main></div>}
