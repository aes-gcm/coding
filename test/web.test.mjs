// Web search. Without an API key: DuckDuckGo's HTML results (with their snippets), a refused or challenged
// search reported as a failure rather than "no results", and requests through the system curl, which
// DuckDuckGo answers where it turns away Node's own HTTP client. With Serper: Google results, and a spent
// or refused key told to the model as such, with what the user has to do.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDuckDuckGo, curlText, WebSearchTool, serperAccount, pickSearchProvider, searchKey } from '../build-test/tools/web.js';
import { setGlobalProxy } from '../build-test/net/http.js';

const result = (href, title, snippet, cls = 'result results_links results_links_deep web-result ') => `
<div class="${cls}">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="${href}">${title}</a></h2>
    <div class="result__extras"><a class="result__url" href="${href}">x</a></div>
    <a class="result__snippet" href="${href}">${snippet}</a>
    <div class="clear"></div>
  </div>
</div>`;
const PAGE = `<html><body><div id="links" class="results">
${result('https://duckduckgo.com/y.js?ad_domain=shop.example&amp;u3=1', 'Buy now', 'An ad', 'result results_links results_links_deep result--ad ')}
${result('https://nodejs.org/en/about/previous-releases', 'Node.js &mdash; Node.js <b>Releases</b>', 'Major <b>Node.js</b> versions enter &quot;Current&quot; status')}
${result('//duckduckgo.com/l/?uddg=https%3A%2F%2Fendoflife.date%2Fnodejs&amp;rut=abc', 'Node.js | endoflife.date', 'Check end-of-life &amp; support')}
</div></body></html>`;
const BLOCKED = 'If this persists, please email us. Our support email address includes an anonymized error code.';
const CHALLENGE = '<html><title>DuckDuckGo</title>Unfortunately, bots use DuckDuckGo too. Please complete the following challenge. Select all squares containing a duck</html>';

describe('DuckDuckGo results page', () => {
  test('titles, links and snippets; ads and redirect links handled', () => {
    const r = parseDuckDuckGo(200, PAGE);
    assert.equal(r.length, 2);
    assert.deepEqual(r[0], { title: 'Node.js — Node.js Releases', url: 'https://nodejs.org/en/about/previous-releases', snippet: 'Major Node.js versions enter "Current" status' });
    assert.deepEqual(r[1], { title: 'Node.js | endoflife.date', url: 'https://endoflife.date/nodejs', snippet: 'Check end-of-life & support' });
  });
  test('a refused or challenged search is an error, a real empty page is not', () => {
    assert.throws(() => parseDuckDuckGo(403, BLOCKED), /refused the search \(HTTP 403\)/);
    assert.throws(() => parseDuckDuckGo(202, CHALLENGE), /bot check/);
    assert.deepEqual(parseDuckDuckGo(200, '<div class="no-results">No results.</div>'), []);
  });
});

