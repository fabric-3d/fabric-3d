const {test}=require('node:test');
const assert=require('node:assert/strict');
const {attach}=require('../ui/review-gallery.js');
class Surface{
 constructor(){this.dataset={};this.events=new Map();this.open=false}
 addEventListener(name,fn){const list=this.events.get(name)??[];list.push(fn);this.events.set(name,list)}
 fire(name,props={}){for(const fn of this.events.get(name)??[])fn(props)}
 contains(target){return target===this}
}
test('closing a viewer collapses its stack even when focus returns to the thumbnail',()=>{
 const stack=new Surface(),dialog=new Surface(),document=new Surface();const gallery=attach(stack,dialog,document);
 stack.fire('pointerenter');assert.equal(stack.dataset.spread,'true');dialog.open=true;
 stack.fire('focusin');dialog.open=false;dialog.fire('close');assert.equal(stack.dataset.spread,undefined);
 stack.fire('focusin');assert.equal(stack.dataset.spread,'true');gallery.collapse();assert.equal(stack.dataset.spread,undefined);
});
test('outside clicks, Escape and leaving the group reset expansion',()=>{
 const stack=new Surface(),dialog=new Surface(),document=new Surface();attach(stack,dialog,document);
 for(const close of [()=>document.fire('pointerdown',{target:{}}),()=>document.fire('keydown',{key:'Escape'}),()=>stack.fire('pointerleave')]){
  stack.fire('pointerenter');assert.equal(stack.dataset.spread,'true');close();assert.equal(stack.dataset.spread,undefined);
 }
});
