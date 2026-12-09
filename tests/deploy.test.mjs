import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, access, rm, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';

test('preview and production metadata, assets, analytics and CNAME', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quantumclock-deploy-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  for (const mode of ['preview', 'prod']) for (const host of ['https://example.org/', 'https://example.github.io/quantumclock/']) {
    execFileSync(process.execPath, ['scripts/build-site.mjs', dir], {env:{...process.env, DEPLOY_ENV:mode, FEEDBACK:mode === 'prod' ? '0' : '1', SITE_URL:host, PROD_URL:'https://production.example/', GITHUB_SHA:'abcdef1234567890'}});
    for (const page of ['index.html','methodology.html','p2pk.html','404.html']) {
      const html = await readFile(join(dir,page),'utf8');
      assert.equal(html.includes('name="robots"'), mode === 'preview' || page === '404.html');
      assert.equal((html.match(/rel="canonical"/g) || []).length, page === '404.html' ? 0 : 1);
      if (page !== '404.html') assert.ok(html.includes(`rel="canonical" href="${mode === 'prod' ? host : 'https://production.example/'}${page === 'index.html' ? '' : page}"`));
      assert.equal(html.includes('assets/feedback.js'), mode === 'preview');
      assert.equal(html.includes('assets/feedback.css'), mode === 'preview');
      if (mode === 'preview') assert.ok(html.includes('data-repo="alfred-pennyworth-ai/quantumclock"'));
      assert.ok(html.includes('content="abcdef123456"'));
      if (page === 'index.html') assert.equal(/property="og:url"\s+content="([^"]+)"/.exec(html)?.[1], host);
    }
    for (const name of ['feedback.js','feedback.css']) {
      if (mode === 'prod') await assert.rejects(access(join(dir,'assets',name)));
      else await access(join(dir,'assets',name));
    }
    const analytics = await readFile(join(dir,'assets/analytics.js'),'utf8');
    assert.ok(analytics.includes(`env: "${mode}"`));
    if (mode === 'prod' && host.includes('example.org')) assert.equal(await readFile(join(dir,'CNAME'),'utf8'), 'example.org\n');
    else await assert.rejects(access(join(dir,'CNAME')));
  }
  assert.throws(() => execFileSync(process.execPath, ['scripts/build-site.mjs', dir], {env:{...process.env, DEPLOY_ENV:'invalid'}, stdio:'pipe'}));
});

test('feedback issue URLs encode comments and cap length; selectors use unique IDs or ancestry', async () => {
  const sandbox = {module:{exports:{}}, CSS:{escape:s => s}};
  vm.runInNewContext(await readFile('assets/feedback.js','utf8'),sandbox);
  const {issueURL, selectorFor} = sandbox.module.exports;
  const url = new URL(issueURL('owner/repo', {path:'/about.html', text:'element', selector:'body'}, 'Hello & world'));
  assert.equal(url.searchParams.get('title'), '[feedback] /about.html: Hello & world');
  assert.ok(url.searchParams.get('body').includes('Screenshot: paste one here if helpful'));
  assert.ok(issueURL('owner/repo', {path:'/',text:'x'.repeat(300), URL:'y'.repeat(10000)}, '😀'.repeat(10000)).length < 7000);
  const body = {tagName:'BODY',id:'',parentElement:null};
  const el = {tagName:'P',id:'',parentElement:body}; body.children = [el];
  assert.equal(selectorFor(el),'body > p:nth-of-type(1)');
  el.id = 'unique'; el.ownerDocument = {querySelectorAll:() => [el]};
  assert.equal(selectorFor(el),'#unique');
});