describe('search through curl', () => {
  let server, base;
  const seen = [];
  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body, headers: req.headers });
        const q = new URLSearchParams(body).get('q') ?? '';
        if (/blocked/.test(q)) return res.writeHead(403).end(BLOCKED);
        if (/ducks/.test(q)) return res.writeHead(202, { 'content-type': 'text/html' }).end(CHALLENGE);
        res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    delete process.env.CODING_DDG_URL;
    setGlobalProxy(undefined);
    server.close();
  });

  test('posts the form and returns the status with the body', async () => {
    const r = await curlText(`${base}/html/`, { form: 'q=node+24&kl=wt-wt', headers: { 'user-agent': 'UA-test', 'accept-language': 'ru' } });
    assert.equal(r.status, 200);
    assert.equal(r.body, PAGE);
    const req = seen.at(-1);
    assert.equal(req.method, 'POST');
    assert.equal(req.body, 'q=node+24&kl=wt-wt');
    assert.equal(req.headers['user-agent'], 'UA-test');
    assert.equal(req.headers['content-type'], 'application/x-www-form-urlencoded', 'curl sets it itself');
    assert.equal((await curlText(`${base}/html/`, { form: 'q=blocked' })).status, 403);
  });

  test('the proxy setting carries the request, its password given to curl on stdin', async () => {
    setGlobalProxy(`http://agent:s3cret@127.0.0.1:${server.address().port}`);
    try {
      const r = await curlText('http://search.invalid/html/', { form: 'q=via+proxy' });
      assert.equal(r.status, 200);
      const req = seen.at(-1);
      assert.equal(req.url, 'http://search.invalid/html/', 'asked the proxy for the target');
      assert.equal(req.headers['proxy-authorization'], 'Basic ' + Buffer.from('agent:s3cret').toString('base64'));
    } finally {
      setGlobalProxy(undefined);
    }
  });

  test('WebSearch: results with snippets; a blocked search fails with what to do', async () => {
    process.env.CODING_DDG_URL = `${base}/html/`;
    const host = { config: { webSearch: { provider: 'duckduckgo' } } };
    const run = (query) => WebSearchTool.run({ query }, { host, signal: new AbortController().signal });
    const ok = await run('node releases');
    assert.ok(!ok.isError);
    assert.match(ok.content[0].text, /1\. Node\.js — Node\.js Releases\n {3}https:\/\/nodejs\.org\/en\/about\/previous-releases\n {3}Major Node\.js versions/);
    assert.equal(new URLSearchParams(seen.at(-1).body).get('q'), 'node releases');
    for (const [q, why] of [['blocked query', /refused the search \(HTTP 403\)/], ['ducks', /bot check/]]) {
      const r = await run(q);
      assert.equal(r.isError, true, q);
      assert.match(r.content[0].text, why);
      assert.match(r.content[0].text, /a Serper, Tavily, Brave or Exa key is more dependable \(\/config → Web search\)/);
      assert.doesNotMatch(r.content[0].text, /No results/);
    }
  });
});

