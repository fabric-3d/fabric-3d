// Shared scene history and concise commands typed into the composer.
(root=>{
  function snapshot(target){
    return {asset:target.asset,pose:target.pose,selection:target.selection,regionSelection:target.regionSelection,
      tools:target.tools,title:target.title,animationClip:target.animationClip,view:target.view,
      deletedObjects:target.deletedObjects??[],hiddenObjects:target.hiddenObjects??[]};
  }
  function same(a,b){
    return a.asset===b.asset&&a.pose===b.pose&&a.tools===b.tools;
  }
  // Every saved scene is a restore point with an id and a name: `point` says
  // what was done next ("Rebuilt part of the shape"), by whom and in which
  // request. Agents go back by that id, never by counting steps (an agent's
  // "undo 1 step" of a repaint once removed the whole character: the one
  // saved step was the empty scene from before she was made).
  // How many steps each way keep their scene in memory. Older ones keep it in
  // the project's history on disk (history.rs) when the app can store it
  // (`api.store`); without that, the history keeps this many steps as before.
  const IN_MEMORY=16;
  // The key each scene is kept under on disk (stored, or loaded from there): a scene crossed again
  // is never kept twice. Scenes being kept, and the one queue they are kept by: each keep is a
  // Blender job (history.rs capture_scene), so they run one at a time, never one per step at once.
  let keys=new WeakMap(),keeping=new WeakMap(),queue=Promise.resolve();
  function keep(target,asset){
    if(keys.has(asset))return Promise.resolve(keys.get(asset));
    if(keeping.has(asset))return keeping.get(asset);
    const job=queue.then(()=>api.store?.(target,asset)).then(key=>{
      if(typeof key==='string'&&key)keys.set(asset,key);
      return typeof key==='string'&&key?key:null;
    },()=>null).finally(()=>keeping.delete(asset));
    queue=job.catch(()=>{});
    keeping.set(asset,job);
    return job;
  }
  function prune(target,key){
    const list=target[key]??[];
    // Branches keep no scene in memory when they can be kept on disk.
    const old=key==='offline'?(api.store?list:[]):list.slice(0,-IN_MEMORY);
    if(!old.length)return;
    if(!api.store){if(key!=='offline')target[key]=list.slice(-IN_MEMORY);return}
    for(const entry of old){
      if(!entry.asset)continue;
      // Already on disk (kept before, or loaded from there): it leaves memory now, no new keep.
      const known=entry.stored||keys.get(entry.asset);
      if(known){entry.summary??=sceneSummary(entry.asset);entry.stored=known;entry.asset=null;continue}
      if(entry.storing)continue;
      entry.summary=sceneSummary(entry.asset);
      entry.storing=true;
      const asset=entry.asset;
      keep(target,asset).then(key=>{
        // Kept on disk: the scene leaves memory and comes back when the step is crossed.
        if(key&&entry.asset===asset){entry.stored=key;entry.asset=null}
      }).finally(()=>{delete entry.storing});
    }
  }
  // The step a move of `steps` lands on, when it holds its scene on disk. Only the destination is
  // loaded: the steps crossed on the way keep their keys and load when they are landed on.
  function missing(target,action,steps){
    const list=target[action==='undo'?'undo':'redo']??[];
    const entry=steps>0?list.at(-steps):null;
    return entry&&entry.stored&&!entry.asset?[entry]:[];
  }
  // Brings the destination's scene back (api.load) before restore() lands on it: opened from the
  // scene on screen (`base`), so a version kept as a tree (history.rs) applies only what differs.
  async function hydrate(target,action,steps){
    for(const entry of missing(target,action,steps))await load(target,entry);
  }
  async function load(target,entry){
    const asset=await api.load(target,entry.stored,target.asset);
    if(!asset)throw new Error('A saved step of this scene could not be read from its history.');
    if(typeof asset==='object')keys.set(asset,entry.stored);
    entry.asset=asset;
    return asset;
  }

  // ---- The history as a tree (Git-like) ------------------------------------------------------
  // Every saved scene is a node; each step (`point`) names the node it was made on (`parent`).
  // The line on screen is the undo list, the scene and the redo list; every other node is kept in
  // `target.offline` (a branch: what a new edit after an undo would have thrown away). Checking out
  // any node rebuilds the line through it; nothing is ever discarded. Old linear histories have no
  // parents: their order is the line (one branch).
  const ROOT='root';
  // The scene fields of an entry, without its step.
  function sceneOf(entry){
    const {point,storing,...scene}=entry??{};
    return scene;
  }
  function currentScene(target){
    const kept=target.asset&&typeof target.asset==='object'?keys.get(target.asset):undefined;
    return {...snapshot(target),...(kept?{stored:kept,summary:sceneSummary(target.asset)}:{})};
  }
  let legacyIds=0;
  const pointOf=entry=>{
    if(!entry.point||typeof entry.point!=='object')entry.point={label:'Changed the scene'};
    if(!entry.point.id)entry.point.id='x'+(++legacyIds)+'-'+Math.random().toString(36).slice(2,8);
    return entry.point;
  };
  // The line root -> tip: [{id, parent, point, scene, where}], and where the scene on screen is.
  function line(target){
    const undo=target.undo??[],redo=target.redo??[];
    const nodes=[];
    const rootId=undo.length?pointOf(undo[0]).parent??ROOT:redo.length?pointOf(redo.at(-1)).parent??ROOT:target.historyRoot??ROOT;
    nodes.push({id:rootId,parent:null,point:null,scene:undo.length?sceneOf(undo[0]):currentScene(target),where:undo.length?'undo':'current'});
    for(let i=0;i<undo.length;i++){
      const point=pointOf(undo[i]);
      point.parent??=nodes.at(-1).id;
      nodes.push({id:point.id,parent:nodes.at(-1).id,point,scene:i+1<undo.length?sceneOf(undo[i+1]):currentScene(target),where:i+1<undo.length?'undo':'current'});
    }
    const head=nodes.length-1;
    for(let i=redo.length-1;i>=0;i--){
      const point=pointOf(redo[i]);
      point.parent??=nodes.at(-1).id;
      nodes.push({id:point.id,parent:nodes.at(-1).id,point,scene:sceneOf(redo[i]),where:'redo'});
    }
    return {nodes,head};
  }
  // Every node: the line's and the branches'. Returns {nodes: Map id -> node, line, head}.
  function graph(target){
    const {nodes:onLine,head}=line(target);
    const nodes=new Map(onLine.map(node=>[node.id,node]));
    for(const entry of target.offline??[]){
      const point=pointOf(entry);
      if(nodes.has(point.id))continue;
      nodes.set(point.id,{id:point.id,parent:point.parent??ROOT,point,scene:sceneOf(entry),where:'offline'});
    }
    return {nodes,line:onLine,head,headId:onLine[head].id};
  }
  function childrenOf(nodes){
    const children=new Map();
    for(const node of nodes.values()){
      if(node.parent===null||!nodes.has(node.parent))continue;
      if(!children.has(node.parent))children.set(node.parent,[]);
      children.get(node.parent).push(node);
    }
    return children;
  }
  // The future a checkout of `id` keeps: the child on the current line when there is one, else
  // the newest.
  function futureOf(nodes,id,onLine){
    const children=childrenOf(nodes),future=[],seen=new Set([id]);
    for(let at=id;;){
      const options=(children.get(at)??[]).filter(node=>!seen.has(node.id));
      if(!options.length)return future;
      const next=options.find(node=>onLine.has(node.id))??options.reduce((a,b)=>(b.point?.at??0)>(a.point?.at??0)?b:a);
      future.push(next);seen.add(next.id);at=next.id;
    }
  }
  function pathTo(nodes,id){
    const path=[];
    for(let at=nodes.get(id),guard=0;at&&guard<=nodes.size;at=at.parent===null?null:nodes.get(at.parent),guard++)path.unshift(at);
    return path;
  }
  // The node a checkout of `id` lands on needs its scene in memory: the entry to load, or null.
  function checkoutMissing(target,id){
    const node=graph(target).nodes.get(id);
    return node&&node.scene.stored&&!node.scene.asset?node:null;
  }
  // Returns the node's scene (loaded, or the one in memory), for checkout(target, id, scene): a
  // keep finishing meanwhile may take it out of its entry.
  async function hydrateNode(target,id){
    const node=checkoutMissing(target,id);
    if(!node)return graph(target).nodes.get(id)?.scene.asset;
    const asset=await api.load(target,node.scene.stored,target.asset);
    if(!asset)throw new Error('A saved step of this scene could not be read from its history.');
    if(typeof asset==='object')keys.set(asset,node.scene.stored);
    // The entry that holds it learns its scene (the node's scene is a copy of the entry's fields).
    const holder=[...(target.undo??[]),...(target.redo??[]),...(target.offline??[])].find(entry=>entry.stored===node.scene.stored&&!entry.asset);
    if(holder)holder.asset=asset;
    return asset;
  }
  // Moves the scene on screen to node `id`, anywhere in the tree: the line becomes root -> id ->
  // its future; everything else stays, as branches. Returns false when there is no such node, or
  // its scene must be loaded first (hydrateNode).
  function checkout(target,id,loaded=null){
    const {nodes,line:old,headId}=graph(target);
    const node=nodes.get(id);
    if(node&&loaded&&typeof loaded==='object'&&node.scene.stored&&!node.scene.asset&&(keys.get(loaded)??node.scene.stored)===node.scene.stored){
      keys.set(loaded,node.scene.stored);
      node.scene={...node.scene,asset:loaded};
    }
    if(!node||node.scene.stored&&!node.scene.asset)return false;
    if(id===headId)return true;
    const onLine=new Set(old.map(item=>item.id));
    const path=pathTo(nodes,id),future=futureOf(nodes,id,onLine);
    // A node cut off from the root (a damaged history) is never checked out: its root would be lost.
    if(path[0].point)return false;
    const kept=new Set([...path,...future].map(item=>item.id));
    // The scene on screen keeps its key when it has one: it becomes a node like any other.
    const entry=(item,point)=>({...item.scene,...(point?{point}:{})});
    target.undo=path.slice(0,-1).map((item,index)=>entry(item,path[index+1].point));
    target.redo=future.slice().reverse().map(item=>entry(item,item.point));
    target.offline=[...nodes.values()].filter(item=>!kept.has(item.id)&&item.point).map(item=>entry(item,item.point));
    target.historyRoot=path[0].id;
    const {title,stored,summary,...scene}=node.scene;
    Object.assign(target,scene);
    if(!target.customTitle&&!target.promptTitle&&title!==undefined)target.title=title;
    prune(target,'undo');prune(target,'redo');prune(target,'offline');
    target.pendingClarification=null;
    target.pendingReference=null;
    api.onHistory?.(target,{kind:'checkout',to:id,at:node.point?.version??null});
    return true;
  }
  // The key of a node's scene in the piece store (`tree:<hash>`, history.rs), keeping it there
  // first when it is not (a scene in memory, or an older whole snapshot loaded back).
  async function treeKey(target,id){
    const node=graph(target).nodes.get(id);
    if(!node)throw new Error('That step is no longer in this scene\'s history.');
    const stored=node.scene.stored;
    if(typeof stored==='string'&&stored.startsWith('tree:'))return stored;
    let asset=node.scene.asset;
    if(!asset&&stored)asset=await api.load(target,stored,target.asset);
    if(!asset?.native)throw new Error('That step has no Blender file to restore from.');
    const key=await keep(target,asset);
    if(typeof key!=='string'||!key.startsWith('tree:'))throw new Error('That step could not be kept as a version of pieces.');
    return key;
  }
  // A step that happened before the newest steps on screen: the user's action in Blender, taken
  // after an agent's step that ran later on the window's scene (and so already holds it). It goes
  // into the line where it happened, by time: the later agent steps stay on top, now made on it.
  // Returns false when it is simply the newest step (the caller remembers it as usual).
  function placeStep(target,scene,point){
    const undo=target.undo??[];
    let index=undo.length;
    while(index>0&&undo[index-1].point?.author==='agent'&&(undo[index-1].point?.at??0)>(point.at??0))index--;
    if(index===undo.length)return false;
    line(target);// every step knows its parent
    target.pointNext=(target.pointNext|0)+1;
    const later=undo[index].point;
    const made={id:'r'+target.pointNext,...point,parent:later.parent};
    later.parent=made.id;
    // The step that was there keeps its scene (on disk or in memory) for the new one; it gets the
    // window's scene instead, never the key its old scene is stored under (prune would drop the
    // new scene for that key).
    const {stored,summary,...rest}=sceneOf(undo[index]);
    target.undo=[...undo.slice(0,index),{...sceneOf(undo[index]),point:made},{...rest,...scene,point:later},...undo.slice(index+1)];
    prune(target,'undo');
    api.onHistory?.(target,{kind:'point',point:made});
    return true;
  }
  // The window's events (window.rs), in the order they happened: `blender_commit` (a finished
  // action's scene: one step, by Blender) and `blender_history` (its Undo or Redo: this history
  // moves one step, as Fabric's own Undo does). hooks: busy() (wait: a run, a load, a move being
  // saved), asset(event) (the step's scene), traverse(undo) (one press of Undo/Redo, true when it
  // moved), show() (Blender shows this history's scene again). Returns {waiting, status}.
  function windowEvents(target,queue,hooks){
    // A move shows its version in Blender; a window step made before that (Fabric was behind) is
    // the newest step now, so Blender shows it again.
    let status='',moved=false,reshow=false;
    while(queue.length){
      const event=queue[0];
      if(hooks.busy(event))return {waiting:true,status};
      queue.shift();
      if(event.kind==='blender_history'){
        // Pressed before an agent's step that has landed since (it waited for the run): it would
        // undo the agent's step, not what was on screen when it was pressed. Not moved; said so.
        const top=line(target).nodes[line(target).head].point;
        if(top?.author==='agent'&&Number.isFinite(event.at)&&(top.at??0)>event.at){
          status='Your '+(event.move==='undo'?'Undo':'Redo')+' in Blender came while the agent was working, so nothing was '+(event.move==='undo'?'undone':'redone')+'.';
          if(event.native){hooks.show();moved=true}
          continue;
        }
        const went=hooks.traverse(event.move==='undo');
        status=went?(event.move==='undo'?'Undid':'Redid')+' one step from Blender.':'Nothing to '+event.move+'.';
        // Nothing to move to: Blender's own undo changed its scene anyway; it shows this one again.
        if(!went&&event.native)hooks.show();
        moved||=went||!!event.native;
        continue;
      }
      const asset=hooks.asset(event);
      if(!asset)continue;
      const point={label:event.label||'Changed in Blender',author:'blender',at:Number.isFinite(event.at)?event.at:Date.now()};
      if(placeStep(target,{asset},point)){status=point.label+' (before the agent\'s newer step).';continue}
      const before=snapshot(target);
      target.asset=asset;
      remember(target,before,true,point);
      status=point.label+'.';
      // Made there before Fabric last put a version in that Blender (`windowShownAt`): Blender
      // went back to Fabric's version since, so it shows this newest step again.
      reshow||=moved||point.at<(target.windowShownAt??0);
    }
    if(reshow)hooks.show();
    return {waiting:false,status};
  }
  // The steps that changed object `name` (newest first, the scene on screen left out): where
  // "Restore this object from here" can take it from.
  function stepsChanging(target,name,limit=12){
    const {nodes,headId}=graph(target);
    return [...nodes.values()].filter(node=>node.id!==headId&&node.point?.changes?.some(change=>change.name===name||change.from===name))
      .sort((a,b)=>(b.point.at??0)-(a.point.at??0)).slice(0,limit);
  }
  // A new edit after an undo: the redo list is kept as a branch (never thrown away).
  function branchOff(target){
    const redo=target.redo??[];
    if(!redo.length)return;
    line(target);// gives every redo step its parent
    target.offline=[...(target.offline??[]),...redo.slice().reverse()];
    target.redo=[];
    prune(target,'offline');
  }
  // How many entries one press of Undo (Redo) crosses: a group (an agent's step split per
  // object) goes as one.
  function unitSteps(target,action){
    const list=target[action==='undo'?'undo':'redo']??[];
    const group=list.at(-1)?.point?.group;
    if(!group)return list.length?1:0;
    let count=0;
    for(let index=list.length-1;index>=0&&list[index].point?.group===group;index--)count++;
    return count;
  }

  // What a step changed, per object, from the two scenes' object lists (the export's `objects`:
  // name, bounds, faces, visibility, materials): removals, changes, then additions, as Rust's
  // step_changes orders a measured diff. [] when nothing listed changed; null when unknown.
  const near=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((value,index)=>Math.abs(value-b[index])<1e-4);
  function objectChanges(before,after){
    const list=asset=>Array.isArray(asset?.objects)?asset.objects:null;
    const old=list(before),now=list(after);
    if(!old||!now)return null;
    const byName=objects=>new Map(objects.filter(object=>typeof object?.name==='string').map(object=>[object.name,object]));
    const a=byName(old),b=byName(now),changes=[];
    for(const name of a.keys())if(!b.has(name))changes.push({name,what:['removed']});
    for(const [name,object] of b){
      const earlier=a.get(name);
      if(!earlier)continue;
      const what=[];
      if(!near(earlier.min,object.min)||!near(earlier.max,object.max))what.push('moved');
      if(earlier.faces!==object.faces)what.push('faces');
      const seen=item=>item.viewport_visible!==false;
      if(seen(earlier)!==seen(object))what.push(seen(object)?'shown':'hidden');
      if(JSON.stringify(earlier.materials??[])!==JSON.stringify(object.materials??[]))what.push('materials');
      if(what.length)changes.push({name,what});
    }
    for(const name of b.keys())if(!a.has(name))changes.push({name,what:['added']});
    return changes.slice(0,200);
  }
  const VERBS={restored:'restored',removed:'deleted',added:'added',renamed:'renamed',moved:'moved',mesh:'edited',faces:'edited',hidden:'hid',shown:'showed',materials:'restyled',material:'restyled'};
  // "Moved Haori, edited Body_Inner's mesh and 2 more"; null for no changes.
  function changesLabel(changes){
    const phrases=(changes??[]).filter(change=>change?.name).map(change=>{
      const first=change.what?.[0]??'changed';
      if(first==='renamed')return 'renamed '+(change.from??'an object')+' to '+change.name;
      if(first==='mesh'||first==='faces')return 'edited '+change.name+'\'s mesh';
      return (VERBS[first]??'changed')+' '+change.name;
    });
    if(!phrases.length)return null;
    const label=phrases.slice(0,2).join(', ')+(phrases.length>2?' and '+(phrases.length-2)+' more':'');
    return label[0].toUpperCase()+label.slice(1);
  }

  function remember(target,before=snapshot(target),force=false,point=null){
    if(!force&&same(before,target))return false;
    let made=point??{label:'Changed the scene'};
    // What changed, when the caller did not say: from the two scenes (the step's diff).
    if(made.changes===undefined){
      const changes=objectChanges(before.asset,target.asset);
      made={...made,changes};
      if(made.label==='Changed the scene'&&changes?.length)made.label=changesLabel(changes);
    }
    target.pointNext=(target.pointNext|0)+1;
    branchOff(target);
    const parent=line(target).nodes.at(-1).id;
    const entry={...before,point:{id:'r'+target.pointNext,at:Date.now(),parent,...made}};
    target.undo=[...(target.undo??[]),entry];
    prune(target,'undo');
    // The project's lifetime history (history.rs) records the point; it answers with its position.
    api.onHistory?.(target,{kind:'point',point:entry.point});
    return true;
  }
  function restore(target,action,steps=1){
    const source=action==='undo'?'undo':'redo',destination=source==='undo'?'redo':'undo';
    if(!Number.isSafeInteger(steps)||steps<1||steps>(target[source]?.length??0))return false;
    // The step landed on is loaded first (hydrate): nothing moves until its scene is here.
    if(missing(target,action,steps).length)throw new Error('Load the saved steps first (hydrate).');
    line(target);// every step knows its parent before the lists change
    // The scenes crossed move to the other list as they are (in memory, or by their key on disk).
    let current=currentScene(target);
    for(let i=0;i<steps;i++){
      const state=target[source].at(-1);
      target[destination]=[...(target[destination]??[]),{...current,...(state.point?{point:state.point}:{})}];
      target[source]=target[source].slice(0,-1);
      current=sceneOf(state);
    }
    const {title,stored,summary,...scene}=current;
    Object.assign(target,scene);
    if(!target.customTitle&&!target.promptTitle&&title!==undefined)target.title=title;
    prune(target,'undo');
    prune(target,'redo');
    target.pendingClarification=null;
    target.pendingReference=null;
    api.onHistory?.(target,{kind:action==='undo'?'undo':'redo',steps,
      at:target.undo?.at(-1)?.point?.version??null});
    return true;
  }
  // A move asked for while steps load from disk waits its turn (none is dropped): `wait` queues
  // it, `drain` runs the waiting ones in order once nothing loads (a move that must load again
  // stops the drain; the next load's end resumes it).
  function wait(target,move){(target.historyWaiting??=[]).push(move)}
  function drain(target,run){
    while(!target.loadingHistory&&target.historyWaiting?.length)run(...target.historyWaiting.shift());
  }
  // A scene kept as a redo step after the fact ("Your changes in Blender"), made while the app
  // held `base` with `mark` (target.pointNext): it joins the redo list only if the app still
  // holds that scene and no step was made since (a new edit cleared redo; bringing a step back
  // there would redo into another history).
  function offerRedo(target,base,mark,asset,label){
    if(target.asset!==base||(target.pointNext|0)!==(mark|0))return false;
    target.pointNext=(mark|0)+1;
    const parent=line(target).nodes[line(target).head].id;
    // The redo list's next step is what Blender kept; any redo already there stays as a branch.
    branchOff(target);
    target.redo=[{...snapshot(target),asset,point:{id:'r'+target.pointNext,at:Date.now(),parent,label,author:'blender'}}];
    return true;
  }
  // Tests: forget every key and queued keep.
  function reset(){keys=new WeakMap();keeping=new WeakMap();queue=Promise.resolve()}
  const clock=at=>{
    if(!Number.isFinite(at))return '';
    try{return new Date(at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}catch{return ''}
  };
  const lower=text=>String(text??'').replace(/^./,letter=>letter.toLowerCase());
  // "Before: rebuilt part of the shape, 3:30 PM".
  function pointName(point){
    const time=clock(point?.at);
    return 'Before: '+lower(point?.label||'the last change')+(time?', '+time:'');
  }
  // What a saved scene holds, for choosing a restore point: "Tsukiyo Kisaragi (145,981 faces)".
  function sceneSummary(asset){
    const meshes=asset?.meshes??[];
    if(!meshes.length)return 'an empty scene';
    const faces=new Map((asset.objects??[]).map(object=>[object.name,object.faces]));
    const names=meshes.slice(0,4).map(mesh=>{
      const count=faces.get(mesh.name);
      return String(mesh.name).replaceAll('_',' ')+(Number.isFinite(count)?' ('+count.toLocaleString('en-US')+' faces)':'');
    });
    return names.join(', ')+(meshes.length>4?' and '+(meshes.length-4)+' more':'');
  }
  // The restore points, newest first, as agents and the app list them.
  function points(target){
    return [...(target.undo??[])].reverse().map(entry=>({id:entry.point?.id??null,name:pointName(entry.point),
      scene:entry.stored&&!entry.asset?entry.summary??'a saved scene':sceneSummary(entry.asset),
      request_start:!!entry.point?.first,request:entry.point?.request??null,
      // Its position in the project's history (history.rs), once recorded.
      position:Number.isFinite(entry.point?.version)?entry.point.version:null}))
      .filter(point=>point.id);
  }
  // How many undo steps reach a restore point: by id (or a run's own
  // `step-N`), or with no id the start of the newest request that changed
  // the scene. 0 when there is none.
  function stepsTo(target,id){
    const undo=target.undo??[];
    for(let index=undo.length-1;index>=0;index--){
      const point=undo[index].point;
      if(id?point?.id===id||point?.runStep===id:point?.first||index===0&&!undo.some(entry=>entry.point?.first))return undo.length-index;
    }
    return 0;
  }
  // The scene `steps` undo steps back.
  function sceneAt(target,steps){
    return steps>0&&steps<=(target.undo?.length??0)?target.undo.at(-steps).asset:undefined;
  }
  // An agent may not go back to nothing while the scene holds something.
  function wouldEmpty(target,steps){
    const entry=steps>0?target.undo?.at(-steps):null;
    // A step kept on disk remembers what its scene held.
    if(entry?.stored&&!entry.asset)return !!target.asset?.meshes?.length&&entry.summary==='an empty scene';
    const destination=sceneAt(target,steps);
    return destination!==undefined&&!!target.asset?.meshes?.length&&!destination?.meshes?.length;
  }
  // Returns the scene to a restore point. `guard`: refuse to land on an
  // empty scene (an agent's request; the user's own is never refused).
  function restoreTo(target,id=null,guard=false){
    const steps=stepsTo(target,id);
    if(!steps)return {ok:false,reason:'missing'};
    if(guard&&wouldEmpty(target,steps))return {ok:false,reason:'empty'};
    const name=pointName(target.undo.at(-steps).point);
    return restore(target,'undo',steps)?{ok:true,steps,name}:{ok:false,reason:'missing'};
  }
  // A finished run joins the history as its committed steps, each its own
  // undo step: `before` is the scene the run started from, `steps` the
  // scenes after each committed edit ({asset,label,agent,id}), oldest first,
  // and the target already holds the final scene. Steps whose scene was not
  // kept merge into the next one.
  function commitRun(target,before,steps,request){
    const kept=(steps??[]).filter(step=>step?.label);
    let previous=before,first=true,pending=[],pendingChanges=[];
    const push=(state,step)=>{
      const label=[...pending,step.label].filter((text,index,all)=>all.indexOf(text)===index).join(', then ');
      // The step's diff: Blender's measure (safety.rs step_changes), else the two scenes' objects.
      const after=step===kept.at(-1)?target.asset:step.asset;
      const own=Array.isArray(step.changes)?step.changes:objectChanges(state.asset,after);
      const changes=pendingChanges.length||!own?(own?[...pendingChanges,...own]:null):own;
      remember(target,state,true,{label,agent:step.agent??null,author:step.agent?'agent':'user',request:request??null,first,runStep:step.id??null,changes,
        ...(Number.isFinite(step.at)?{at:step.at}:{})});
      first=false;pending=[];pendingChanges=[];
    };
    if(!kept.length){
      remember(target,before,true,{label:'Changed the scene',request:request??null,first:true});
      return;
    }
    kept.forEach((step,index)=>{
      const last=index===kept.length-1;
      // The scene after this step is the state the next step starts from.
      if(!last&&!step.asset&&!step.stored){pending.push(step.label);if(Array.isArray(step.changes))pendingChanges.push(...step.changes);return}
      push(previous,step);
      if(!last)previous=step.asset||!step.stored?{...before,asset:step.asset}:{...before,asset:null,stored:step.stored,summary:step.summary??'a saved scene'};
    });
  }
  // A run's committed step leaves memory (only the newest few are held): kept on disk when the
  // app can (api.store), so it stays its own undo step; otherwise it merges into the next step.
  // At most this many wait in memory for their keep; more merge (a long run of a large scene).
  let asideWaiting=0;
  const ASIDE_LIMIT=8;
  function keepAside(target,step){
    const asset=step?.asset;
    if(!asset)return;
    if(!api.store||asideWaiting>=ASIDE_LIMIT){step.asset=null;return}
    step.summary=sceneSummary(asset);
    asideWaiting++;
    keep(target,asset).then(key=>{if(key&&step.asset===asset){step.stored=key;step.asset=null}})
      .finally(()=>{asideWaiting--;if(step.asset===asset&&!step.stored)step.asset=null});
  }
  function command(text){
    let value=String(text??'').trim().toLowerCase().replace(/^@[\w-]+\s+/,'')
      .replace(/[.!?]+$/,'').replace(/^(?:please\s+|(?:can|could|would) you\s+|i want you to\s+|i'd like you to\s+)/,'')
      .replace(/\s+please$/,'').trim();
    if(/^(?:restore|put (?:it|her|him|them|that|this) back|restore (?:it|her|him|them|that|this|the (?:scene|model|original))|go back to (?:before|how it was))(?: (?:to )?(?:how it was )?before (?:that|this|the last (?:request|change|edit)))?$/.test(value))return {action:'restore'};
    const match=value.match(/^(undo|redo|revert)(?:\s+(?:that|it|this|the last (?:action|edit|change|thing you did|thing)|my last (?:action|edit|change)|last (?:action|edit|change)))?$/);
    if(match)return {action:match[1]==='revert'?'undo':match[1],steps:1};
    const many=value.match(/^(undo|redo)\s+(?:the\s+)?(?:last\s+)?(\d+|one|two|three|four|five)\s+(?:steps|actions|changes|edits)$/);
    if(many)return {action:many[1],steps:({one:1,two:2,three:3,four:4,five:5})[many[2]]??Number(many[2])};
    if(/^(?:go|roll) back (?:one|a) step$/.test(value))return {action:'undo',steps:1};
    const clipboard=value.match(/^(copy|cut|paste)(?:\s+(?:it|that|this|(?:the )?selection|(?:the )?selected (?:mesh|meshes|object|objects)|in place))?$/);
    return clipboard?{action:clipboard[1]}:null;
  }
  // A scene without some objects, and (`maskOf`) which scene it masks: the viewer showing that scene
  // hides the objects instead of loading the masked GLB (Nov 26: a delete on a 17 MB scene parsed it
  // twice).
  const masks=new WeakMap();
  function withoutObjects(asset,names,removeGLB){
    if(!asset)return asset;
    const removed=new Set([...(asset.pendingDeletes??[]),...names]);
    const keep=item=>!removed.has(item.name);
    const masked={...asset,meshes:asset.meshes?.filter(keep),objects:asset.objects?.filter(keep),
      glb:asset.glb,pendingDeletes:[...removed]};
    if(asset.glb&&removeGLB){
      // Built when first read (a save, the commit, an export), not on the key press that deleted.
      const source=asset.glb,names=[...removed];
      const settle=value=>Object.defineProperty(masked,'glb',{value,enumerable:true,writable:true,configurable:true});
      Object.defineProperty(masked,'glb',{enumerable:true,configurable:true,
        get(){const value=removeGLB(source,names);settle(value);return value},set:settle});
      masks.set(masked,{from:source,names});
    }
    return masked;
  }
  const maskOf=asset=>asset&&typeof asset==='object'?masks.get(asset)??null:null;
  // What Ctrl/Cmd+C, X, V do. Selected text, or a text field, always wins: the
  // browser copies or pastes text. A mesh copy needs the 3D view focused and
  // meshes selected (a paste needs copied meshes); anything else is left to
  // the browser, and a shortcut never writes to the chat.
  function shortcut({key,selectedText='',inField=false,viewportFocused=false,view='main',busy=false,
    selectedMeshes=0,clipboardMeshes=0}={}){
    const pressed=String(key??'').toLowerCase();
    // Undo and redo act on the scene only from the 3D view too.
    if(pressed==='z'||pressed==='y')return inField||String(selectedText).length||!viewportFocused?null:'history';
    const action=({c:'copy',x:'cut',v:'paste'})[pressed];
    if(!action||inField||String(selectedText).length||!viewportFocused||view!=='main'||busy)return null;
    if(action==='paste')return clipboardMeshes>0?'paste':null;
    return selectedMeshes>0?action:null;
  }
  // Parts a failed assembly generated go back into the scene without a
  // click (the user clicked "Restore generated parts" within a minute every
  // time). Not after the user's own Stop, and not when the run already kept
  // a scene (it holds the parts it imported).
  function autoRestoreParts({outcome,keptScene=false,count=0}={}){
    return outcome==='Failed'&&!keptScene&&count>0;
  }
  // Never a dead end ("There is no saved action to undo." left the user with
  // nothing for 12 minutes): say what is the case and what can be done.
  const NOTHING_EARLIER='There is no earlier version of this scene to go back to: this is the oldest one saved. You can ask me to make it again, or attach the model file to bring it back.';
  // What the user changed in the scene themselves, kept until the next
  // request tells the agents (owner, Nov 26: a Delete 4 s after a run removed
  // the Haori, and the agent then insisted it was still there). Each change
  // names the restore point holding the scene from before it. Returns the
  // timeline note when the change came after Fabric's last message, else null.
  const CHANGE_VERBS={deleted:'deleted',cut:'cut',hidden:'hid',shown:'showed',renamed:'renamed'};
  function list(names){
    return names.length<2?names.join(''):names.slice(0,-1).join(', ')+' and '+names.at(-1);
  }
  function userChangeNote(change){
    const what=change.action==='renamed'?change.from+' to '+change.objects[0]:list(change.objects.slice(0,6))+(change.objects.length>6?' and '+(change.objects.length-6)+' more':'');
    return 'You '+(CHANGE_VERBS[change.action]??change.action)+' '+what+' after Fabric’s last message.';
  }
  function userChange(target,{action,objects,source,from=null},now=Date.now()){
    const names=[...new Set((objects??[]).filter(name=>typeof name==='string'&&name))];
    if(!names.length||!CHANGE_VERBS[action])return null;
    const before=(target.undo??[]).at(-1)?.point?.id??null;
    const change={action,objects:names,source:source||'viewer',at:new Date(now).toISOString(),restore_point:before};
    if(from)change.from=from;
    target.userChanges=[...(target.userChanges??[]),change].slice(-20);
    // After Fabric spoke and no run is going: the agents' last word may now be stale.
    const last=[...(target.messages??[])].reverse().find(turn=>turn?.[0]!=='Fabric 3D');
    return !target.job&&last&&last[0]!=='You'?userChangeNote(change):null;
  }
  // The changes for the next request, once: the agents read them as a fact.
  function takeUserChanges(target){
    const changes=target.userChanges??[];
    target.userChanges=[];
    return changes;
  }
  const api={stepsChanging,windowEvents,placeStep,treeKey,keepAside,objectChanges,changesLabel,ROOT,line,graph,childrenOf,pathTo,checkout,checkoutMissing,hydrateNode,branchOff,unitSteps,onHistory:null,userChange,userChangeNote,takeUserChanges,store:null,load:null,IN_MEMORY,missing,hydrate,wait,drain,offerRedo,reset,NOTHING_EARLIER,autoRestoreParts,snapshot,same,remember,restore,command,withoutObjects,maskOf,shortcut,points,pointName,sceneSummary,stepsTo,wouldEmpty,restoreTo,commitRun};
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FabricSceneActions=api;
})(globalThis);
