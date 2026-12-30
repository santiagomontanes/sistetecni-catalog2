import {createClient,type SupabaseClient} from '@supabase/supabase-js';
import {type Locator,type Page} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {anonKey,serviceKey,baseUrl,testPassword} from '../../scripts/operational/browser-env.mjs';
export const localAdmin=createClient(baseUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
export async function createOperator(role='admin'){
 const email=`erp-${randomUUID()}@example.test`;
 const created=await localAdmin.auth.admin.createUser({email,password:testPassword,email_confirm:true});
 if(created.error||!created.data.user)throw created.error??new Error('No user');
 const id=created.data.user.id;
 const p=await localAdmin.from('profiles').insert({id,email,is_admin:role==='admin',erp_role:role,active:true,display_name:'Empleado sintético'});if(p.error)throw p.error;
 const client=createClient(baseUrl,anonKey,{auth:{persistSession:false,autoRefreshToken:false}});
 const session=await client.auth.signInWithPassword({email,password:testPassword});if(session.error||!session.data.session)throw session.error??new Error('No session');
 return {id,email,password:testPassword,client,token:session.data.session.access_token};
}
export async function login(page:Page,operator:{email:string;password:string;client?:SupabaseClient;token?:string}){
 await page.goto('/admin/login');
 await page.locator('input[type="email"]').fill(operator.email);await page.locator('input[type="password"]').fill(operator.password);
 await page.getByRole('button',{name:/ingresar|entrar|iniciar sesión/i}).click();
 await page.waitForURL(url=>url.pathname.startsWith('/admin')&&url.pathname!=='/admin/login');
 // Una sola sesión por usuario: el ingreso por pantalla cierra la sesión creada por createOperator; se renueva para las llamadas directas.
 if(operator.client){const again=await operator.client.auth.signInWithPassword({email:operator.email,password:operator.password});if(again.data.session)operator.token=again.data.session.access_token;}
}
export async function rpc(client:SupabaseClient,name:string,args:Record<string,unknown>){const r=await client.rpc(name,args);if(r.error)throw new Error(`${name}: ${r.error.message}`);return r.data;}

// Recepción (2026-12-30): tipo de equipo, estado físico y batería son obligatorios. Llena solo los que sigan vacíos.
export async function completeReception(form:Locator,opts:{deviceType?:'laptop'|'desktop';physical?:string;battery?:'yes'|'no'}={}){
 const type=form.getByLabel('Tipo de equipo',{exact:true});
 if(!(await type.inputValue()))await type.selectOption(opts.deviceType??'laptop');
 const phys=form.locator('select[name="physical"]');
 if(!(await phys.inputValue()))await phys.selectOption(opts.physical??'good');
 const bat=form.getByLabel('¿Llegó con batería?');
 if(await bat.count()&&!(await bat.inputValue()))await bat.selectOption(opts.battery??'no');
}
// Marca y modelo (2026-12-30) son menús: se elige de la lista o «Otra/Otro» y se escribe.
export async function setBrand(form:Locator,name:string){
 const sel=form.locator('select[aria-label="Marca"]');
 if(!(await sel.count())){await form.locator('input[name="brand"]').fill(name);return;}
 const listed=await sel.locator('option').evaluateAll((os,n)=>os.some(o=>(o as HTMLOptionElement).value===n),name);
 if(listed){await sel.selectOption(name);return;}
 await sel.selectOption('__otra__');await form.getByLabel('Marca nueva',{exact:true}).fill(name);
}
export async function setModel(form:Locator,name:string){
 const sel=form.locator('select[aria-label="Modelo"]');
 if(await sel.count()){
  const listed=await sel.locator('option').evaluateAll((os,n)=>os.some(o=>(o as HTMLOptionElement).value===n),name);
  if(listed){await sel.selectOption(name);return;}
  await sel.selectOption('__otra__');await form.getByLabel('Modelo nuevo',{exact:true}).fill(name);return;
 }
 await form.getByLabel('Modelo',{exact:true}).fill(name);
}
// Marca/modelo elegidos, vengan del menú o escritos en «Otra/Otro».
export async function brandValue(form:Locator){const sel=form.locator('select[aria-label="Marca"]');const v=await sel.inputValue();return v==='__otra__'?form.getByLabel('Marca nueva',{exact:true}).inputValue():v;}
export async function modelValue(form:Locator){const sel=form.locator('select[aria-label="Modelo"]');if(await sel.count()){const v=await sel.inputValue();if(v!=='__otra__')return v;return form.getByLabel('Modelo nuevo',{exact:true}).inputValue();}return form.getByLabel('Modelo',{exact:true}).inputValue();}
