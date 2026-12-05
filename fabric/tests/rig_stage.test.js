import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

test('the real Three.js grid and ground stay at the origin across moved and scaled models',()=>{
  const context=vm.createContext({window:{},console,TextDecoder,TextEncoder,URL,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(new URL('../ui/vendor/rig-view.js',import.meta.url),'utf8'),context);
  vm.runInContext(fs.readFileSync(new URL('../ui/rig-editor.js',import.meta.url),'utf8'),context);
  const {THREE}=context.FabricThree;
  const stage={THREE,extent:2,center:new THREE.Vector3(0,1,0),ground:new THREE.Mesh(new THREE.PlaneGeometry(1,1)),
    grid:new THREE.Group(),gridMaterial:new THREE.LineBasicMaterial(),keyLight:new THREE.DirectionalLight()};
  const place=context.window.FabricRigEditor.prototype.placeStage;
  const inspect=()=>({grid:stage.grid.position.toArray(),ground:stage.ground.position.toArray(),scale:stage.ground.scale.toArray(),
    lines:stage.grid.children.map(line=>Array.from(line.geometry.attributes.position.array))});
  place.call(stage,new THREE.Box3(new THREE.Vector3(-1,0,-1),new THREE.Vector3(1,2,1)));
  const initial=inspect();
  assert.equal(stage.grid.children.length,1);
  assert.equal(Math.max(...initial.lines[0]),4);
  assert.equal(Math.min(...initial.lines[0]),-4);
  assert.equal(initial.lines[0].length,108); // Nine lines per axis, one-unit squares.
  stage.center.set(18,40,-23);stage.extent=80;
  place.call(stage,new THREE.Box3(new THREE.Vector3(-22,2,-63),new THREE.Vector3(58,80,17)));
  assert.deepEqual(inspect(),initial);
  assert.deepEqual(Array.from(stage.grid.position.toArray()),[0,0,0]);
});


test('embedded preview textures are bounded without changing the source image or texture coordinates',()=>{
  const canvas={getContext:()=>({drawImage(){}})};
  const context=vm.createContext({window:{__fabricEmbedded:true},document:{createElement:()=>canvas},console});
  vm.runInContext(fs.readFileSync(new URL('../ui/rig-editor.js',import.meta.url),'utf8'),context);
  const image={width:4096,height:2048};
  const texture={image,source:{data:image},offset:{x:.2,y:.4},userData:{}};
  const editor={THREE:{Source:class{constructor(data){this.data=data}}}};
  context.window.FabricRigEditor.prototype.previewTexture.call(editor,texture);
  assert.equal(texture.source.data.width,2048);assert.equal(texture.source.data.height,1024);
  assert.equal(image.width,4096);assert.deepEqual(texture.offset,{x:.2,y:.4});
});
