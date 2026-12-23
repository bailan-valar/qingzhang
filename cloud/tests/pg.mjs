import {isolatedPG} from './database.mjs';
await isolatedPG((sql,source)=>{
  console.log(sql(source('./ledger.sql')));
  console.log('青账独立 PostgreSQL 测试通过');
});
