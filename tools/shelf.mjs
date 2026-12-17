// Manage the encrypted shelf.
//   SHELF_PASSWORD=... node tools/shelf.mjs init      create the key (once)
//   node tools/shelf.mjs add <file> --title "T" [--author "A"] [--kind book|note]
//   node tools/shelf.mjs list
//   node tools/shelf.mjs remove <id>
//   SHELF_PASSWORD=new node tools/shelf.mjs rekey   change the password (re-encrypts everything)
//     (no key file on this computer? also set SHELF_OLD_PASSWORD=current)
// The key lives outside the repo in ~/.my-shelf.key.json and is never committed.
import {webcrypto as wc, randomBytes} from 'node:crypto';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const subtle = wc.subtle;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const KEYFILE = path.join(os.homedir(), '.my-shelf.key.json');
const ITER = 310000;
const p = (...a) => path.join(ROOT, ...a);

async function deriveRaw(pw, salt) {
  const base = await subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const k = await subtle.deriveKey({name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256'}, base, {name: 'AES-GCM', length: 256}, true, ['encrypt', 'decrypt']);
  return Buffer.from(await subtle.exportKey('raw', k));
}
async function key() {
  if (!fs.existsSync(KEYFILE)) throw new Error('No key yet: run init first.');
  const {key} = JSON.parse(fs.readFileSync(KEYFILE, 'utf8'));
  return subtle.importKey('raw', Buffer.from(key, 'base64'), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function enc(bytes, k) {
  const iv = randomBytes(12);
  return Buffer.concat([iv, Buffer.from(await subtle.encrypt({name: 'AES-GCM', iv}, k, bytes))]);
}
async function dec(buf, k) { return Buffer.from(await subtle.decrypt({name: 'AES-GCM', iv: buf.subarray(0, 12)}, k, buf.subarray(12))); }
async function readLib(k) { return fs.existsSync(p('library.bin')) ? JSON.parse((await dec(fs.readFileSync(p('library.bin')), k)).toString('utf8')) : {books: []}; }
async function writeLib(lib, k) { fs.writeFileSync(p('library.bin'), await enc(Buffer.from(JSON.stringify(lib)), k)); }

const [cmd, ...rest] = process.argv.slice(2);
const opt = n => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : undefined; };

if (cmd === 'init') {
  const pw = process.env.SHELF_PASSWORD;
  if (!pw) throw new Error('Set SHELF_PASSWORD.');
  const salt = randomBytes(16);
  const raw = await deriveRaw(pw, salt);
  fs.writeFileSync(KEYFILE, JSON.stringify({key: raw.toString('base64')}), {mode: 0o600});
  fs.writeFileSync(p('salt.json'), JSON.stringify({salt: salt.toString('base64'), iter: ITER}) + '\n');
  fs.mkdirSync(p('books'), {recursive: true});
  for (const f of fs.readdirSync(p('books'))) fs.unlinkSync(p('books', f));
  await writeLib({books: []}, await key());
  console.log('Shelf initialised. Key saved to', KEYFILE);
} else if (cmd === 'add') {
  const file = rest.find((a, i) => !a.startsWith('--') && !(rest[i - 1] || '').startsWith('--'));
  if (!file) throw new Error('Give a file.');
  const k = await key(), lib = await readLib(k);
  const ext = path.extname(file).toLowerCase();
  const mimes = {'.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif'};
  const mime = mimes[ext];
  const kind = mime ? (mime.startsWith('image/') ? 'image' : 'pdf') : (opt('kind') || 'book');
  const id = Date.now().toString(36) + randomBytes(3).toString('hex');
  const book = {id, title: opt('title') || path.basename(file, ext), author: opt('author') || '', kind, added: Date.now()};
  if (mime) book.mime = mime;
  fs.writeFileSync(p('books', id + '.bin'), await enc(fs.readFileSync(file), k));
  lib.books.push(book);
  await writeLib(lib, k);
  console.log('Added', id, book.title);
} else if (cmd === 'add-book') {
  // A folder of chapter files "<id>-<slug>.md", each with YAML front matter (id, title, dek, section, minutes).
  const dir = rest.find((a, i) => !a.startsWith('--') && !(rest[i - 1] || '').startsWith('--'));
  if (!dir) throw new Error('Give a folder.');
  const k = await key(), lib = await readLib(k);
  const num = s => String(s).split('.').map(Number);
  const files = fs.readdirSync(dir).filter(f => /^\d+\.\d+-.*\.md$/.test(f));
  const chs = files.map(f => {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '');
    const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
    const fm = {};
    if (m) for (const l of m[1].split('\n')) { const i = l.indexOf(':'); if (i > 0) fm[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
    return {id: fm.id || f.split('-')[0], t: fm.title || f, s: fm.section || '', m: Number(fm.minutes) || 0, d: fm.dek || '', body: m ? raw.slice(m[0].length) : raw};
  }).sort((a, b) => { const x = num(a.id), y = num(b.id); return x[0] - y[0] || x[1] - y[1]; });
  const id = Date.now().toString(36) + randomBytes(3).toString('hex');
  const book = {id, title: opt('title') || path.basename(dir), author: opt('author') || '', kind: 'book', added: Date.now(), chapters: []};
  for (const [n, c] of chs.entries()) {
    fs.writeFileSync(p('books', `${id}-${n}.bin`), await enc(Buffer.from(c.body), k));
    book.chapters.push({id: c.id, t: c.t, s: c.s, m: c.m, d: c.d});
  }
  lib.books.push(book);
  await writeLib(lib, k);
  console.log('Added book', id, book.title, '-', chs.length, 'chapters');
} else if (cmd === 'attach') {
  // Encrypt an extra file for a book (e.g. gfxjs, gfxcss, quiz) as books/<id>-<name>.bin and flag it on the book.
  const [bookId, name, file] = rest;
  const k = await key(), lib = await readLib(k);
  const b = lib.books.find(x => x.id === bookId);
  if (!b || !name || !file) throw new Error('Usage: attach <bookId> <name> <file>');
  fs.writeFileSync(p('books', `${bookId}-${name}.bin`), await enc(fs.readFileSync(file), k));
  b.extras = {...(b.extras || {}), [name]: true};
  await writeLib(lib, k);
  console.log('Attached', name, 'to', b.title);
} else if (cmd === 'list') {
  const lib = await readLib(await key());
  for (const b of lib.books) console.log(b.id, '|', b.kind, '|', b.title, b.author ? '— ' + b.author : '');
} else if (cmd === 'remove') {
  const k = await key(), lib = await readLib(k);
  lib.books = lib.books.filter(b => b.id !== rest[0]);
  for (const f of fs.readdirSync(p('books'))) if (f === rest[0] + '.bin' || f.startsWith(rest[0] + '-')) fs.rmSync(p('books', f));
  await writeLib(lib, k);
  console.log('Removed', rest[0]);
} else if (cmd === 'rekey') {
  // Change the password: re-encrypt every file with a key from the new password.
  const pw = process.env.SHELF_PASSWORD;
  if (!pw) throw new Error('Set SHELF_PASSWORD to the NEW password.');
  let old;
  if (fs.existsSync(KEYFILE)) old = await key();
  else if (process.env.SHELF_OLD_PASSWORD) {
    const cfg = JSON.parse(fs.readFileSync(p('salt.json'), 'utf8'));
    const base = await subtle.importKey('raw', new TextEncoder().encode(process.env.SHELF_OLD_PASSWORD), 'PBKDF2', false, ['deriveKey']);
    old = await subtle.deriveKey({name: 'PBKDF2', salt: Buffer.from(cfg.salt, 'base64'), iterations: cfg.iter, hash: 'SHA-256'}, base, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  } else throw new Error(`No key file at ${KEYFILE}. Set SHELF_OLD_PASSWORD to the current password too.`);
  const files = ['library.bin', ...fs.readdirSync(p('books')).filter(f => f.endsWith('.bin')).map(f => path.join('books', f))];
  const plain = [];
  try { for (const f of files) plain.push([f, await dec(fs.readFileSync(p(f)), old)]); }
  catch { throw new Error('Could not open the shelf with the current key or password. Nothing was changed.'); }
  const salt = randomBytes(16);
  const raw = await deriveRaw(pw, salt);
  const nk = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  for (const [f, b] of plain) fs.writeFileSync(p(f) + '.tmp', await enc(b, nk));
  if (fs.existsSync(KEYFILE)) fs.copyFileSync(KEYFILE, KEYFILE + '.old');
  for (const [f] of plain) fs.renameSync(p(f) + '.tmp', p(f));
  fs.writeFileSync(p('salt.json'), JSON.stringify({salt: salt.toString('base64'), iter: ITER}) + '\n');
  fs.writeFileSync(KEYFILE, JSON.stringify({key: raw.toString('base64')}), {mode: 0o600});
  console.log(`Password changed: ${plain.length} files re-encrypted. Commit and push to make it live.`);
} else {
  console.log('Commands: init, add, add-book, attach, list, remove, rekey');
}
