// 產生網頁版登入用的 AUTH_PASSWORD_HASH（scrypt），並附一組隨機 SESSION_SECRET。
// 執行：node --experimental-strip-types --no-warnings scripts/hash-password.mts
// 密碼從終端機輸入（不回顯）或由 stdin 管線傳入；不會寫進任何檔案。
import { randomBytes } from 'node:crypto';
import { hashPassword } from '../server/http/auth.ts';

async function readPassword(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  process.stderr.write('輸入密碼（不會顯示）：');
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let buf = '';
    stdin.on('data', (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          process.stderr.write('\n');
          resolve(buf);
          return;
        }
        if (ch === '\u0003') { stdin.setRawMode(false); reject(new Error('已取消')); return; }
        if (ch === '\u007f') buf = buf.slice(0, -1);
        else buf += ch;
      }
    });
  });
}

const pw = await readPassword();
if (pw.length < 10) {
  console.error('密碼至少 10 個字元');
  process.exit(1);
}
const hash = await hashPassword(pw);
console.log(`AUTH_PASSWORD_HASH=${hash}`);
console.log(`SESSION_SECRET=${randomBytes(48).toString('base64url')}`);
