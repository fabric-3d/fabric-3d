"""Real WKWebView guest/account/privacy/billing/402 flow with a local server."""
import ctypes,json,os
from pathlib import Path
import sys,threading,time,traceback,subprocess
from unittest.mock import patch
import bpy,fabric_ui
from fabric_ui import account_browser,account_preferences,account_services,cloud_auth,cloud_connection,wk_bridge
sys.path.insert(0,str(Path(__file__).parent))
from account_fixture import Accounts
assert os.environ.get('BLENDER_USER_CONFIG'),'Use an isolated profile.'
server=Accounts();cloud_auth._SESSIONS[server.url]=cloud_auth.Session(server.url,server.store)
cloud_connection.configure(server.url);cloud_connection.find_cli=lambda name:None
wk_bridge.PORT=0;opened=[];account_browser.webbrowser.open=lambda url:opened.append(url) or True
fabric_ui.STORE.mkdir(parents=True,exist_ok=True)
(fabric_ui.STORE/'preferences.json').write_text(json.dumps({'cloud_url':server.url,'view_mode':'SIMPLE'}))
result=Path(os.environ['FABRIC_UI_RESULT'])
objc=ctypes.CDLL('/usr/lib/libobjc.A.dylib');objc.objc_getClass.restype=ctypes.c_void_p;objc.objc_getClass.argtypes=[ctypes.c_char_p]
objc.sel_registerName.restype=ctypes.c_void_p;objc.sel_registerName.argtypes=[ctypes.c_char_p]
def send(target,selector,*args,returns=ctypes.c_void_p):
 return ctypes.CFUNCTYPE(returns,ctypes.c_void_p,ctypes.c_void_p,*[ctypes.c_void_p for _ in args])(('objc_msgSend',objc))(target,objc.sel_registerName(selector.encode()),*args)
def klass(name):return objc.objc_getClass(name.encode())
def capture_preferences(path):
 preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
 with bpy.context.temp_override(window=preferences):bpy.ops.wm.redraw_timer(type='DRAW_WIN_SWAP',iterations=1)
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 main=wk_bridge.window_state()['window']
 number=next(send(window,'windowNumber',returns=ctypes.c_long)
  for i in range(send(windows,'count',returns=ctypes.c_ulong))
  for window in [send(windows,'objectAtIndex:',i)]
  if send(window,'isKindOfClass:',klass('BlenderWindow'),returns=ctypes.c_bool)
  and send(window,'windowNumber',returns=ctypes.c_long)!=main)
 subprocess.run(['/usr/sbin/screencapture','-x','-l',str(number),str(path)],capture_output=True,check=True)
def evaluate(script):
 windows=send(send(klass('NSApplication'),'sharedApplication'),'windows')
 window=next(send(windows,'objectAtIndex:',i) for i in range(send(windows,'count',returns=ctypes.c_ulong)) if send(send(windows,'objectAtIndex:',i),'windowNumber',returns=ctypes.c_long)==wk_bridge.window_state()['window'])
 views=send(send(window,'contentView'),'subviews')
 web=next(send(views,'objectAtIndex:',i) for i in range(send(views,'count',returns=ctypes.c_ulong)) if send(send(views,'objectAtIndex:',i),'isKindOfClass:',klass('WKWebView'),returns=ctypes.c_bool))
 code=send(klass('NSString'),'stringWithUTF8String:',ctypes.cast(ctypes.c_char_p(script.encode()),ctypes.c_void_p))
 send(web,'evaluateJavaScript:completionHandler:',code,None,returns=None)
def stats():
 evaluate("window.__TAURI__.core.invoke('feedback_append',{entry:{test:'accounts',open:document.querySelector('.fabric-account')?.open,text:document.querySelector('.fabric-account')?.innerText,training:document.querySelector('[data-account-training]')?.checked,retry:!document.querySelector('[data-account-retry]')?.hidden,draft:document.querySelector('.composer textarea')?.value,chat:document.querySelector('.transcript')?.innerText,ready:!document.getElementById('fabric-splash')||document.getElementById('fabric-splash').hasAttribute('data-done'),googleButton:document.querySelector('[data-account-google] img')?.complete&&document.querySelector('[data-account-google] img')?.naturalWidth===360,tokenField:!!document.querySelector('[data-fabric-server-token]'),legacyToken:localStorage.getItem('fabric-server-token')}})")
 path=fabric_ui.STORE/'feedback.jsonl'
 if path.exists():
  for line in reversed(path.read_text().splitlines()):
   value=json.loads(line)['entry']
   if value.get('test')=='accounts':return value
 return {}
