import {handler} from './workspace.mjs';

// Keep privileged operations on a fixed allowlist, with identity from the JWT read.
const env=(name:string)=>Deno.env.get(name);
const getKey=(json:string,legacy:string)=>JSON.parse(env(json)||'{}').default||env(legacy);
const origin=env('SUPABASE_URL');
const publicKey=getKey('SUPABASE_PUBLISHABLE_KEYS','SUPABASE_ANON_KEY');
const privateKey=getKey('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY');
Deno.serve(handler((operation:string,params:unknown,userAuth?:string)=>{
  const write=operation==='qz_workspace_commit'||operation==='qz_book_access';
  if((!write&&operation!=='qz_workspace_read')||write===!!userAuth)throw Error('Unexpected operation');
  const apikey=write?privateKey:publicKey;
  if(!apikey||!origin)throw Error('Missing server configuration');
  const headers=new Headers({'Content-Type':'application/json',apikey});
  if(userAuth)headers.set('Authorization',userAuth);
  else if(!apikey.startsWith('sb_secret_'))headers.set('Authorization','Bearer '+apikey);
  return fetch(origin+'/rest/v1/rpc/'+operation,{
    method:'POST',headers,body:JSON.stringify(params),redirect:'error',signal:AbortSignal.timeout(15000)
  });
}));