test('feedback preserves notes, handles Unicode and caps selector ancestry', async () => {
  const sandbox = {module:{exports:{}}, CSS:{escape:s => s}};
  vm.runInNewContext(await readFile('assets/feedback.js','utf8'), sandbox);
  const {issueURL, selectorFor} = sandbox.module.exports;
  const note = 'Please keep my complete feedback.\n  Thank you!';
  for (const context of [
    {path:'/', URL:'x'.repeat(30000)},
    {path:'/', selector:'body', ...Object.fromEntries(['URL','title','user agent','text'].map(k => [k, '😀'.repeat(30000)]))},
    {path:'/', text:'x'.repeat(299) + '😀'}
  ]) {
    const raw = issueURL('owner/repo', context, note);
    assert.ok(raw.length < 7000);
    const url = new URL(raw);
    assert.ok(url.searchParams.get('body').startsWith(note + '\n\n'));
    assert.ok(!url.searchParams.get('title').includes('\n'));
  }
  const body = {tagName:'BODY', id:'', parentElement:null};
  const nodes = [body];
  for (let i = 0; i < 8; i++) {
    const parent = nodes.at(-1);
    const el = {tagName:'DIV', id:'duplicate', parentElement:parent, ownerDocument:{querySelectorAll:() => nodes}};
    parent.children = [el]; nodes.push(el);
  }
  const selector = selectorFor(nodes.at(-1));
  assert.equal(selector.split(' > ').length, 4);
  assert.ok(!selector.includes('#duplicate'));
});

test('build defaults and deployment URL validation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quantumclock-validation-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const env = {...process.env};
  for (const key of ['FEEDBACK','SITE_URL','PROD_URL','DEPLOY_ENV']) delete env[key];
  for (const mode of ['preview','prod']) {
    execFileSync(process.execPath, ['scripts/build-site.mjs',dir], {env:{...env, DEPLOY_ENV:mode}});
    assert.equal((await readFile(join(dir,'index.html'),'utf8')).includes('assets/feedback.js'), mode === 'preview');
  }
  for (const field of ['SITE_URL','PROD_URL']) for (const value of ['https://example.org/?q=x','https://example.org/#x','https://user:pass@example.org/','ftp://example.org/']) {
    assert.throws(() => execFileSync(process.execPath,['scripts/build-site.mjs',dir],{env:{...env,[field]:value},stdio:'pipe'}));
  }
  assert.throws(() => execFileSync(process.execPath,['scripts/build-site.mjs',dir],{env:{...env,FEEDBACK:'yes'},stdio:'pipe'}));
  execFileSync(process.execPath,['scripts/build-site.mjs',dir],{env:{...env,PROD_URL:'https://example.org/$&'}});
  assert.ok((await readFile(join(dir,'index.html'),'utf8')).includes('href="https://example.org/$&amp;/"'));
  execFileSync(process.execPath,['scripts/build-site.mjs',dir],{env:{...env,SITE_URL:'https://example.org/$&'}});
  const html = await readFile(join(dir,'index.html'),'utf8');
  assert.ok(html.includes('content="https://example.org/$&amp;/"'));
  assert.ok(!html.includes('%%SITE_URL%%'));
});

