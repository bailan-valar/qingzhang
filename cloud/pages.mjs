// Run node build.mjs, then node pages.mjs. Upload only .wrangler/pages-release/.
import {copyFile,lstat,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('.',import.meta.url));
// Keep the local Pages build reproducible without putting public identifiers
// into source. An explicit shell/CI environment still takes precedence.
try{
  const lines=(await readFile(join(root,'.env.pages'),'utf8')).split(/\r?\n/);
  for(const line of lines){
    const match=/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if(!match||process.env[match[1]]!==undefined)continue;
    const value=match[2].replace(/^(['"])(.*)\1$/,'$2');
    process.env[match[1]]=value;
  }
}catch(error){
  if(error.code!=='ENOENT')throw error;
}
const dist=join(root,'dist');
const staging=join(root,'.wrangler');
const output=join(staging,'pages-release');
const assets=["accounts.css","accounts.js","app.js","art.svg","assistant.css","assistant.js","bill-import.js","books.css","books.js","management.css","management.js","categories.css","categories.js","category-stats.css","category-stats.js","claims.css","claims.js","dues.js","data.js","intake.css","intake.js","rules.css","rules.js","logo.svg","similarity.js","style.css","transfers.css","transfers.js","index.html","cloud.css","cloud.js","confirm.html","confirm.js","plugin.html","plugin.js","plugin.css","tags.css","tags.js","_headers"];

async function folder(path,create=false) {
  if(create)await mkdir(path,{recursive:true});
  if(!(await lstat(path)).isDirectory())throw Error('拒绝非目录或符号链接。');
}
async function checkFiles(path,allowed,complete=false) {
  const names=await readdir(path);
  if(complete&&names.length!==allowed.length)throw Error('静态文件不完整，请先运行 node build.mjs。');
  for(const name of names){
    const stat=await lstat(join(path,name));
    if(!allowed.includes(name)||!stat.isFile()||stat.nlink!==1)throw Error('目录中存在未经许可的文件或链接。');
  }
}
// Used at both build time and runtime. Only public identifiers can enter this adapter.
function publicPair(url,key){
  return typeof url==='string'&&/^https:\/\/[a-z]{20}\.supabase\.co$/.test(url)&&
    typeof key==='string'&&/^sb_publishable_[A-Za-z0-9_-]{1,128}$/.test(key);
}
const {SUPABASE_URL:url,SUPABASE_PUBLISHABLE_KEY:key}=process.env;
const pluginSite=process.env.QZ_PLUGIN_ORIGIN;
if(pluginSite&&!/^https:\/\/[a-z0-9.-]+$/.test(pluginSite))throw Error('QZ_PLUGIN_ORIGIN 应为不带路径的 HTTPS 站点地址');
const instant=process.env.QZ_INSTANT_SIGNUP==='1'?'1':'0';
if((url!==undefined||key!==undefined)&&!publicPair(url,key)){
  throw Error('仅接受一对有效的 Supabase 项目网址与 sb_publishable_ 公共标识。');
}

// This function is emitted verbatim into a standalone Pages advanced-mode module.
function pagesAdapter(defaults){
  // Per-isolate sliding window, NOT a global quota. Counters reset on eviction
  // or restart and do not span regions. Supabase Auth rate limits still apply.
  const buckets=new Map();
  const localLimit={
    limit({key}){
      const ip=/^[a-fA-F0-9.:]{1,64}$/.test(key)?key:'local';
      const cutoff=Date.now()-60000;
      // Keep buckets in order of their most recent accepted request.
      for(const [address,hits] of buckets){
        if(hits[hits.length-1]>cutoff)break;
        buckets.delete(address);
      }
      const hits=(buckets.get(ip)||[]).filter(t=>t>cutoff);
      if(hits.length>=12||(!hits.length&&buckets.size>=4096))return {success:false};
      hits.push(Date.now());
      buckets.delete(ip);
      buckets.set(ip,hits);
      return {success:true};
    }
  };
  return {
    fetch(request,env){
      // Never mix a runtime project with a key from a different build.
      const runtime=env.SUPABASE_URL!==undefined||env.SUPABASE_PUBLISHABLE_KEY!==undefined;
      const {url,key}=runtime?{url:env.SUPABASE_URL,key:env.SUPABASE_PUBLISHABLE_KEY}:defaults;
      const configured=publicPair(url,key);
      const mode=env.QZ_INSTANT_SIGNUP===undefined?defaults.QZ_INSTANT_SIGNUP:env.QZ_INSTANT_SIGNUP;
      const site=env.QZ_PLUGIN_ORIGIN??defaults.QZ_PLUGIN_ORIGIN;
      const current=new URL(request.url);
      // Only the bare management link can move to the configured issuer.
      // Never relay OAuth parameters, credentials or API calls between domains.
      if((request.method==='GET'||request.method==='HEAD')&&!current.search&&
         (current.pathname==='/plugin'||current.pathname==='/plugin.html')&&
         /^https:\/\/[a-z0-9-]+\.pages\.dev$/.test(current.origin)&&current.origin!==site&&
         typeof site==='string'&&/^https:\/\/[a-z0-9.-]+$/.test(site)){
        return new Response(null,{status:302,headers:{
          Location:site+'/plugin','Cache-Control':'no-store','Referrer-Policy':'no-referrer'
        }});
      }
      return handle(request,{
        ASSETS:env.ASSETS, AUTH_EMAIL_MODE:'pkce',
        QZ_PLUGIN_ORIGIN:site,
        QZ_INSTANT_SIGNUP:mode==='1'?'1':'0',
        AUTH_LIMIT:typeof env.AUTH_LIMIT?.limit==='function'?env.AUTH_LIMIT:localLimit,
        SUPABASE_URL:configured?url:undefined, SUPABASE_PUBLISHABLE_KEY:configured?key:undefined
      });
    }
  };
}
await folder(dist);
await checkFiles(dist,assets,true);
const source=(await readFile(join(root,'worker.mjs'),'utf8')).trimEnd();
const tail='export default {fetch(req,env) {return handle(req,env);}};';
if(!source.endsWith(tail)||!source.includes('export async function handle(')||/\bimport\s*[(\w{*]/.test(source)){
  throw Error('Worker 入口发生变化，请检查 Pages 适配。');
}
const worker=source.slice(0,-tail.length).replace('export async function handle(','async function handle(')
  +'\n'+publicPair.toString()+'\n'+pagesAdapter.toString()
  +'\nexport default pagesAdapter('+JSON.stringify({url,key,QZ_INSTANT_SIGNUP:instant,QZ_PLUGIN_ORIGIN:pluginSite})+');\n';
await folder(staging,true);
await folder(output,true);
await checkFiles(output,[...assets,'_routes.json','_worker.js']);
for(const file of assets)await copyFile(join(dist,file),join(output,file));
await writeFile(join(output,'_routes.json'),JSON.stringify({version:1,include:['/api/*','/mcp','/oauth/*','/.well-known/*','/plugin','/plugin.html'],exclude:[]})+'\n');
await writeFile(join(output,'_worker.js'),worker);
console.log('Pages 上传目录已生成，包含 '+assets.length+' 个静态文件、API 路由和独立 Worker。');
