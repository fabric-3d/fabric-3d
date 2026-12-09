const test=require('node:test');
const assert=require('node:assert/strict');
const Choice=require('../ui/agent-choice.js');
const Agents=require('../ui/agents.js');

test('embedded cloud routing does not depend on a local CLI or expose an unusable Agents page',()=>{
  const context={status:{cloud_sessions:true,codex:true,claude:true}};
  assert.equal(Choice.availability(context).fabric_cloud,null);
  assert.match(Choice.availability(context).codex,/not connected/);
  const registry=Agents.registry({agents:[{id:'all',enabled:true,coordinator:true,name:'Fabric'},{id:'sculptor',enabled:true,role:'sculptor'}]});
  assert.equal(Agents.route('@sculptor build a cube',registry).handle,'sculptor');
  assert.equal(Agents.route('build a cube',registry).handle,'all');
  const error='Cloud access was rejected. Set an authorized access token in Settings.';
  assert.equal(Agents.route('hello',Agents.registry({agents:[],error})).error,error);
});

test('installed local agents are selectable alongside bundled cloud access',()=>{
 const context={status:{local_runtime:true,cloud_sessions:true,cloud_configured:true,cloud:{agents:true},codex:true,claude:true}};
 assert.equal(Choice.availability(context).codex,null);
 assert.equal(Choice.availability(context).claude,null);
 assert.equal(Choice.availability(context).fabric_cloud,null);
 assert.equal(Choice.requestFields({backend:'codex'}).agentBackend,'codex');
 assert.equal(Choice.requestFields({backend:'claude'}).agentBackend,'claude');
 context.status.claude=false;
 assert.match(Choice.availability(context).claude,/not installed/);
 assert(!Choice.entries({backend:'codex'},context).some(entry=>entry.label.startsWith('Claude')));
 context.status.cloud.agents=false;
 assert(!Choice.entries({backend:'codex'},context).some(entry=>entry.label==='Fabric Cloud'));
 assert(!Choice.entries({backend:'codex'},context).some(entry=>entry.disabled));
});


test('Gemini is selectable only with a connected local runtime and installed CLI',()=>{
 const context={status:{local_runtime:true,cloud_sessions:true,gemini:true,codex:false,claude:false,cloud:{agents:false}}};
 const choice={backend:'gemini',model:'gemini-test-model'};
 assert.equal(Choice.availability(context).gemini,null);
 const entries=Choice.entries(choice,context);
 assert(entries.some(entry=>entry.choice?.backend==='gemini'&&entry.choice.model==='gemini-test-model'));
 assert(!entries.some(entry=>/^(Codex|Claude)/.test(entry.label)));
 assert.equal(Choice.label(choice),'Gemini · gemini-test-model');
 assert.deepEqual(Choice.requestFields(choice),{agentBackend:'gemini',geminiModel:'gemini-test-model',codexModel:null,claudeModel:null,customProvider:null,localAgent:null,localModel:null,conversationEffort:null});
 const chat={};Choice.pin(chat,choice);
 assert.equal(Choice.effective(JSON.parse(JSON.stringify(chat)),{backend:'codex'}).backend,'gemini');
 assert.equal(Choice.effortFor('gemini','high'),null);
 assert.equal(Choice.effortEntries(choice).length,1);
 for(const status of [null,{local_runtime:true,gemini:false},{gemini:true},{local_runtime:false,cloud_sessions:true,gemini:true}]){
   assert(!Choice.entries(choice,{status}).some(entry=>entry.choice?.backend==='gemini'||entry.other==='gemini'));
   assert.match(Choice.unavailableReason(choice,{status}),/not available/);
 }
});


test('saved local profiles remain identified across rename, restart, disable and removal',()=>{
 const id='a'.repeat(32),context={status:{local_runtime:true,codex:false,claude:false,cloud:{agents:false}},localAgents:[{id,name:'My agent',model:'model-a',enabled:true,available:true}]};
 const choice={backend:'custom_local',provider:id,model:'model-b'};
 const chat={};Choice.pin(chat,choice);
 assert.equal(Choice.effective(JSON.parse(JSON.stringify(chat)),{backend:'codex'}).provider,id);
 assert.equal(Choice.label(choice,context),'My agent · model-b');
 assert.equal(Choice.unavailableReason(choice,context),'');
 assert(Choice.entries(choice,context).some(e=>e.choice?.provider===id&&e.choice.model==='model-b'));
 const fields=Choice.requestFields(choice);assert.equal(fields.agentBackend,'custom_local');assert.equal(fields.localAgent,id);assert.equal(fields.localModel,'model-b');assert.equal(fields.customProvider,null);
 context.localAgents[0].name='Renamed';assert.equal(Choice.label(choice,context),'Renamed · model-b');
 context.localAgents[0].enabled=false;assert.match(Choice.unavailableReason(choice,context),/unavailable/);assert(!Choice.entries(choice,context).some(e=>e.choice?.provider===id));
 context.localAgents=[];assert.match(Choice.unavailableReason(choice,context),/removed/);
});
