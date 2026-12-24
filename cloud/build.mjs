import {mkdir, readFile, readdir, copyFile, lstat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const ui = path.join(root, 'ui');
const allow = new Set(["accounts.css","accounts.js","app.js","art.svg","assistant.css","assistant.js","bill-import.js","books.css","books.js","management.css","management.js","categories.css","categories.js","category-stats.css","category-stats.js","claims.css","claims.js","dues.js","data.js","intake.css","intake.js","rules.css","rules.js","logo.svg","similarity.js","style.css","transfers.css","transfers.js","index.html","cloud.css","cloud.js","confirm.html","confirm.js","plugin.html","plugin.js","plugin.css","tags.css","tags.js","_headers"]);
await mkdir(dist, {recursive:true});
if ((await lstat(dist)).isSymbolicLink()) throw Error('不能通过目录链接构建');
for (const f of await readdir(dist,{withFileTypes:true})) {
  if (!f.isFile() || !allow.has(f.name) || (await lstat(path.join(dist,f.name))).nlink!==1)
    throw Error('输出目录含有未授权文件，停止构建');
}
for (const name of allow) {
  if (!(await lstat(path.join(ui,name))).isFile()) throw Error('源文件无效');
  await copyFile(path.join(ui,name),path.join(dist,name));
}
const index = await readFile(path.join(ui,'index.html'),'utf8');
if (!index.includes('src="/cloud.js"') || !index.includes('href="/cloud.css"') ||
    index.includes('demo.js') || !index.includes('src="/app.js"')) {
  throw Error('前端入口已变化，停止构建');
}
for (const [,name] of index.matchAll(/(?:href|src)="\/?([^"]+)"/g)) {
  if (!allow.has(name)) throw Error('未知页面资源 '+name);
}
console.log('青账构建完成，使用 '+allow.size+' 个指定站点文件。');
