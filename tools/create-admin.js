import readline from 'node:readline';
import { createOrUpgradeAdminCli, initDb } from '../src/db/database.js';
import { isValidRegisterEmail, validateNewPassword } from '../src/http/security.js';

function usage() {
  console.error('Cach dung: npm run create-admin -- <email>');
  console.error('Luu y: KHONG truyen mat khau qua tham so dong lenh; script se hoi mat khau qua stdin.');
}

async function readSecretPrompt(promptText) {
  if (!process.stdin.isTTY) {
    // Non-interactive stdin (e.g. automated tests or piped input): read one line
    return new Promise((resolve) => {
      let data = '';
      process.stdin.setEncoding('utf8');
      const onData = (chunk) => {
        data += chunk;
        const nl = data.indexOf('\n');
        if (nl !== -1) {
          process.stdin.pause();
          process.stdin.removeListener('data', onData);
          resolve(data.slice(0, nl).replace(/\r$/, ''));
        }
      };
      process.stdin.on('data', onData);
      process.stdin.once('end', () => resolve(data.replace(/\r?\n$/, '')));
      process.stdin.resume();
    });
  }

  // Interactive TTY: mask typed characters
  return new Promise((resolve) => {
    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buf = '';
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\u0003') {
          stdin.setRawMode(Boolean(wasRaw));
          process.stdout.write('\n');
          process.exit(130);
        } else if (c === '\r' || c === '\n') {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(buf);
          return;
        } else if (c === '\u007f' || c === '\b') {
          if (buf.length > 0) {
            buf = buf.slice(0, -1);
          }
        } else {
          buf += c;
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  if (args.length !== 1) {
    usage();
    process.exit(1);
  }

  const email = String(args[0] || '').trim().toLowerCase();
  if (!isValidRegisterEmail(email)) {
    console.error('Loi: Email khong hop le (3-64 ky tu, chi chu thuong, so va . _ % + @ -).');
    process.exit(1);
  }

  initDb({ runAutoBackup: false });

  let password = '';
  if (process.stdin.isTTY) {
    password = await readSecretPrompt(`Nhap mat khau moi cho Admin (${email}): `);
    const confirmPw = await readSecretPrompt('Nhap lai mat khau: ');
    if (password !== confirmPw) {
      console.error('Loi: Mat khau nhap lai khong khop.');
      process.exit(1);
    }
  } else {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    const lines = [];
    for await (const line of rl) {
      lines.push(line);
      if (lines.length >= 1) break;
    }
    rl.close();
    password = lines[0] || '';
  }

  const pwErr = validateNewPassword(password, email);
  if (pwErr) {
    console.error(`Loi: ${pwErr}`);
    process.exit(1);
  }

  const [user, err] = createOrUpgradeAdminCli(email, password);
  if (err || !user) {
    console.error(`Loi: ${err || 'Khong the tao Admin'}`);
    process.exit(1);
  }

  if (user.updated) {
    console.log(`Da cap nhat mat khau & quyen Admin cho tai khoan: ${user.email} (${user.id})`);
  } else {
    console.log(`Da tao tai khoan Admin moi: ${user.email} (${user.id})`);
  }
}

main().catch((err) => {
  console.error('Loi:', err?.message || err);
  process.exit(1);
});