test('widget tab opening, keyboard mode and status lifecycle', async () => {
  const source = await readFile('assets/feedback.js','utf8');
  function element(tag) {
    return {tagName:tag.toUpperCase(), dataset:{}, children:[], style:{}, attrs:{},
      classList:{toggle() {}}, textContent:'', value:'',
      setAttribute(k,v) { this.attrs[k] = v; },
      append(...els) { this.children.push(...els); }, remove() { this.removed = true; }, focus() {},
      addEventListener(k,fn) { this[k] = fn; },
      querySelector(sel) { return this.children.find(el => '.' + el.className === sel); },
      getBoundingClientRect() { return {width:100,height:100,left:0,top:0}; }
    };
  }
  const body = element('body'), listeners = {}, timers = new Map();
  let timer = 0, opened, popup = {opener:{}}, reports = 0;
  const document = {body, title:'Test',currentScript:{dataset:{repo:'owner/repo'}},
    createElement:element, querySelector:() => null, addEventListener:(k,fn) => { listeners[k] = fn; }};
  const sandbox = {document, location:{pathname:'/',href:'https://example.org/'}, navigator:{userAgent:'test'},
    innerWidth:1000,innerHeight:800,
    setTimeout:fn => { timers.set(++timer,fn); return timer; }, clearTimeout:id => timers.delete(id),
    window:{open:(...args) => { opened = args; return popup; },posthog:{capture:() => reports++}}};
  vm.runInNewContext(source,sandbox);
  const button = body.children[0], status = body.children[2];
  const dialog = () => body.children.filter(el => el.className === 'feedback-popover' && !el.removed).at(-1);
  const send = () => {
    const pop = dialog(); pop.children[2].value = 'My note'; pop.children[4].children[1].onclick();
  };
  button.onclick({detail:0});
  assert.equal(button.attrs['aria-pressed'],'true');
  button.onclick({detail:0});
  assert.equal(button.attrs['aria-pressed'],'false');
  button.onclick({detail:0}); listeners.keydown({key:'Escape'});
  assert.equal(button.attrs['aria-pressed'],'false');
  button.onclick({detail:0}); dialog().children[4].children[0].onclick();
  assert.equal(button.attrs['aria-pressed'],'false');
  button.onclick({detail:0}); send();
  assert.equal(button.attrs['aria-pressed'],'false');
  assert.equal(opened.length,2);
  assert.equal(popup.opener,null);
  assert.equal(dialog(),undefined);
  assert.equal(reports,1);
  const runTimer = () => { const [id,fn] = timers.entries().next().value; timers.delete(id); fn(); };
  runTimer(); assert.match(status.textContent,/Opened a GitHub/);
  runTimer(); assert.equal(status.textContent,'');
  popup = null; button.onclick({detail:0}); send();
  assert.ok(dialog().querySelector('.feedback-fallback'));
  assert.equal(reports,1);
  dialog().querySelector('.feedback-fallback').onclick();
  assert.equal(reports,2);
  assert.equal(dialog(),undefined);
  assert.equal(button.attrs['aria-pressed'],'false');
  button.onclick({detail:1}); button.onclick({detail:0});
  assert.equal(button.attrs['aria-pressed'],'false');
  // Element text at the former UTF-16 boundary must remain encodable.
  listeners.keydown({key:'Escape'}); button.onclick({detail:1});
  const target = element('p'); target.textContent = 'x'.repeat(299) + '😀'; target.parentElement = body;
  body.children.push(target); target.closest = () => null;
  listeners.click({target,clientX:1,clientY:1,preventDefault(){},stopPropagation(){}});
  send(); assert.ok(dialog().querySelector('.feedback-fallback').href.length < 7000);
  target.innerText = 'Where does your\ninternet   go?';
  listeners.click({target,clientX:1,clientY:1,preventDefault(){},stopPropagation(){}});
  assert.equal(dialog().children[1].textContent, 'Where does your internet go?');
  send();
  assert.ok(new URL(dialog().querySelector('.feedback-fallback').href).searchParams.get('body').includes('- text: Where does your internet go?'));
  listeners.keydown({key:'Escape'}); button.onclick({detail:1});
  button.onclick({detail:0});
  listeners.click({target,clientX:1,clientY:1,preventDefault(){},stopPropagation(){}});
  assert.equal(button.attrs['aria-pressed'],'true');
  listeners.keydown({key:'Escape'});
  assert.equal(button.attrs['aria-pressed'],'true');
  listeners.keydown({key:'Escape'});
  assert.equal(button.attrs['aria-pressed'],'false');
  button.onclick({detail:0});
  sandbox.window.open = () => { throw Error('Popup failed'); };
  assert.doesNotThrow(send);
  assert.match(dialog().children.at(-1).textContent,/Popup failed/);
  sandbox.window.open = () => null;
  assert.doesNotThrow(send);
  assert.equal(dialog().children.find(el => el.attrs.role === 'status').textContent, '');
  assert.ok(dialog().querySelector('.feedback-fallback'));
  listeners.keydown({key:'Escape'});
  sandbox.location.pathname = '😀'.repeat(300);
  button.onclick({detail:0});
  assert.doesNotThrow(send);
  assert.match(dialog().children.at(-1).textContent,/exceeds limit/);
  assert.doesNotThrow(() => vm.runInNewContext(source,{document:{currentScript:null}}));
});

