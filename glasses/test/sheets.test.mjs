// What the prompter leans on: put in on the phone, read out of files, and found again at the right moment.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { alike } from '../src/core/prompter.ts';
import { Finder } from '../src/core/sheets.ts';
import { textOf } from '../src/tools/files.ts';
import { setUp, stand, wait } from './stand.mjs';

let st;
before(async () => { st = await stand(); });
after(async () => { await st.close(); });

it('material is put in on the phone, with a file, and it begins there', async () => {
  st.s.hint = () => 'fine';
  const g = await st.open({ name: 'pr5', kept: { settings: setUp() } });
  const tap = (w) => g.until((w) => { const b = [...document.querySelectorAll('button')].filter((x) => x.textContent.includes(w)).pop(); b?.click(); return !!b; }, 4000, w), type = (h, v) => g.until((h, v) => { const f = [...document.querySelectorAll('input, textarea')].find((x) => (x.placeholder ?? '').includes(h)); if (!f) return false; f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); return true; }, 4000, h, v);
  await tap('Prompter');
  await tap('Add');
  await type('Name, for example', 'Fair');
  await g.run(() => { const f = document.querySelector('input[type=file]'), d = new DataTransfer(); d.items.add(new File(['Prices: 12 euros'], 'prices.txt')); f.files = d.files; f.dispatchEvent(new Event('change', { bubbles: true })); });
  await g.until(() => [...document.querySelectorAll('textarea')].some((x) => /12 euros/.test(x.value)));
  await tap('Start on the glasses');
  await g.shows(/Hints come by themselves/);
  await g.until(() => window.host.mic);
  await g.until(() => /It listens now/.test(document.body.textContent));
  await tap('Prompter');
  await tap('Stop');
  await g.until(() => window.host.mic === null, 2000);
  await wait(500);
  const kept = await g.run(() => { const id = JSON.parse(localStorage.getItem('pr5/coding.sheets'))[0]; return JSON.parse(localStorage.getItem(`pr5/coding.sheet.${id}`)); });
  assert.deepEqual([kept.name, kept.text, kept.auto], ['Fair', 'Prices: 12 euros', true]);
  await g.clean();
  await g.close();
});
it('finds the right places in a long text, in several languages', () => {
  const noise = (i) => `Абзац ${i} рассказывает о погоде, дорогах и прочих вещах, которые здесь ни при чём, и занимает место.`, text = [...Array.from({ length: 300 }, (_, i) => noise(i)), 'Доставка в другой город стоит 700 рублей и занимает два дня.', ...Array.from({ length: 300 }, (_, i) => noise(i + 300)), 'The warranty covers batteries for five years.', '保修期为两年，包括电池。'].join('\n\n'), f = new Finder(text), began = Date.now();
  assert.match(f.find('а сколько будет стоить доставку в город', 2000), /700 рублей/);
  assert.match(f.find('what about warranties for the battery', 2000), /five years/);
  assert.match(f.find('保修多久', 2000), /保修期为两年/);
  assert.ok(Date.now() - began < 200);
  assert.equal(f.find('xyzzy'), '');
});
it('the same words written down for good are no news, more words are', () => {
  assert.ok(alike('and how much is the bicycle', 'And how much is the bicycle?'));
  assert.ok(!alike('and how much is', 'and how much is the bicycle in red'));
  assert.ok(!alike('yes', 'no'));
});
it('texts of files: plain, Word, and what is none', async () => {
  const enc = new TextEncoder(), xml = enc.encode('<w:document><w:body><w:p><w:r><w:t>Цена &amp; срок</w:t></w:r></w:p><w:p><w:r><w:t>Второй</w:t></w:r></w:p></w:body></w:document>'), d = deflateRawSync(xml), name = enc.encode('word/document.xml');
  const local = Buffer.alloc(30 + name.length), central = Buffer.alloc(46 + name.length), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26); local.set(name, 30);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(d.length, 20); central.writeUInt16LE(name.length, 28); central.set(name, 46);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length + d.length, 16);
  assert.equal(await textOf('a.docx', new Uint8Array(Buffer.concat([local, d, central, end]))), 'Цена & срок\nВторой');
  assert.equal(await textOf('a.txt', enc.encode(' Привет ')), 'Привет');
  assert.equal(await textOf('a.pdf', enc.encode('%PDF-1.7')), null);
  assert.equal(await textOf('a.docx', new Uint8Array([0x50, 0x4b, 1, 2])), null);
});
