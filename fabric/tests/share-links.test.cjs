const test=require('node:test');
const assert=require('node:assert/strict');
const {parseHTML}=require('./dom/node_modules/linkedom');
const markdown=require('../ui/markdown.js');

test('share links get a small copy action without changing link navigation',()=>{
  const {document}=parseHTML('<html><body></body></html>');
  const url='https://share.example/s/'+'a'.repeat(32)+'/';
  const view=document.createElement('div');view.append(markdown.render(`[Open game](${url})`,document));
  assert.equal(view.querySelector('[data-external-href]').getAttribute('data-external-href'),url);
  const button=view.querySelector('[data-copy-link]');assert(button);assert.equal(button.getAttribute('data-copy-link'),url);
  assert.equal(button.textContent,'Copy link');assert.equal(button.getAttribute('aria-label'),'Copy share link');
  assert.equal(view.querySelectorAll('a[href]').length,0);
});

test('ordinary links and forged copy controls do not become share buttons',()=>{
  const {document}=parseHTML('<html><body></body></html>');
  const view=document.createElement('div');view.append(markdown.render('[Docs](https://example.com/docs) <button data-copy-link="https://evil.example">Copy</button>',document));
  assert.equal(view.querySelectorAll('[data-copy-link]').length,0);
});
