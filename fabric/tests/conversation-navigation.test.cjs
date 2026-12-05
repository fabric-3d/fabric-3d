const {test}=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../ui/conversation-navigation.js');
test('rapid sidebar choices ignore older native handoffs while genuine native choices still work',()=>{
 const nav=create(),a=nav.begin('a'),b=nav.begin('b');
 assert.equal(nav.current(a),false);assert.equal(nav.current(b),true);
 assert.equal(nav.accepts({...a,selectionToken:a.token}),false);
 assert.equal(nav.accepts({...b,selectionToken:b.token}),true);
 assert.equal(nav.accepts({sceneId:'native-tree'}),true);
});

test('old untokened native notifications cannot override newer user choices',()=>{
 const nav=create(()=>1000),request=nav.begin('b');
 assert.equal(nav.accepts({sceneId:'a',createdAt:.9}),false);
 assert.equal(nav.accepts({sceneId:'a',createdAt:1.1}),true);
 nav.nativeChanged();
 assert.equal(nav.accepts({...request,selectionToken:request.token}),false);
});
