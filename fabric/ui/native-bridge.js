/* Native Fabric window transport. The original UI consumes its existing invoke/Channel API. */
(()=>{
 if(!window.webkit?.messageHandlers?.fabricInvoke)return;
 window.__fabricEmbedded=true;
 window.__fabricNativeOnly=true;
 window.__fabricUIOnly=false;
 const pending=new Map(),channels=new Map();
 const identity=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),value=>value.toString(16).padStart(2,'0')).join('');
 class Channel{
  constructor(callback){this.id=identity();this.onmessage=callback;channels.set(this.id,this)}
  toJSON(){return {__fabric_channel__:this.id}}
 }
 const invoke=(command,args={},options={})=>new Promise((resolve,reject)=>{
  const id=identity();
  // The native scene is already selected by sceneId. Never serialize scene
  // blobs here, including when an older caller still supplies those fields.
  if(command==='generate_scene'){
   const metadata={};
   for(const key of Object.keys(args))if(!['scene','native','glb','data','asset'].includes(key))metadata[key]=args[key];
   args=metadata;
  }
  pending.set(id,{resolve,reject});
  try{window.webkit.messageHandlers.fabricInvoke.postMessage(JSON.stringify({id,command,args:FabricIPC.encode(args),options:FabricIPC.encode(options)}));}
  catch(error){pending.delete(id);reject(error);}
 });
 window.__fabricDeliver=message=>{
  message=FabricIPC.decode(message);
  if(message.localAgentsChanged){window.__fabricLocalAgentsChanged?.(message.localAgentSelected);return;}
  if(message.conversationReloaded){window.__fabricConversationReloaded?.(message.conversationReloaded);return;}
  if(message.sceneError){window.__fabricSceneError?.(message.sceneError);return;}
  if(message.closeRequested){void window.__fabricPrepareClose?.();return;}
  if(message.closeFailed){window.__fabricCloseFailed?.(message.closeFailed);return;}
  if(message.accountRequested){window.FabricAccount?.open();return;}
  if(message.exampleRequested){if(window.FabricExamples)void window.FabricExamples.open(message.exampleRequested);else window.__fabricPendingExample=message.exampleRequested;return;}
  if(message.setupRequested){window.FabricSetup?.open();return;}
  if(message.retryAllowance){window.FabricAccount?.retry();return;}
  if(message.channel){
   channels.get(message.channel)?.onmessage?.(message.event);
   if(message.event?.kind==='cloud_questions_closed')channels.delete(message.channel);
   return;
  }
  const callback=pending.get(message.id);if(!callback)return;
  pending.delete(message.id);
  if(message.error){
   const value=message.error;
   const error=typeof value==='object'?Object.assign(new Error(value.message||'Cloud request failed'),value):new Error(String(value));
   callback.reject(error);
  }else callback.resolve(message.result);
 };
 window.__TAURI__={core:{invoke,Channel}};
 window.__fabricWriteClipboard=text=>invoke('clipboard_write_text',{text});
 // WKWebView's asynchronous browser clipboard can reject file-origin writes.
 // Use the native clipboard for copy buttons while retaining existing read APIs.
 try{
  if(navigator.clipboard)Object.defineProperty(navigator.clipboard,'writeText',{value:window.__fabricWriteClipboard,configurable:true});
  else Object.defineProperty(navigator,'clipboard',{value:{writeText:window.__fabricWriteClipboard},configurable:true});
 }catch{}
 let geometry=null,scheduled=false,lastState='',conversationNonce=null,conversationNames=null;
 let nativePopups=[],nativeChat=undefined,nativeActivity=undefined;
 function clipNativePopups(){
  // Convert the union into disjoint strips so cascading menus never XOR a
  // second hole back into visibility with the even-odd clipping rule.
  const rects=nativePopups;
  const xs=[...new Set(rects.flatMap(([x,,w])=>[x,x+w]))].sort((a,b)=>a-b);
  let path=`M0 0H${innerWidth}V${innerHeight}H0Z`;
  for(let i=1;i<xs.length;i++){
   const left=xs[i-1],right=xs[i];
   const spans=rects.filter(([x,,w])=>x<right&&x+w>left).map(([,y,,h])=>[y,y+h]).sort((a,b)=>a[0]-b[0]);
   const merged=[];
   for(const span of spans){const last=merged.at(-1);if(last&&span[0]<=last[1])last[1]=Math.max(last[1],span[1]);else merged.push([...span])}
   for(const [top,bottom] of merged)path+=`M${left} ${top}H${right}V${bottom}H${left}Z`;
  }
  const root=document.getElementById('fabric-review');
  if(root)root.style.clipPath=rects.length?`path(evenodd, "${path}")`:'';
  document.documentElement.style.clipPath='';
 }
 window.__fabricSetNativePopups=rects=>{nativePopups=rects;clipNativePopups();reportRegions()};
 const homes=new Map();
 function sharedSurface(root,simple){
  let host=root.querySelector('[data-native-surface]');
  if(!host){host=document.createElement('div');host.dataset.nativeSurface='';root.append(host)}
  for(const selector of ['.chat','.viewport-status','[data-activity-drawer]','[data-review-stack]','[data-history-panel]']){
   const element=root.querySelector(selector);if(!element)continue;
   if(!simple){
    if(!homes.has(element)){
     const home=document.createComment('shared '+selector);
     element.before(home);homes.set(element,home);
    }
    const destination=selector==='.viewport-status'?root.querySelector('.window-tools'):host;
    if(element.parentNode!==destination){
      destination.append(element);
    }
   }else if(homes.has(element)){
    const home=homes.get(element);home.replaceWith(element);homes.delete(element);
    if(selector==='.chat')for(const name of ['left','top','right','bottom','width','height'])element.style.removeProperty(name);
   }
  }
  host.hidden=simple;
 }
 function rendererState(root){
  const snapshot=selector=>{
   const element=root.querySelector(selector);if(!element)return null;
   const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
   return {x:rect.x,y:rect.y,w:rect.width,h:rect.height,visibility:style.visibility,display:style.display,hidden:element.hidden};
  };
  return {mode:root.dataset.hostView,chatContext:root.dataset.nativeChat,viewport:[innerWidth,innerHeight],
   chat:snapshot('.chat'),composer:snapshot('.composer'),titlebar:snapshot('.titlebar'),fileMenu:snapshot('[data-app-menu]'),cloud:snapshot('[data-cloud-connection]'),activity:snapshot('[data-activity-drawer]'),properties:snapshot('.native-properties-controls'),themeStyle:{scheme:getComputedStyle(document.documentElement).colorScheme,paper:window.__fabricTheme?.paper,background:getComputedStyle(root.querySelector('.chat')).backgroundColor},conversationIds:[...new Set([...root.querySelectorAll('[data-conversation-scene]')].map(item=>item.dataset.conversationScene))],nativeLayout:geometry,nativePopups,clip:root.style.clipPath};
 }
 function reportRegions(){
  if(scheduled)return;scheduled=true;
  requestAnimationFrame(()=>{
   scheduled=false;const root=document.getElementById('fabric-review');if(!root)return;
   const simple=root.dataset.hostView!=='blender';
   const modal=!!document.querySelector('dialog[open]');
   const selectors=['.titlebar'];
   if(!simple){
    if(root.dataset.nativeChat!=='hidden')selectors.push('.chat');
    selectors.push('[data-viewport-triangles]','[data-step-history]','[data-activity-drawer]','[data-viewport-activity]','[data-draft-toggle]','[data-follow-agent]','[data-review-photos]','[data-review-components]','[data-app-menu]','[data-history-panel]','[role=listbox]','[role=menu]','dialog[open]');
   }
   const regions=selectors.flatMap(selector=>[...root.querySelectorAll(selector)]).filter(element=>!element.hidden&&getComputedStyle(element).visibility!=='hidden').map(element=>{
    const rect=element.getBoundingClientRect();return [rect.left,rect.top,rect.width,rect.height];
   }).filter(rect=>rect[2]>0&&rect[3]>0);
   window.webkit.messageHandlers.fabricInvoke.postMessage(JSON.stringify({id:identity(),command:'fabric_ui_regions',args:{regions,modal}}));
   const controls=[...root.querySelectorAll('.titlebar button')].map(button=>{const rect=button.getBoundingClientRect();return [rect.left,rect.right]});
   window.webkit.messageHandlers.fabricInvoke.postMessage(JSON.stringify({id:identity(),command:'fabric_titlebar_hits',args:{controls}}));
   const state=rendererState(root),encoded=JSON.stringify(state);
   if(encoded!==lastState){lastState=encoded;invoke('fabric_renderer_state',state).catch(console.error)}
  });
 }
 window.__fabricSetNativeChat=(chat,activity)=>{
  nativeChat=chat;nativeActivity=activity;
  if(geometry)window.__fabricSetLayout(geometry);
 };
 window.__fabricSetLayout=layout=>{
  if(nativeChat!==undefined)layout={...layout,chat:nativeChat};
  if(nativeActivity!==undefined)layout={...layout,activity:nativeActivity};
  geometry=layout;
  if(layout.conversations){
   const names=JSON.stringify(layout.conversations);
   if(names!==conversationNames){conversationNames=names;window.__fabricConversationsChanged?.()}
  }
  if(layout.sceneId){window.__fabricSceneId=layout.sceneId;window.FabricCloudQuestions?.select(layout.sceneId);}
  if(layout.theme){window.__fabricTheme=layout.theme;window.__fabricHostTheme?.(layout.theme);}
  if(layout.conversationNonce&&layout.conversationNonce!==conversationNonce){
   conversationNonce=layout.conversationNonce;window.__fabricConversationChanged?.();
  }
  const root=document.getElementById('fabric-review');if(!root)return;
  let cursor=root.querySelector('[data-native-agent-cursor]');
  const visual=layout.agentCursor;
  if(visual?.screen&&root.dataset.hostView==='blender'&&visual.active&&!visual.question){
   if(!cursor){cursor=document.createElement('div');cursor.dataset.nativeAgentCursor='';cursor.className='native-agent-cursor';cursor.textContent='Fabric';root.append(cursor)}
   cursor.hidden=false;cursor.style.left=visual.screen.x+'px';cursor.style.top=visual.screen.y+'px';
  }else if(cursor)cursor.hidden=true;
  const saved=root.querySelector('[data-autosave-status]');
  if(saved&&layout.autosave){
   const state=layout.autosave;
   if(state.error&&window.__fabricClosing)window.__fabricCloseFailed?.(state.error);
   saved.textContent=state.state==='saving'?'Saving…':state.state==='error'?'Save failed · retrying':state.state==='pending'?'Unsaved changes':state.saved_at?'Saved '+new Date(state.saved_at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'Autosave on';
   saved.title=state.error||'Scene recovery checkpoints';saved.dataset.state=state.state;
  }
  root.dataset.nativeChat=layout.chat?'visible':'hidden';
  root.dataset.nativeActivity=layout.activity?'visible':'hidden';
  for(const [name,value] of Object.entries(layout.activity??{}))root.style.setProperty('--native-activity-'+name,value+'px');
  if(layout.chat){
   for(const [name,value] of Object.entries(layout.chat))root.style.setProperty('--native-chat-'+name,value+'px');
   if(root.dataset.hostView==='blender'){
    const chat=root.querySelector('.chat');
    const anchored=layout.chat.right!==undefined;
    chat.style.setProperty('left',anchored?'auto':layout.chat.x+'px');
    chat.style.setProperty('top',anchored?'auto':layout.chat.y+'px');
    if(anchored){chat.style.setProperty('right',layout.chat.right+'px');chat.style.setProperty('bottom',layout.chat.bottom+'px');}
    for(const [name,key] of [['width','w'],['height','h']])chat.style.setProperty(name,layout.chat[key]+'px');
   }
  }
  for(const [name,value] of Object.entries(layout.viewport??{}))root.style.setProperty('--native-view-'+name,value+'px');
  if(root.dataset.hostView==='blender'&&layout.counts){const counter=root.querySelector('[data-viewport-triangles]');if(counter&&counter.textContent!==layout.counts)counter.textContent=layout.counts;}
  reportRegions();
 };
 window.addEventListener('resize',()=>{clipNativePopups();reportRegions()});
 document.fonts?.ready.then(reportRegions);
 document.addEventListener('DOMContentLoaded',()=>{
  const root=document.getElementById('fabric-review');
  const resize=new ResizeObserver(reportRegions);
  for(const selector of ['.titlebar','.window-tools','.workspace-view-toggle','.viewport-status','[data-activity-drawer]','[data-review-stack]']){const node=root.querySelector(selector);if(node)resize.observe(node)}
  new MutationObserver(reportRegions).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','open','aria-expanded']});
  document.addEventListener('click',reportRegions);
 });
 let nativeModeInitialized=false;
 window.__fabricSetMode=(simple,height)=>{
  simple=false;
  const apply=()=>{
   const root=document.getElementById('fabric-review');if(!root)return;
   const mode='blender',changed=!nativeModeInitialized||root.dataset.hostView!==mode;
   nativeModeInitialized=true;
   root.style.height=height+'px';root.dataset.hostView=mode;
   if(changed)sharedSurface(root,simple);
   clipNativePopups();
   if(geometry)window.__fabricSetLayout(geometry);
   root.querySelectorAll('[data-workspace-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.workspaceView===(simple?'simple':'blender'))));
   const controls=[...root.querySelectorAll('.titlebar button')].map(button=>{const rect=button.getBoundingClientRect();return [rect.left,rect.right]});
   window.webkit.messageHandlers.fabricInvoke.postMessage(JSON.stringify({id:identity(),command:'fabric_titlebar_hits',args:{controls}}));
   const shell=root.querySelector('.shell');shell.inert=false;shell.removeAttribute('aria-hidden');
   if(changed)window.__fabricModeChanged?.(simple);
   // The first native layout can arrive before this document has loaded.
   // Request it again after the mode's DOM is ready, including on reload.
   if(changed)invoke('fabric_renderer_ready').catch(console.error);
   reportRegions();
   if(simple&&changed)window.dispatchEvent(new Event('focus'));
  };
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',apply,{once:true});else apply();
 };
 window.addEventListener('error',event=>{
  invoke('fabric_renderer_error',{message:event.message,source:event.filename,line:event.lineno}).catch(()=>{});
 });
})();
