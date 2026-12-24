// Deploy as a separate qz-plugin function, never as the website's qz-ledger.
// Public registration and discovery are unauthenticated. OAuth tokens are
// checked in PostgreSQL at both the initial read and the final commit.
import {pluginHandler} from './plugin.mjs';

// Prefer the project secret. The fallback keeps the deployed personal ledger's
// current public MCP origin usable when that optional secret was not set.
const site=Deno.env.get('QZ_PLUGIN_ORIGIN')||'https://finance.capdien.site';
const origin=Deno.env.get('SUPABASE_URL');
const key=JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}').default
  ||Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

Deno.serve(pluginHandler({site,rpc:(operation:string,params:unknown)=>{
  if(!origin||!key||!['qz_plugin_token','qz_plugin_read','qz_plugin_commit'].includes(operation)){
    throw Error('Invalid configuration');
  }
  const headers=new Headers({apikey:key,'Content-Type':'application/json'});
  if(!key.startsWith('sb_secret_'))headers.set('Authorization','Bearer '+key);
  return fetch(origin+'/rest/v1/rpc/'+operation,{
    method:'POST',headers,body:JSON.stringify(params),redirect:'error',signal:AbortSignal.timeout(20000)
  });
}}));