describe('Serper', () => {
  let server, base;
  const seen = [];
  // Keys: good (100 credits), spent (0 left: the search fails, the account says 0), refused (both refuse),
  // spent-unchecked (402 and the account is down), broken (an error that is not about the key).
  const accounts = { good: 100, spent: 0, broken: 7 };
  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const key = req.headers['x-api-key'];
        seen.push({ method: req.method, url: req.url, key, body });
        const json = (status, j) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(j));
        if (req.url === '/account') {
          if (key === 'spent-unchecked') return json(500, { message: 'down' });
          if (!(key in accounts)) return json(403, { message: 'Unauthorized.', statusCode: 403 });
          return json(200, { balance: accounts[key], rateLimit: 5 });
        }
        if (req.url !== '/search') return json(404, {});
        if (key === 'good') {
          return json(200, {
            searchParameters: { q: JSON.parse(body).q },
            answerBox: { title: 'USD to RUB', answer: '1 US Dollar = 80.12 Russian Ruble' },
            organic: [
              { title: 'Курсы валют ЦБ РФ', link: 'https://cbr.ru/currency_base/daily/', snippet: 'Официальные курсы валют на заданную дату' },
              { title: 'No link' },
              { title: 'Exchange rates', link: 'https://example.org/rates', snippet: '' },
            ],
            credits: 1,
          });
        }
        if (key === 'spent') return json(400, { message: 'Not enough credits', statusCode: 400 });
        if (key === 'spent-unchecked') return json(402, { message: 'Payment required' });
        if (key === 'broken') return json(400, { message: 'Query is too long', statusCode: 400 });
        return json(403, { message: 'Unauthorized.', statusCode: 403 });
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    process.env.CODING_SERPER_URL = base;
  });
  after(() => {
    delete process.env.CODING_SERPER_URL;
    server.close();
  });
  const search = (webSearch, query = 'курс доллара ЦБ сегодня') =>
    WebSearchTool.run({ query }, { host: { config: { webSearch } }, signal: new AbortController().signal });

  test('Google results with the answer box, one request with the key', async () => {
    const before = seen.length;
    const r = await search({ provider: 'serper', keys: { serper: 'good' } });
    assert.ok(!r.isError, r.content[0].text);
    assert.equal(r.summary, '2 results');
    assert.match(r.content[0].text, /Answer box: USD to RUB: 1 US Dollar = 80\.12 Russian Ruble\n\n1\. Курсы валют ЦБ РФ\n {3}https:\/\/cbr\.ru\/currency_base\/daily\/\n {3}Официальные курсы/);
    assert.match(r.content[0].text, /2\. Exchange rates\n {3}https:\/\/example\.org\/rates$/);
    const reqs = seen.slice(before);
    assert.equal(reqs.length, 1);
    assert.deepEqual([reqs[0].method, reqs[0].url, reqs[0].key], ['POST', '/search', 'good']);
    assert.deepEqual(JSON.parse(reqs[0].body), { q: 'курс доллара ЦБ сегодня', num: 10 });
  });

  test('a spent key: the model is told not to retry and to ask for a top-up or another key', async () => {
    for (const key of ['spent', 'spent-unchecked']) {
      const r = await search({ provider: 'serper', keys: { serper: key } });
      assert.equal(r.isError, true, key);
      assert.equal(r.summary, 'Serper key: out of credits');
      const t = r.content[0].text;
      assert.match(t, /the Serper API key has run out of credits/);
      assert.match(t, /Do not retry the search\. Tell the user you cannot search the web because their Serper key has run out of credits, and ask them to top up the balance at https:\/\/serper\.dev or change the key in \/config → Serper API key\./);
    }
  });

  test('a refused key is invalid or inactive; a missing one sends nothing', async () => {
    const r = await search({ provider: 'serper', keys: { serper: 'refused' } });
    assert.equal(r.isError, true);
    assert.equal(r.summary, 'Serper key: invalid or inactive');
    assert.match(r.content[0].text, /Serper rejected the API key as invalid or inactive \(Serper said: "Unauthorized\."\)\. Do not retry the search\..*change the key in \/config → Serper API key/s);
    const before = seen.length;
    const saved = process.env.SERPER_API_KEY;
    delete process.env.SERPER_API_KEY;
    try {
      const m = await search({ provider: 'serper' });
      assert.equal(m.summary, 'Serper key: no API key');
      assert.match(m.content[0].text, /no Serper API key\. Do not retry the search\. .*add a Serper key \(from https:\/\/serper\.dev\) in \/config → Serper API key/);
    } finally {
      if (saved !== undefined) process.env.SERPER_API_KEY = saved;
    }
    assert.equal(seen.length, before, 'no request without a key');
  });

  test('other Serper errors are reported as they are, not as a key problem', async () => {
    const r = await search({ provider: 'serper', keys: { serper: 'broken' } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /^Search failed: Serper HTTP 400: Query is too long\.$/);
  });

  test('balance check; keys by reference; auto prefers a provider with a key', async () => {
    assert.deepEqual(await serperAccount('good'), { balance: 100, rateLimit: 5 });
    await assert.rejects(serperAccount('refused'), (e) => e.problem === 'invalid');
    const dir = mkdtempSync(join(tmpdir(), 'serper-'));
    writeFileSync(join(dir, 'key'), 'good\n');
    const viaFile = { provider: 'serper', keys: { serper: `file:${join(dir, 'key')}` } };
    assert.equal(searchKey(viaFile, 'serper'), 'good');
    assert.ok(!(await search(viaFile)).isError);
    const saved = { ...process.env };
    for (const k of ['SERPER_API_KEY', 'TAVILY_API_KEY', 'BRAVE_API_KEY', 'EXA_API_KEY']) delete process.env[k];
    try {
      assert.equal(pickSearchProvider({ provider: 'auto', keys: { serper: 'good' } }), 'serper');
      assert.equal(pickSearchProvider({ provider: 'auto' }), 'duckduckgo');
      assert.equal(pickSearchProvider({ provider: 'tavily', apiKey: 'old' }), 'tavily');
      assert.equal(searchKey({ provider: 'tavily', apiKey: 'old' }, 'tavily'), 'old', 'the older single key serves the selected provider');
      assert.equal(searchKey({ provider: 'serper', apiKey: 'old' }, 'tavily'), undefined);
    } finally {
      Object.assign(process.env, saved);
    }
  });
});
