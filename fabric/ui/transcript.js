(function(scope){
  // Keep decoded images, selections and message nodes alive across chat updates.
  class Transcript {
    constructor(){this.entries=new Map();this.target=null}
    update(container,target,turns,key,create,dispose){
      if(this.target!==target){
        for(const entry of this.entries.values())dispose(entry.row);
        this.entries.clear();
        container.replaceChildren();
        this.target=target;
      }
      const retained=new Set(turns);
      for(const [turn,entry] of this.entries){
        if(!retained.has(turn)){dispose(entry.row);entry.row.remove();this.entries.delete(turn)}
      }
      let cursor=container.firstChild;
      for(const turn of turns){
        const signature=key(turn),previous=this.entries.get(turn);
        let entry=previous;
        if(!entry||!signature.every((value,index)=>value===entry.signature[index])){
          const row=create(turn);
          if(previous){
            if(cursor===previous.row)cursor=previous.row.nextSibling;
            dispose(previous.row);previous.row.remove();
          }
          entry={row,signature};
          this.entries.set(turn,entry);
        }
        if(entry.row!==cursor)container.insertBefore(entry.row,cursor);
        cursor=entry.row.nextSibling;
        entry.row.refreshImageActions?.();
      }
    }
  }
  // Who a saved turn may come from. A turn of a kind this build doesn't know
  // (another, newer Fabric's 'Progress' card it can't draw) shows its text as
  // a quiet note, never under a raw author label.
  const SENDERS=new Set(['You','Fabric 3D','Fabric','Usage','Agent']);
  Transcript.knownSender=sender=>typeof sender==='string'&&(SENDERS.has(sender)||/^@[\w-]/.test(sender));
  Transcript.noteText=message=>typeof message==='string'?message.trim().slice(0,600):'';
  if(typeof module==='object'&&module.exports)module.exports=Transcript;
  else scope.FabricTranscript=Transcript;
})(typeof window==='object'?window:globalThis);
