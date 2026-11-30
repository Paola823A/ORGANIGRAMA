import {test} from 'node:test';
import assert from 'node:assert/strict';
import {manualNode} from './helpers.js';
import {openWorkspace,workspaceTabs,workspaceView,serializeWorkspace,updateWorkspace} from '../../frontend/src/services/sheetWorkspace.js';
import {usesPartsArea,businessMembers} from '../../shared/sheetState.js';
import {countPeople} from '../../shared/graph.js';
import {searchGraph} from '../../frontend/src/services/graphSearch.js';
import {useEditor} from '../../frontend/src/composables/useEditor.js';
import {writeRecovery,readRecovery,clearSavedRecovery} from '../../frontend/src/services/draftRecovery.js';

test('REPUESTOS: solo INCAMOTORS y NOVA AUTOS se agrupan por áreas, sin cambiar sus líneas originales',()=>{
 const person=(id,company,area,line='POST VENTA')=>manualNode(id,{type:'EMPLOYEE',employeeId:id,subtitle:'TECNICO',metadata:{company,area,businessLine:line,branch:'AREQUIPA'}});
 const source={nodes:[person('one','INCAMOTORS','REPUESTOS'),person('two','INCAMOTORS','ALMACÉN REPUESTOS'),person('other','AUTRISA','REPUESTOS'),person('three','NOVA AUTOS','REPUESTOS ISUZU Y CHEVROLET')],edges:[]};
 const before=structuredClone(source);
 assert.ok(usesPartsArea('Inca motors'));assert.ok(!usesPartsArea('AUTRISA'));
 const inc=openWorkspace(source,'INCAMOTORS'),nova=openWorkspace(source,'NOVA AUTOS');
 const sheet=workspaceTabs(inc).find(s=>s.name==='REPUESTOS'),view=workspaceView(inc,sheet.id,'INCAMOTORS');
 assert.deepEqual(view.nodes.filter(n=>n.type==='EMPLOYEE').map(n=>n.id),['one','two']);
 assert.deepEqual(businessMembers(source,'REPUESTOS','NOVA AUTOS').map(n=>n.id),['three']);
 assert.ok(workspaceTabs(nova).some(s=>s.name==='REPUESTOS'));
 assert.ok(!workspaceTabs(openWorkspace(source,'AUTRISA')).some(s=>s.name==='REPUESTOS'));
 sheet.deleted=true;assert.equal(workspaceTabs(openWorkspace(serializeWorkspace(inc),'INCAMOTORS')).filter(s=>s.name==='REPUESTOS').length,0);
 assert.deepEqual(source,before);
});

test('convertir copia visual: conserva ID, referencia y posiciones; solo la copia seleccionada cambia y cada persona cuenta una vez',()=>{
 const original=manualNode('a',{type:'EMPLOYEE',employeeId:'person'}),copy=manualNode('copy',{type:'EMPLOYEE',employeeId:'person',metadata:{visualOnly:true},position:{x:300,y:400}}),another={...structuredClone(copy),id:'another'};
 const editor=useEditor();editor.load({nodes:[original,copy,another],edges:[]});editor.selectNode('copy');editor.promoteVisualCopy();
 assert.equal(editor.graph.value.nodes[1].metadata.visualOnly,false);assert.equal(editor.graph.value.nodes[2].metadata.visualOnly,true);
 assert.equal(editor.graph.value.nodes[1].id,'copy');assert.deepEqual(editor.graph.value.nodes[1].position,copy.position);assert.equal(countPeople(editor.graph.value),1);
 const workspace={general:{nodes:[original,another],edges:[]},sheets:[{id:'custom',name:'Prueba',kind:'CUSTOM',deleted:false,graph:editor.graph.value}]};
 updateWorkspace(workspace,'custom',editor.graph.value);assert.equal(workspace.general.nodes[1].metadata.visualOnly,true);
 editor.undo();assert.equal(editor.graph.value.nodes[1].metadata.visualOnly,true);
});

test('buscador: incluye agrupadores, áreas y tarjetas manuales; excluye puntos de unión y normaliza tildes',()=>{
 const nodes=[manualNode('area',{type:'AREA',title:'GESTIÓN HUMANA'}),manualNode('line',{type:'BUSINESS_LINE',title:'REPUESTOS'}),manualNode('card',{type:'POSITION',title:'AUXILIAR'}),manualNode('point',{type:'JUNCTION',title:'REPUESTOS'})];
 assert.deepEqual(searchGraph(nodes,'gestion').map(n=>n.id),['area']);assert.deepEqual(searchGraph(nodes,'REPUESTOS').map(n=>n.id),['line']);assert.deepEqual(searchGraph(nodes,'auxiliar').map(n=>n.id),['card']);
});

function storage() {const values=new Map();return {get length(){return values.size;},key:i=>[...values.keys()][i],getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};}
test('recuperación al cerrar: sobrevive reapertura, separa usuarios/revisiones y no borra cambios posteriores durante un guardado',()=>{
 const local=storage(),body={nodes:[manualNode('a')],edges:[],name:'Prueba',content_revision:3};
 const saved=writeRecovery(local,'owner','draft',body,'sheet');assert.deepEqual(readRecovery(local,'owner','draft').entry.body,body);assert.equal(readRecovery(local,'other','draft'),null);
 const newer={...body,name:'Cambio posterior'};writeRecovery(local,'owner','draft',newer,'sheet');clearSavedRecovery(local,saved.key,body);assert.equal(readRecovery(local,'owner','draft').entry.body.name,'Cambio posterior');
 const next={...body,content_revision:4};writeRecovery(local,'owner','draft',next);assert.equal(local.length,2);
 clearSavedRecovery(local,saved.key,newer);assert.equal(local.length,1);assert.equal(readRecovery(local,'owner','draft').entry.body.content_revision,4);
 const blocked={setItem(){throw new Error('QuotaExceeded');}};assert.throws(()=>writeRecovery(blocked,'owner','draft',body),/QuotaExceeded/);
});
