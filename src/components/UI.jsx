import {useMemo,useState} from 'react';import {Link,Navigate} from 'react-router-dom';import {useAuth} from '../lib/auth.jsx';
export function Snow(){const [on,setOn]=useState(true);
 const f=useMemo(()=>Array.from({length:30},(_,i)=>({l:Math.random()*100,d:8+Math.random()*10,s:8+Math.random()*14,o:Math.random()*-10})),[]);
 return <>{on&&f.map((x,i)=><span key={i} className="flake" style={{left:x.l+'%',animationDuration:x.d+'s',animationDelay:x.o+'s',fontSize:x.s}}>❄</span>)}
 <button onClick={()=>setOn(!on)} className="fixed bottom-3 right-3 z-50 btn2 text-xs bg-navy">❄ {on?'Off':'On'}</button></>}
export const Guard=({children,admin})=>{const {session,profile,loading}=useAuth();
 if(loading)return <p className="p-10 text-center">🎄 Loading…</p>;if(!session)return <Navigate to="/login"/>;
 if(admin&&(!profile||profile.role==='participant'||profile.status!=='approved'))return <Navigate to="/dashboard"/>;return children};
export const Err=({e})=>e?<p className="text-red text-sm my-2">{e}</p>:null;
export {Link};
