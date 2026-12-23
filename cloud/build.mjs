import {mkdir, readFile, readdir, copyFile, writeFile, lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const web = path.resolve(root, '../sites/qingzhang/dist');
const ui = path.join(root, 'ui');
const shared = ['art.svg','logo.svg','style.css','accounts.css','app.js','data.js','accounts.js'];
const hosted = ['cloud.css','cloud.js','confirm.html','confirm.js','_headers'];
const allow = new Set([...shared,...hosted,'index.html']);
await mkdir(dist, {recursive:true});
if ((await lstat(dist)).isSymbolicLink()) throw Error('不能通过目录链接构建');
for (const f of await readdir(dist,{withFileTypes:true})) {
  if (!f.isFile() || !allow.has(f.name)) throw Error('输出目录含有未授权文件，停止构建');
}
for (const [source,files] of [[web,shared],[ui,hosted]]) {
  for (const name of files) {
    if (!(await lstat(path.join(source,name))).isFile()) throw Error('源文件无效');
    await copyFile(path.join(source,name),path.join(dist,name));
  }
}
const index = (await readFile(path.join(web,'index.html'),'utf8'))
  .replace('src="demo.js"','src="cloud.js"')
  .replace('href="accounts.css">','href="accounts.css"><link rel="stylesheet" href="cloud.css">')
  .replace('青账 · 个人账本','青账 · 个人云账本');
if (!index.includes('src="cloud.js"') || !index.includes('href="cloud.css"') ||
    index.includes('demo.js') || index.indexOf('cloud.js') > index.indexOf('data.js')) {
  throw Error('前端入口已变化，停止构建');
}
await writeFile(path.join(dist,'index.html'),index);
console.log('青账构建完成，使用 '+allow.size+' 个指定站点文件。');
