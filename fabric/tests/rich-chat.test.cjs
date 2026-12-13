const test=require('node:test');
const assert=require('node:assert/strict');
const {parseHTML}=require('./dom/node_modules/linkedom');
const markdown=require('../ui/markdown.js');
const stream=require('../ui/stream.js');

function render(source,options={}){
  const {document}=parseHTML('<html><body></body></html>');
  const root=document.createElement('div');
  root.append(markdown.render(source,document,options));
  return root;
}

test('HTML formatting works alongside Markdown, including multiline blocks',()=>{
  const root=render('**Summary**\n\n<div>\n<h2>Results</h2>\n\n<p><strong>Ready</strong> &amp; <em>verified</em></p><ul><li>One</li><li>Two</li></ul></div>\n\nNext step');
  assert.equal(root.querySelector('h2').textContent,'Results');
  assert.equal(root.querySelectorAll('strong').length,2);
  assert.equal(root.querySelectorAll('li').length,2);
  assert(root.textContent.includes('Ready & verified'));
  assert(root.textContent.endsWith('Next step'));
});

test('HTML links and Markdown links use the same external link contract',()=>{
  const root=render('<a href="https://example.com/a?x=1&amp;y=2" title="Reference"><b>Open</b></a> and [Docs](https://example.com/docs) https://example.com/plain');
  const links=[...root.querySelectorAll('[data-external-href]')];
  assert.equal(links.length,3);
  assert.equal(links[0].dataset.externalHref,'https://example.com/a?x=1&y=2');
  assert.equal(links[0].querySelector('b').textContent,'Open');
  assert(links.every(link=>link.getAttribute('role')==='link'&&link.getAttribute('tabindex')==='0'));
  assert.equal(root.querySelectorAll('a[href]').length,0,'webview cannot navigate by default');
});

test('generated HTML file links require the native local-file resolver',()=>{
  const source='[Open game](</Users/example/Local game.html>) <a href="file:///Users/example/Other%20game.html">Other game</a>';
  assert.equal(render(source).querySelectorAll('[data-local-html]').length,0);
  const root=render(source,{localFiles:true});
  assert.equal(root.querySelectorAll('[data-local-html]').length,2);
  assert.equal(root.querySelector('[data-local-html]').dataset.localHtml,'/Users/example/Local game.html');
  assert.equal(root.querySelectorAll('[data-external-href]').length,0);
  assert.equal(markdown.localHtml('file://server/share/game.html'),null);
  assert.equal(markdown.localHtml('/Users/example/script.py'),null);
});

test('HTML tables, disclosure and fixed attributes retain theme styles',()=>{
  const root=render('<details open><summary>More</summary><table><tr><th>Part</th><th>Count</th></tr><tr><td colspan="2" align="right">3</td></tr></table></details>');
  assert(root.querySelector('details').hasAttribute('open'));
  assert(root.querySelector('.md-table table'));
  assert.equal(root.querySelector('td').getAttribute('colspan'),'2');
  assert.equal(root.querySelector('td').dataset.align,'right');
});

test('active content, foreign namespaces and injected native controls are discarded',()=>{
  const root=render('<div id="fabric-review" class="native-ui" style="position:fixed" onclick="steal()"><script>window.__fabricInvoke("bad")</script><style>body{display:none}</style><iframe srcdoc="bad"></iframe><svg><a href="https://evil.test">bad</a></svg><form><input><button data-copy-code>bad</button></form><p onmouseover="bad()">Safe <strong data-external-href="https://evil.test">bold</strong></p></div>');
  assert.equal(root.textContent,'Safe bold');
  assert.equal(root.querySelectorAll('script,style,iframe,svg,form,input,button').length,0);
  assert.equal(root.querySelectorAll('[style],[id],[onclick],[onmouseover],[data-copy-code],[data-external-href]').length,0);
});

test('unsafe and encoded URLs cannot become links or active images',()=>{
  for(const url of ['javascript:alert(1)','java&#x73;cript:alert(1)','data:text/html,bad','file:///tmp/a','//evil.test','https://user:pass@example.com','https://example.com/&#10;bad']){
    const root=render(`<a href="${url}">label</a><img src="${url}" onerror="bad()">`);
    assert.equal(root.querySelectorAll('[data-external-href],img').length,0,url);
    assert(root.textContent.includes('label'));
  }
});

