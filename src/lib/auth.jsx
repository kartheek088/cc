import {createContext,useContext,useEffect,useState} from 'react';import {supabase} from './supabase';
const Ctx=createContext();export const useAuth=()=>useContext(Ctx);
export function AuthProvider({children}){
 const [session,setSession]=useState(null),[profile,setProfile]=useState(null),[loading,setLoading]=useState(true);
 const load=async s=>{if(!s){setProfile(null);return}const {data}=await supabase.from('profiles').select('*').eq('id',s.user.id).single();setProfile(data)};
 useEffect(()=>{supabase.auth.getSession().then(async({data})=>{setSession(data.session);await load(data.session);setLoading(false)});
  const {data:l}=supabase.auth.onAuthStateChange((_e,s)=>{setSession(s);load(s)});return()=>l.subscription.unsubscribe()},[]);
 return <Ctx.Provider value={{session,profile,loading,refresh:()=>load(session),logout:()=>supabase.auth.signOut()}}>{children}</Ctx.Provider>}
