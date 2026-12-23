import {isolatedPG} from './database.mjs';
import assert from 'node:assert/strict';

await isolatedPG((sql,source)=>{
  sql(source('./ledger.sql'));
  console.log('青账旧版 PostgreSQL 测试通过');

  // Use an actual v1 preview and commit to check that a failed switch leaves the old book intact.
  const migration = source('../supabase/migrations/002_workspace.sql');
  const id = '11111111-1111-4111-8111-111111111111';
  const login = "set role authenticated; set request.jwt.claim.sub = '" + id + "'; ";
  const token = sql("insert into auth.users(id,email,email_confirmed_at) values ('"+id+"','v1@example.invalid',now()); "+
    "insert into auth.sessions(id,user_id) values ('"+id+"','"+id+"'); "+login+
    "select public.qz_preview('"+JSON.stringify({action:'manual',entry:{
      日期:'2020-02-01',类型:'收入',金额:'20',一级分类:'其他收入',账户:'现金',备注:'旧账测试'
    }})+"')->>'ticket';");
  assert.match(token,/^[a-f0-9-]{36}$/);
  assert.throws(()=>sql(migration), error=>error.stderr.includes('QZ_V1_PENDING'));
  sql(login+"select public.qz_commit('"+token+"');");
  assert.throws(()=>sql(migration), error=>error.stderr.includes('QZ_V1_NOT_EMPTY'));
  assert.equal(sql(login+"select jsonb_array_length(public.qz_data()->'ledger');"),'1');
  sql("delete from auth.users where id = '"+id+"';");

  sql(migration);
  sql(source('./workspace.sql'));
  console.log('青账工作区迁移、权限、会话、版本冲突和历史测试通过');
  sql(source('../supabase/migrations/003_dialog.sql'));
  sql(source('./workspace.sql'));
  sql(source('./dialog.sql'));
  console.log('青账设备授权、网页兼容性、跨端冲突与历史测试通过');
  sql(source('../supabase/migrations/004_plugin.sql'));
  sql(source('./plugin.sql'));
  console.log('青账插件授权、令牌轮换、访问范围与撤销测试通过');
},{legacy:true});