test('feedback shrinks snippets before context and trims only the necessary note prefix', async () => {
  const sandbox = {module:{exports:{}}};
  vm.runInNewContext(await readFile('assets/feedback.js','utf8'), sandbox);
  const {issueURL} = sandbox.module.exports;
  const context = {path:'/about.html', selector:'#important', URL:'https://example.org/about.html', title:'Page title', text:'😀'.repeat(300)};
  const raw = issueURL('owner/repo',context,'a'.repeat(5500));
  const url = new URL(raw), body = url.searchParams.get('body');
  assert.ok(raw.length < 7000);
  for (const key of ['path','selector','title','URL']) assert.ok(body.includes(`- ${key}: ${context[key]}`));
  assert.ok(url.searchParams.get('title').startsWith('[feedback] /about.html: '));
  const snippet = /- text: (.*)/.exec(body)[1];
  assert.ok(snippet.endsWith('…'));
  assert.ok(Array.from(snippet).length < 300);
  const minimal = {path:'/', selector:'body', text:undefined};
  let length = 6000;
  while (!new URL(issueURL('owner/repo',minimal,'a'.repeat(length))).searchParams.get('body').includes(' …(truncated)')) length++;
  const note = 'a'.repeat(Math.ceil(length * 1.01));
  const trimmed = new URL(issueURL('owner/repo',minimal,note)).searchParams.get('body').split('\n\n')[0];
  assert.ok(trimmed.endsWith(' …(truncated)'));
  assert.ok(trimmed.length > note.length * 0.95);
  assert.ok(!new URL(issueURL('owner/repo',minimal,'hello')).searchParams.get('body').includes('undefined'));
  const oversized = {path:'😀'.repeat(300),selector:'😀'.repeat(300)};
  assert.throws(() => issueURL('owner/repo',oversized,'note'), /exceeds limit/);
});

test('workflow sanity checks reject each invalid build and normalize canonical URLs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'quantumclock-sanity-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  await mkdir(join(dir,'_prod')); await mkdir(join(dir,'_site'));
  const workflow = await readFile('.github/workflows/deploy.yml','utf8');
  assert.ok(!workflow.includes('shopt -s nullglob'));
  assert.equal(workflow.match(/node --test tests\//g).length, 5);
  assert.ok(workflow.indexOf('          canonical=') >= 0);
  const checks = workflow.slice(workflow.indexOf('          canonical='), workflow.indexOf('      - uses: actions/configure-pages'));
  const prod = '<link rel="canonical" href="https://example.org/prod/" />';
  const preview = '<meta name="robots" content="noindex" />';
  const run = () => execFileSync('bash',['-e','-c',checks],{cwd:dir,env:{...process.env,PROD_URL:'https://EXAMPLE.org:443/prod'},stdio:'pipe'});
  for (const [production, staging, valid] of [[prod,preview,true],[prod+'feedback.js',preview,false],[prod+'feedback.css',preview,false],['',preview,false],[prod,'',false]]) {
    await writeFile(join(dir,'_prod/index.html'), production);
    await writeFile(join(dir,'_site/index.html'), staging);
    if (valid) assert.doesNotThrow(run);
    else assert.throws(run);
  }
});


test('feedback never drops a nonempty note or emits a bare truncation marker', async () => {
  const sandbox = {module:{exports:{}}};
  vm.runInNewContext(await readFile('assets/feedback.js','utf8'), sandbox);
  const {issueURL} = sandbox.module.exports;
  // Unknown context keys survive the normal drop sequence and exhaust the budget.
  const context = {path:'/', selector:'body', text:'😀'.repeat(300)};
  for (let i = 0; i < 22; i++) context['extra' + i] = 'x'.repeat(300);
  const note = 'My feedback '.repeat(100);
  const raw = issueURL('owner/repo', context, note);
  const body = new URL(raw).searchParams.get('body');
  assert.ok(raw.length < 7000);
  assert.equal(body.split('\n\n')[0], Array.from(note.trim()).slice(0, 200).join(''));
  assert.ok(body.includes('- path: /\n- selector: body'));
  assert.ok(!body.includes('- extra'));
  assert.ok(!body.includes('- text:'));
  // Sweep the narrow budget boundary, including cases where one character plus
  // the marker cannot fit. Every result must retain actual note content.
  delete context.extra21;
  for (let n = 0; n < 300; n++) {
    const raw = issueURL('owner/repo', {...context, tail:'x'.repeat(n)}, note);
    const body = new URL(raw).searchParams.get('body');
    assert.ok(body.startsWith('M'));
    assert.ok(!body.includes('- text: …\n'));
  }
});
