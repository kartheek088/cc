import {createContext,useContext,useEffect,useState} from 'react';import {supabase} from './supabase';
const Ctx=createContext();export const useAuth=()=>useContext(Ctx);
export function AuthProvider({children}){
 const [session,setSession]=useState(null),[profile,setProfile]=useState(null),[profileError,setProfileError]=useState(''),[loading,setLoading]=useState(true);
 const load=async s=>{if(!s){setProfile(null);setProfileError('');return}const {data,error}=await supabase.from('profiles').select('*').eq('id',s.user.id).single();setProfile(data||null);setProfileError(error?error.message:'')};
 useEffect(()=>{let active=true;supabase.auth.getSession().then(async({data})=>{if(!active)return;setSession(data.session);await load(data.session);if(active)setLoading(false)});
  const {data:l}=supabase.auth.onAuthStateChange(async(_e,s)=>{if(!active)return;setSession(s);await load(s);if(active)setLoading(false)});return()=>{active=false;l.subscription.unsubscribe()}},[]);
 return <Ctx.Provider value={{session,profile,profileError,loading,refresh:()=>load(session),logout:()=>supabase.auth.signOut()}}>{children}</Ctx.Provider>}
