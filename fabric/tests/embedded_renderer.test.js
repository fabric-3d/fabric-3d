import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';

function verifyNativeLayout(platform) {
  const sent = [], properties = new Map();
  class Element {
    constructor() {
      this.children=[];this.dataset={};this.values=new Map();
      this.style={setProperty:(k,v)=>this.values.set(k,v),removeProperty:k=>this.values.delete(k)};
    }
    removeAttribute() {}
    append(node) {
      if(node.parentNode)node.parentNode.children.splice(node.parentNode.children.indexOf(node),1);
      this.children.push(node);node.parentNode=this;
    }
    before(node) {
      const parent=this.parentNode;parent.children.splice(parent.children.indexOf(this),0,node);node.parentNode=parent;
    }
    after(node) {
      const parent=this.parentNode;parent.children.splice(parent.children.indexOf(this)+1,0,node);node.parentNode=parent;
    }
    replaceWith(node) {
      if(node.parentNode)node.parentNode.children.splice(node.parentNode.children.indexOf(node),1);
      const parent=this.parentNode;parent.children.splice(parent.children.indexOf(this),1,node);node.parentNode=parent;this.parentNode=null;
    }
  }
  const shell=new Element(),scene=new Element(),stage=new Element(),chat=new Element(),status=new Element(),drawer=new Element();
  shell.append(scene);scene.append(stage);scene.append(chat);stage.append(status);scene.append(drawer);
  const header=new Element(),composer=new Element(),tools=new Element();chat.append(header);chat.append(composer);
  chat.querySelector=selector=>selector==='.chat-header'?header:selector==='.composer'?composer:null;
  const counter={textContent:''};
  const root=new Element();root.append(shell);
  root.style={setProperty(k,v){properties.set(k,v)}};
  root.querySelector=selector=>({'.shell':shell,'.chat':chat,'.viewport-status':status,'.window-tools':tools,
    '[data-activity-drawer]':drawer,'[data-viewport-triangles]':counter}[selector]??null);
  root.querySelectorAll=()=>[];
  // An absent native surface must not match an unrelated element.
  const query=root.querySelector;
  root.querySelector=selector=>selector==='[data-native-surface]'
    ?root.children.find(child=>'nativeSurface' in child.dataset)??null:query(selector);
  const transport={postMessage(raw){sent.push(JSON.parse(raw))}};
  const window={dispatchEvent(){},addEventListener(){}};
  if(platform==='WebKit')window.webkit={messageHandlers:{fabricInvoke:transport}};
  else window.chrome={webview:transport};
  const context={window,innerWidth:1920,innerHeight:1080,document:{documentElement:{style:{}},readyState:'complete',getElementById(){return root},addEventListener(){},
    createElement(){return new Element()},createComment(){return new Element()}},
    crypto:webcrypto,console,Event,btoa,atob,requestAnimationFrame(){}};
  vm.runInNewContext(fs.readFileSync(new URL('../ui/ipc-values.js', import.meta.url), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(new URL('../ui/native-bridge.js', import.meta.url), 'utf8'), context);
  window.__fabricSetMode(false, 1042);
  assert.equal(root.dataset.hostView, 'blender');
  assert.equal(root.style.height, '1042px');
  assert.equal(shell.inert, false);
  const host=root.querySelector('[data-native-surface]');
  assert.equal(chat.parentNode,host);
  assert.equal(status.parentNode,tools);
  assert.equal(drawer.parentNode,host);
  assert(sent.some(message => message.command === 'fabric_renderer_ready'));
  let conversations=0;window.__fabricConversationChanged=()=>conversations++;
  window.__fabricSetLayout({conversationNonce:'conversation-1',chat: {x: 1301.5, y: 283, w: 350.5, h: 758.5},
    viewport: {x: 10, bottom: 136, w: 1280}, counts: 'Scene · 0 triangles · 0 quads'});
  assert.equal(properties.get('--native-chat-x'), '1301.5px');
  assert.equal(properties.get('--native-chat-h'), '758.5px');
  assert.equal(counter.textContent, 'Scene · 0 triangles · 0 quads');
  assert.equal(conversations,1);
  window.__fabricSetLayout({conversationNonce:'conversation-1',chat:{x:1301.5,y:283,w:350.5,h:758.5}});
  assert.equal(conversations,1);
  assert.equal(chat.values.get('left'),'1301.5px');
  assert.equal(chat.values.get('width'),'350.5px');
  const readyBefore=sent.filter(message=>message.command==='fabric_renderer_ready').length;
  window.__fabricSetMode(false,900);
  assert.equal(sent.filter(message=>message.command==='fabric_renderer_ready').length,readyBefore,'resize must not restart the view');
  window.__fabricSetNativeChat({x:1300,y:300,w:350,h:600,right:2,bottom:1});
  assert.equal(chat.values.get('right'),'2px');
  assert.equal(chat.values.get('bottom'),'1px');
  assert.equal(chat.values.get('left'),'auto');
  window.__fabricSetLayout({chat:{x:0,y:0,w:10,h:10}});
  assert.equal(chat.values.get('width'),'350px','a stale timer update cannot override native draw bounds');
  window.__fabricSetMode(true, 1042);
  assert.equal(root.dataset.hostView, 'blender');
  assert.equal(chat.parentNode,host);
  assert.equal(status.parentNode,tools);
  assert.equal(drawer.parentNode,host);
  assert.equal(host.hidden,false);
  assert.equal(chat.values.get('width'),'350px');
  window.__fabricSetNativePopups([[10,20,30,40]]);
  assert(root.style.clipPath.includes('M10 20'),'native save dialogs remain visible through the shared surface');
  assert.equal(sent.filter(message => message.command === 'fabric_renderer_ready').length, readyBefore,
    'a legacy mode request must not restart the native view');
}

for (const platform of ['WebKit', 'WebView2']) {
  test(platform + ' native layout initializes once and ignores legacy Simple-view requests',
    () => verifyNativeLayout(platform));
}