test('HTML images use controlled previews and raster data; SVG is rejected',()=>{
  const calls=[];
  const root=render('<img src="https://example.com/photo.png" alt="Reference"><img src="data:image/png;base64,YQ=="><img src="data:image/svg+xml;base64,YQ==">',{
    image:node=>{calls.push(node);return null;}
  });
  assert.equal(calls.length,1);
  assert.equal(root.querySelectorAll('img').length,1);
  assert.equal(root.querySelector('img').getAttribute('src'),'data:image/png;base64,YQ==');
  assert.equal(root.querySelector('[data-external-href]').textContent,'Reference');
});

test('escaped HTML, backticks and fenced HTML remain literal code',()=>{
  const root=render('`<b>literal</b>` &lt;i&gt;escaped&lt;/i&gt;\n\n```html\n<script>literal()</script>\n```');
  assert.equal(root.querySelectorAll('b,i,script').length,0);
  assert(root.textContent.includes('<i>escaped</i>'));
  assert.equal(root.querySelector('pre code').textContent,'<script>literal()</script>');
});

test('malformed, nested and incomplete streamed HTML is safely rebuilt',()=>{
  for(const text of ['<div><div>nested</div></div>','<div title="a > b"><b>partial','<p><strong>open','<script>evil()', '<!-- hidden -->visible']){
    const root=render(text,{cache:false});
    assert.equal(root.querySelectorAll('script,[title],[onclick]').length,0);
  }
  assert.equal(render('<div><div>nested</div></div>').textContent,'nested');
});

test('stream renders rich content, coalesces updates and flushes final text',async()=>{
  const {document}=parseHTML('<html><body></body></html>');
  const row=stream.element(document);document.body.append(row);
  let draws=0;
  const rich=source=>{draws++;return markdown.render(source,document,{cache:false});};
  const shown=text=>({agent:'fabric',text,streaming:true,steps:[]});
  stream.update(row,shown('<b>First</b>'),null,null,rich);
  assert.equal(row.querySelector('b').textContent,'First');
  for(let i=0;i<25;i++)stream.update(row,shown(`<b>Latest ${i}</b>`),null,null,rich);
  assert.equal(draws,1,'delta bursts do not rebuild DOM for each character');
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(row.querySelector('b').textContent,'Latest 24');
  stream.update(row,{...shown('<a href="https://example.com">Done</a>'),streaming:false},null,null,rich);
  assert.equal(row.querySelector('[data-external-href]').textContent,'Done');
  assert(row.stream.caret.hasAttribute('hidden'));
  const count=draws;
  stream.update(row,{...shown('<a href="https://example.com">Done</a>'),streaming:false},null,null,source=>rich(source));
  assert.equal(draws,count,'equivalent render callback does not redraw unchanged content');
});

test('optional browser setup shows running, success and error without requiring sign-in',async()=>{
  const {document,window}=parseHTML('<html><body><main id="fabric-review"></main></body></html>');
  window.HTMLElement.prototype.showModal=function(){this.open=true;};
  window.HTMLElement.prototype.close=function(){this.open=false;};
  // linkedom does not implement native select.value assignment.
  const original=document.createElement.bind(document);
  document.createElement=tag=>{
    const node=original(tag);
    if(tag==='dialog'){
      const descriptor=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value');
      if(descriptor&&!descriptor.set)Object.defineProperty(window.HTMLSelectElement.prototype,'value',{get:descriptor.get,set(value){this._value=value;},configurable:true});
    }
    return node;
  };
  const ui=require('../ui/setup.js');let installed=false,fail=false,finish;
  const invoke=async command=>{
    if(command==='browser_setup_status')return {installed,state:'pending',message:'Browser testing · optional',busy:false};
    if(command==='browser_setup_check'){
      await new Promise(resolve=>finish=resolve);
      if(fail)throw new Error('Browser download failed');
      installed=true;return {installed,state:'passed',message:'Browser ready',busy:false};
    }
    return {};
  };
  const setup=ui.create({invoke,document});
  try{
    await setup.open();await new Promise(resolve=>setImmediate(resolve));
    const button=document.querySelector('[data-browser-check]'),status=document.querySelector('[data-browser-status]');
    assert.equal(button.textContent,'Install browser');
    const first=button.onclick();assert.equal(status.dataset.state,'running');assert(button.disabled);
    finish();await first;assert.equal(status.dataset.state,'passed');assert.equal(button.textContent,'Check browser');
    fail=true;const second=button.onclick();finish();await second;
    assert.equal(status.dataset.state,'failed');assert(status.textContent.includes('Browser download failed'));
    assert.equal(document.querySelector('[data-setup-finish]').disabled,true,'browser testing does not bypass required account setup');
  }finally{setup.close();document.querySelector('.fabric-setup').close();}
});
