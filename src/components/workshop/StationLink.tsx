"use client";
import {useCallback,useEffect,useRef,useState,type MutableRefObject} from "react";
import {callAdminAction} from "@/lib/callAdminAction";
import {stationAction} from "@/app/admin/estacion/actions";
type Link={id:string;token:string};
// El vínculo vive en esta pestaña (sessionStorage): sobrevive a recargarla, no a abrir otra pestaña ni a cerrar sesión.
// El servidor además exige la misma sesión autenticada y el mismo usuario, así que copiar el token a otro navegador no sirve.
const STORE="sistetecni.estacion.vinculo";
function saved():Link|null{try{const raw=window.sessionStorage.getItem(STORE);const v=raw?JSON.parse(raw) as Link:null;return v&&typeof v.id==="string"&&typeof v.token==="string"?v:null;}catch{return null;}}
function persist(v:Link|null){try{if(v)window.sessionStorage.setItem(STORE,JSON.stringify(v));else window.sessionStorage.removeItem(STORE);}catch{/* sin almacenamiento: el vínculo dura lo que la página */}}

export default function StationLink({unitId,onSelect,onRefresh,onScan,sender,onStation}:{unitId:string|null;onSelect:(id:string)=>void;onRefresh:()=>void;onScan?:(value:string)=>void;sender?:MutableRefObject<((value:string)=>void)|null>;onStation?:(name:string|null)=>void}){
 const [link,setLinkState]=useState<Link|null>(null),[station,setStation]=useState("Estación"),[code,setCode]=useState(""),[pairCode,setPairCode]=useState(""),[status,setStatus]=useState("Sin vincular"),[busy,setBusy]=useState(false),[role,setRole]=useState<string|null>(null);
 const current=useRef(unitId),select=useRef(onSelect),refresh=useRef(onRefresh),last=useRef<string|null>(null),seen=useRef<number|null>(null),roleRef=useRef<string|null>(null),scanCb=useRef(onScan),stationCb=useRef(onStation);
 stationCb.current=onStation;
 scanCb.current=onScan;current.current=unitId;select.current=onSelect;refresh.current=onRefresh;
 const setLink=useCallback((v:Link|null)=>{setLinkState(v);persist(v);},[]);
 useEffect(()=>{const v=saved();if(v){setLinkState(v);setStatus("Reconectando…");}},[]);
 // Desvinculado del otro lado, vencido o sesión distinta: se limpia en vez de quedar mostrando un error.
 const lost=useCallback((message:string)=>{stationCb.current?.(null);setLink(null);setPairCode("");setRole(null);roleRef.current=null;seen.current=null;setStatus(message);},[setLink]);
 async function action(input:unknown){setBusy(true);try{const r=await callAdminAction(stationAction,{input});if(!r.ok){setStatus(r.error);return false;}if(r.data.token){setLink({id:r.data.id,token:r.data.token});setPairCode(r.data.code??"");last.current=null;seen.current=null;}setStatus("Conectado · guardado");return true;}catch{setStatus("Error de conexión. Reintenta.");return false;}finally{setBusy(false);}}
 useEffect(()=>{if(!link)return;let stopped=false;let timer:ReturnType<typeof setTimeout>;let failures=0;
  const poll=async()=>{try{
   // Si la respuesta no llega (p. ej. la página navegó mientras la consulta estaba en curso), a los 15 s se reintenta: el vínculo nunca deja de escuchar.
   const r=await Promise.race([callAdminAction(stationAction,{input:{action:"read",...link}}),new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error("station_poll_timeout")),15000))]);if(stopped)return;
   if(!r.ok){if(r.code==="link_invalid_or_expired"){lost("Vínculo terminado (revocado, vencido o de otra sesión). Vincula de nuevo si lo necesitas.");return;}setStatus(r.error);return;}
   failures=0;stationCb.current?.(r.data.station??null);setStatus(r.data.paired?"Conectado · sincronizado":"Esperando celular · código válido 5 minutos");
   roleRef.current=r.data.role??null;setRole(r.data.role??null);
   const seq=r.data.scanSeq??0;
   // Al conectar o reconectar no se repiten lecturas viejas; después se procesan TODAS las nuevas, en orden.
   if(seen.current===null)seen.current=seq;
   else if(seq>seen.current){const from=seen.current;seen.current=seq;if(r.data.role==="desktop")for(const s of (r.data.scans??[]).filter(s=>s.seq>from).sort((a,b)=>a.seq-b.seq))scanCb.current?.(s.value);}
   const stamp=`${r.data.unitId}:${r.data.unitVersion}`;
   // Al (re)conectar, si esta pestaña ya tiene una ficha abierta, manda ella: no se salta a la última ficha del vínculo
   // (el efecto «select» la envía al otro dispositivo). Después se siguen solo los cambios nuevos del otro dispositivo.
   if(last.current===null&&current.current&&r.data.unitId!==current.current){last.current=stamp;}
   else if(r.data.unitId&&last.current!==stamp){if(current.current!==r.data.unitId)select.current(r.data.unitId);else if(last.current!==null)refresh.current();last.current=stamp;}
  }catch{failures++;if(!stopped)setStatus("Sin conexión · reintentando y recuperando el estado del servidor…");}finally{if(!stopped)timer=setTimeout(poll,failures?Math.min(10000,2000*failures):2000);}};
  void poll();return()=>{stopped=true;clearTimeout(timer);};
 },[link,lost]);
 useEffect(()=>{if(!sender)return;
  // Cada lectura lleva un identificador: si la red falla y se reintenta, el computador la recibe una sola vez.
  const send=async(value:string,scanId:string,attempt=0):Promise<void>=>{try{const r=await callAdminAction(stationAction,{input:{action:"scan",...link,value,scanId}});if(!r.ok){if(r.code==="link_invalid_or_expired")lost("Vínculo terminado. Vincula de nuevo para enviar lecturas.");else setStatus(r.error);return;}if(r.data.scanSeq!==undefined)seen.current=Math.max(seen.current??0,r.data.scanSeq);setStatus(`Enviado al computador: ${value}`);}catch{if(attempt<3){setTimeout(()=>void send(value,scanId,attempt+1),1000*(attempt+1));}else setStatus("No se envió la lectura al computador. Escanéala de nuevo.");}};
  sender.current=link?(value:string)=>{if(roleRef.current!=="mobile")return;void send(value,crypto.randomUUID());}:null;
  return()=>{sender.current=null;};},[link,sender,lost]);
 useEffect(()=>{if(!link||!unitId)return;let live=true;void callAdminAction(stationAction,{input:{action:"select",...link,unitId}}).then(r=>{if(live&&!r.ok)setStatus(r.error);}).catch(()=>{if(live)setStatus("No se sincronizó la selección. Reintenta abriendo la ficha.");});return()=>{live=false;};},[link,unitId]);
 return <details className="rounded-xl border border-border p-3" open={!!link&&role==="mobile"}><summary className="cursor-pointer font-medium">Celular y estación · {role==="mobile"?"este es el celular":role==="desktop"?"este es el computador":""} {status}</summary><p className="my-2 text-sm text-muted">Inicia sesión con tu cuenta en ambos dispositivos (la misma cuenta). 1) En el computador pulsa «Generar código». 2) En el celular escribe ese código. El vínculo dura 8 horas, sobrevive a recargar la pestaña y solo une tus propios dispositivos.</p>
 {!link?<div className="flex flex-wrap gap-2"><input aria-label="Nombre de estación" value={station} onChange={e=>setStation(e.target.value)} className="rounded border p-2"/><button disabled={busy} onClick={()=>void action({action:"create",station})} className="rounded bg-primary p-2 text-white">Generar código en computador</button><input aria-label="Código temporal" inputMode="numeric" autoComplete="one-time-code" maxLength={16} value={code} onChange={e=>setCode(e.target.value.trim())} placeholder="Código de 5 dígitos" className="rounded border p-2"/><button disabled={busy} onClick={()=>void action({action:"join",code})} className="rounded border p-2">Vincular este celular</button></div>:<div className="flex flex-wrap items-center gap-3">{pairCode&&role!=="mobile"&&<strong className="select-all font-mono text-2xl tracking-[0.3em]">{pairCode}</strong>}<button disabled={busy} className="rounded border p-2" onClick={async()=>{if(await action({action:"revoke",...link}))lost("Vínculo revocado");}}>Revocar vínculo</button></div>}
 <p role="status" className="mt-2 text-xs">{status}</p></details>;
}
