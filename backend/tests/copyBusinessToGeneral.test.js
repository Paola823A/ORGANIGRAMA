import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/db/index.js';
import {chartService} from '../src/modules/charts/service.js';
import {importService} from '../src/modules/imports/service.js';
import {manualNode,book,person} from './helpers.js';
import {copyBusinessSheetToGeneral,openWorkspace,serializeWorkspace,createSheet,workspaceTabs,workspaceView,updateWorkspace} from '../../frontend/src/services/sheetWorkspace.js';
import {useEditor} from '../../frontend/src/composables/useEditor.js';
import {countPeople,validateGraph} from '../../shared/graph.js';

test('copiar línea a GENERAL añade un bloque con IDs únicos, conserva distancias, estilos y conexiones sin modificar el origen',()=>{
 const employee=manualNode('worker',{type:'EMPLOYEE',employeeId:'person',title:'Persona',position:{x:900,y:40}});
 const junction=manualNode('joint',{type:'JUNCTION',width:8,height:8,position:{x:1026,y:220}});
 const sheet={id:'post',name:'POST VENTA',businessLine:'POST VENTA',kind:'BUSINESS',deleted:false,graph:{nodes:[employee,junction,manualNode('child',{position:{x:1300,y:400}})],edges:[{id:'edge',source:'worker',target:'joint',style:{color:'#123456',width:2,lineType:'dashed',sourceHandle:'source-right',targetHandle:'target-left'}},{id:'branch',source:'joint',target:'child'}]}};
 const workspace={general:{nodes:[employee,manualNode('keep',{position:{x:-200,y:1000}})],edges:[],deletedCards:['employee:removed']},sheets:[sheet]};
 const before=structuredClone(workspace),result=copyBusinessSheetToGeneral(workspace,'post');
 assert.deepEqual(workspace,before);validateGraph(result.graph);
 assert.equal(result.graph.nodes.length,5);assert.equal(result.graph.edges.length,2);assert.equal(countPeople(result.graph),1);
 assert.deepEqual(result.graph.nodes.slice(0,2),before.general.nodes);assert.deepEqual(result.graph.deletedCards,before.general.deletedCards);
 const added=result.graph.nodes.slice(2);assert.equal(new Set(result.graph.nodes.map(n=>n.id)).size,5);
 assert.ok(added.every(n=>n.position.y>=1270));
 assert.equal(added[2].position.x-added[0].position.x,400);assert.equal(added[2].position.y-added[0].position.y,360);
 assert.deepEqual(result.graph.edges[0].style,sheet.graph.edges[0].style);
 assert.equal(result.graph.edges[0].source,added[0].id);assert.equal(result.graph.edges[0].target,added[1].id);
 const editor=useEditor();editor.load(workspace.general);editor.commit(result.graph);editor.undo();assert.deepEqual(editor.graph.value,before.general);
 assert.throws(()=>copyBusinessSheetToGeneral({...workspace,sheets:[{...sheet,deleted:true}]},'post'),/disponible/);
});

test('GENERAL copiado guarda, reabre y publica sin cambiar POST VENTA ni datos maestros',()=>{
 const directory=mkdtempSync(join(tmpdir(),'copy-to-general-')),filename=join(directory,'test.sqlite');let db=openDatabase(filename);
 try {
  const imports=importService(db),preview=imports.preview(book([person('00000001','',{businessLine:'POST VENTA'})]),'test.xlsm');imports.confirm({token:preview.token});
  let charts=chartService(db);const chart=charts.list()[0],draft=charts.createDraft(chart.id,{mode:'master'});
  const workspace=openWorkspace(draft),sheet=workspaceTabs(workspace).find(s=>s.name==='POST VENTA');
  workspaceView(workspace,sheet.id);const originalSheet=JSON.parse(JSON.stringify(sheet));
  const custom=createSheet(workspace,'Personalizado');custom.graph.nodes.push(manualNode('manual'));
  const customBefore=structuredClone(custom),originalMaster=db.prepare('SELECT * FROM employees').all();
  let saved=charts.saveDraft(draft.id,{...serializeWorkspace(workspace),name:'Prueba',content_revision:0});
  const beforeCopy=saved.content_revision,result=copyBusinessSheetToGeneral(workspace,sheet.id);
  updateWorkspace(workspace,'',result.graph);saved=charts.saveDraft(draft.id,{...serializeWorkspace(workspace),name:'Prueba',content_revision:saved.content_revision});
  db.close();db=openDatabase(filename);charts=chartService(db);
  const reopened=openWorkspace(charts.getDraft(draft.id));
  const ordered=g=>({...g,nodes:[...g.nodes].sort((a,b)=>a.id.localeCompare(b.id)),edges:[...g.edges].sort((a,b)=>a.id.localeCompare(b.id))});
  assert.deepEqual(ordered(reopened.general),ordered(result.graph));
  assert.deepEqual(reopened.sheets.find(s=>s.id===sheet.id),originalSheet);assert.deepEqual(reopened.sheets.find(s=>s.id===custom.id),customBefore);
  assert.deepEqual(db.prepare('SELECT * FROM employees').all(),originalMaster);
  const published=charts.publish(draft.id,{content_revision:saved.content_revision});assert.equal(published.snapshot.nodes.length,result.graph.nodes.length);
  const previous=charts.history(draft.id).find(entry=>JSON.parse(db.prepare('SELECT snapshot_json FROM draft_history WHERE id=?').get(entry.id).snapshot_json).content_revision===beforeCopy);
  const restored=charts.restore(draft.id,previous.id,saved.content_revision,'Prueba');assert.equal(restored.nodes.length,draft.nodes.length);
 } finally {db.close();rmSync(directory,{recursive:true,force:true});}
});
