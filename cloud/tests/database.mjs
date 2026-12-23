import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, readFileSync, writeFileSync, realpathSync, unlinkSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';

// No connection strings or paths from the user's database environment are used.
export async function isolatedPG(run,{legacy=false}={}) {
  const port = await new Promise((resolve,reject) => {
    const probe = createServer();
    probe.on('error',reject).listen(0,'127.0.0.1',()=>{
      const port = probe.address().port;
      probe.close(()=>resolve(port));
    });
  });
  const parent = realpathSync(tmpdir());
  const folder = mkdtempSync(path.join(parent,'qz-pg-'));
  const pg = path.join(folder,'test');
  const pw = path.join(folder,'pw');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
  const user = 'qingzhang_local_test';
  const pass = randomBytes(20).toString('hex');
  const call = (bin,args,extra={}) => execFileSync(bin,args,{
    cwd:folder, env:{...env,PGCLIENTENCODING:'UTF8',PGPASSWORD:pass},windowsHide:true,
    stdio:'pipe',encoding:'utf8',timeout:45000,...extra
  });
  let started=false;
  try {
    writeFileSync(pw,pass+'\n',{mode:0o600});
    call('initdb',['-U',user,'-D',pg,'--no-sync','--no-locale','--encoding=UTF8','-A','scram-sha-256','--pwfile',pw]);
    unlinkSync(pw);
    // fsync is unnecessary for a disposable cluster and can stall teardown on Windows.
    call('pg_ctl',['start','-D',pg,'-l',path.join(folder,'pg.log'),'-o','-F -h 127.0.0.1 -p '+port,'-w'],{stdio:'ignore'});
    started=true;
    const sql = input => call('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p',String(port),'-U',user,'-d','postgres'],{input}).trim();
    const source = name=>readFileSync(new URL(name,import.meta.url),'utf8');
    sql("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; "+
        "create table auth.users(id uuid primary key,email_confirmed_at timestamptz,is_anonymous boolean default false, email text, "+
        "deleted_at timestamptz,banned_until timestamptz); "+
        "create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade); "+
        "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; "+
        "create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('session_id',coalesce(nullif(current_setting('qz.test_session',true),''), auth.uid()::text)) $$; "+
        "grant usage on schema auth to authenticated, anon;");
    sql(source('../supabase/migrations/001_ledger.sql'));
    if (!legacy) {
      sql(source('../supabase/migrations/002_workspace.sql'));
      sql(source('../supabase/migrations/003_dialog.sql'));
    }
    await run(sql,source);
  } finally {
    if (started) call('pg_ctl',['stop','-D',pg,'-m','fast','-w']);
    const target = realpathSync(folder);
    if (path.dirname(target)===parent && path.basename(target).startsWith('qz-pg-')) {
      await rm(target,{recursive:true,force:true,maxRetries:6,retryDelay:300});
    }
  }
}