started=time.monotonic();phase=0;checks=[];last={};scene=None;identity=None;device=None;wait=0
email_test=os.environ.get('FABRIC_TEST_EMAIL')=='1'
identity_patch=None
def finish(passed,error=None):
 result.write_text(json.dumps({'passed':passed,'checks':checks,'error':error,'stats':last,'session_requests':server.session_requests},indent=2))
 bpy.app.timers.register(lambda:bpy.ops.wm.quit_blender() and None,first_interval=.5)
def tick():
 global phase,last,scene,identity,device,wait,identity_patch
 try:
  if time.monotonic()-started>100:raise TimeoutError('Phase '+str(phase)+' '+str(last))
  if not wk_bridge.READY:return .2
  last=stats()
  if phase==0:
   if not last.get('ready') or not last.get('open') or 'Continue as guest' not in last.get('text',''):return .2
   assert not last['tokenField'] and not last['legacyToken']
   assert last.get('googleButton'),'Official Google button artwork did not load'
   assert 'Continue with email' not in last.get('text','')
   checks.append('Minimal welcome offers Google and guest without a token field')
   evaluate("(()=>{const ring=document.querySelector('[data-allowance-ring]');ring.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));window.__TAURI__.core.invoke('feedback_append',{entry:{test:'usage-ring',fraction:ring.style.getPropertyValue('--allowance'),label:ring.getAttribute('aria-label'),adjacent:ring.nextElementSibling.textContent==='Account',tooltip:document.querySelector('.allowance-tip:not([hidden])')?.textContent}})})()")
   device=server.store.read()['device_id']
   evaluate("document.querySelector('[data-account-guest]').click()");phase=1
  elif phase==1:
   if last.get('open'):return .2
   ring=next(json.loads(line)['entry'] for line in reversed((fabric_ui.STORE/'feedback.jsonl').read_text().splitlines()) if json.loads(line)['entry'].get('test')=='usage-ring')
   assert float(ring['fraction'])==.4 and ring['adjacent'] and '2 hours left this week' in ring['label'],ring
   assert '17 included Fabric hours remaining' in ring.get('tooltip','') and '0 purchased credits' in ring['tooltip'],ring
   checks.append('Usage circle beside Account displays the server allowance, with remaining hours and credits on hover')
   scene=bpy.context.scene;fabric_ui.new_conversation(scene);identity=scene['fabric_simple_id']
   scene.objects['Cube'].location.x=7
   fabric_ui.append_message('You','ACCOUNT_SCENE_PRESERVATION_MARKER');fabric_ui.persist()
   from fabric_ui import view_host
   view_host.publish_conversation()
   evaluate("window.FabricAccount.open()");phase=2
  elif phase==2:
   if 'ACCOUNT_SCENE_PRESERVATION_MARKER' not in last.get('chat',''):return .2
   state=account_services.status()
   if not state.get('me') or len(bpy.context.window_manager.windows)!=2:return .2
   assert bpy.context.preferences.active_section=='ACCOUNT'
   assert bpy.types.FABRIC_PT_account.bl_context=='account'
   assert account_preferences.BRAND_PREVIEWS is not None
   assert account_preferences.BRAND_PREVIEWS['google'].icon_id>0
   assert '$50/month' in str(account_preferences.plan_items(None,None))
   assert account_services.status()['me']['privacy']['training_enabled'] is False
   assert not account_preferences.FABRIC_PT_account_privacy.poll(None)
   assert not account_preferences.FABRIC_PT_account_usage.poll(None)
   preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
   capture_preferences(result.with_name(result.stem+'-signed-out.png'))
   checks.append('Signed-out Account shows the centered Google action and hides billing, privacy and usage controls')
   if email_test:
    bpy.ops.fabric.account_action(command='email')
    for area in preferences.screen.areas:area.tag_redraw()
    assert not opened and account_preferences.EMAIL_MODE=='signin'
    wait=time.monotonic();phase=2.1
   else:bpy.ops.fabric.account_action(command='google');phase=3
  elif phase==2.1:
   if time.monotonic()-wait<.5:return .2
   preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
   cfg=fabric_ui.settings();cfg.account_email='member@example.test';cfg.account_password='FABRIC_PASSWORD_MEMORY_ONLY_47689'
   assert cfg.account_password and cfg.get('account_password') is None
   assert cfg.bl_rna.properties['account_password'].subtype=='PASSWORD'
   fabric_ui.save_preferences()
   saved=result.with_name(result.stem+'-no-credentials.blend')
   bpy.ops.wm.save_as_mainfile(filepath=str(saved),compress=False)
   assert b'FABRIC_PASSWORD_MEMORY_ONLY_47689' not in saved.read_bytes()
   assert 'FABRIC_PASSWORD_MEMORY_ONLY_47689' not in (fabric_ui.STORE/'preferences.json').read_text()
   preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
   capture_preferences(result.with_name(result.stem+'-email.png'))
   identity_patch=patch.object(account_browser.Flow,'identity_request',side_effect=ValueError('Invalid email or password.'));identity_patch.start()
   bpy.ops.fabric.account_action(command='email_signin');wait=time.monotonic();phase=2.2
  elif phase==2.2:
   if account_preferences.BUSY or 'Invalid email' not in account_preferences.MESSAGE or time.monotonic()-wait<.5:return .2
   assert not fabric_ui.settings().account_password and not opened
   identity_patch.stop()
   preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
   capture_preferences(result.with_name(result.stem+'-email-error.png'))
   def password_identity(flow,route,body,**kwargs):
    assert route=='/token?grant_type=password' and body=={'email':'member@example.test','password':'fixture-native-password'}
    return {'access_token':'verified-identity-token-fixture-long-enough'}
   identity_patch=patch.object(account_browser.Flow,'identity_request',password_identity);identity_patch.start()
   fabric_ui.settings().account_password='fixture-native-password'
   bpy.ops.fabric.account_action(command='email_signin');phase=4
   checks.append('Email form stays in Account, clears submitted passwords and saves no password in preferences or blend files')
  elif phase==3:
   values=list(account_browser.FLOWS.values())
   if not values:return .2
   flow=values[-1];assert 'code_challenge=' in opened[-1]
   flow.identity='verified-identity-token-fixture-long-enough'
   threading.Thread(target=flow.finish,daemon=True).start();phase=4
  elif phase==4:
   if (account_services.status().get('me') or {}).get('guest',True):return .3
   if email_test:
    assert not opened and not fabric_ui.settings().account_password
    identity_patch.stop();identity_patch=None
   assert bpy.context.scene==scene and scene['fabric_simple_id']==identity and scene.objects['Cube'].location.x==7
   assert server.store.read()['device_id']==device and server.enrollments==1
   checks.append('Browser sign-in links the guest and preserves the active native scene, transcript and allowance')
   assert account_preferences.FABRIC_PT_account_privacy.poll(None)
   assert account_preferences.FABRIC_PT_account_usage.poll(None)
   account=account_services.status()
   assert account_preferences.current_tier(account)=='Free'
   assert account_preferences.can_upgrade(account,'starter')
   paid={**account,'me':{**account['me'],'usage':{**account['me']['usage'],'plan':'starter'}}}
   assert account_preferences.current_tier(paid)=='Starter · $50/month'
   assert not account_preferences.can_upgrade(paid,'starter')
   assert account_preferences.can_upgrade(paid,'pro')
   assert not account_preferences.can_upgrade(account,'unavailable')
   assert account_preferences.current_tier({'me':{'guest':False,'usage':{}}})=='Unavailable'
   checks.append('Current tier comes from the server independently of Upgrade to; the current plan cannot be purchased again')
   preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
   capture_preferences(result.with_name(result.stem+'-current-tier.png'))
   fabric_ui.settings().account_training=True;phase=5
  elif phase==5:
   if not server.training or account_preferences.BUSY:return .2
   evaluate('window.FabricAccount.refresh().then(()=>window.FabricAccount.message('+json.dumps(identity)+",'user','New consented local text',Date.now(),'new-message'))")
   phase=6
  elif phase==6:
   if not server.messages:return .2
   assert 'ACCOUNT_SCENE_PRESERVATION_MARKER' not in str(server.messages)
   checks.append('Native privacy checkbox shares new text only and never backfills the existing transcript')
   fabric_ui.settings().account_pack='small';bpy.ops.fabric.account_action(command='credits');phase=7
  elif phase==7:
   if not server.checkout or account_preferences.BUSY:return .2
   assert opened[-1].startswith('https://checkout.stripe.com/')
   assert account_services.status()['me']['usage']['purchased_credits']==0
   checks.append('Checkout opens in the system browser without granting credits from the redirect')
   fabric_ui.settings().account_checkout_display='qr';bpy.ops.fabric.account_action(command='credits');phase=7.1
  elif phase==7.1:
   if account_preferences.BUSY or account_preferences.PREVIEWS is None:return .2
   assert server.checkout[0]['request_id']==server.checkout[1]['request_id']
   assert account_preferences.current_qr(fabric_ui.settings(),account_services.status()['me'])
   assert not hasattr(bpy.types,'FABRIC_OT_checkout_qr'),'Payment QR still uses a popup operator'
   wait=time.monotonic();phase=7.2
  elif phase==7.2:
   if time.monotonic()-wait<.5:return .2
   preferences=next(window for window in bpy.context.window_manager.windows if any(area.type=='PREFERENCES' for area in window.screen.areas))
   with bpy.context.temp_override(window=preferences):
    capture_preferences(result.with_suffix('.png'))
    bpy.ops.wm.window_close()
   checks.append('Scan to pay appears inline in Account settings without a popup or another purchase')
   server.exhausted=True
   evaluate("const input=document.querySelector('.composer textarea');input.value='@all PRESERVED_ALLOWANCE_REQUEST';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer').requestSubmit()")
   phase=8
  elif phase==8:
   if server.session_requests<1 or not account_services.RETRY_AVAILABLE or len(bpy.context.window_manager.windows)!=2 or 'PRESERVED_ALLOWANCE_REQUEST' not in last.get('draft',''):return .2
   assert server.session_requests==1 and 'PRESERVED_ALLOWANCE_REQUEST' in last['draft']
   assert bpy.context.preferences.active_section=='ACCOUNT'
   server.exhausted=False;bpy.ops.fabric.account_action(command='refresh');wait=time.monotonic();phase=9
  elif phase==9:
   if time.monotonic()-wait<2:return .2
   assert server.session_requests==1,'Refreshing entitlement automatically retried generation'
   bpy.ops.fabric.account_action(command='retry');phase=10
  elif phase==10:
   if server.session_requests<2 or not account_services.RETRY_AVAILABLE:return .2
   assert server.session_requests==2
   checks.append('HTTP 402 opens Settings and preserves the prompt; only explicit Retry sends one new request')
   bpy.ops.fabric.account_action(command='delete');phase=11
  elif phase==11:
   if not server.deletions or account_preferences.BUSY:return .2
   assert server.deletions==1 and scene.objects['Cube'].location.x==7 and scene['fabric_simple_id']==identity
   checks.append('Confirmed cloud-data deletion leaves the local scene and conversation intact')
   me=account_services.status()['me']
   account_preferences.track_balance(me)
   account_preferences.track_balance({**me,'usage':{**me['usage'],'purchased_credits':50}})
   assert account_preferences.PURCHASE is None and account_preferences.QR is None
   checks.append('Verified purchased credits finish the old checkout so another purchase can begin')
   finish(True);return None
  return .2
 except Exception:
  traceback.print_exc();finish(False,traceback.format_exc());return None
bpy.app.timers.register(tick,first_interval=.5)
