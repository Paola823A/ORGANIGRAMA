import Database from 'better-sqlite3';
import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {config} from '../backend/src/config/index.js';
import {chartService,employeeNode} from '../backend/src/modules/charts/service.js';
import {chartRepository} from '../backend/src/modules/charts/repository.js';
import {recordDraft} from '../backend/src/modules/charts/history.js';
import {openWorkspace} from '../frontend/src/services/sheetWorkspace.js';
import {businessSheet} from '../frontend/src/services/businessSheets.js';
import {normalize,validateGraph} from '../shared/graph.js';
import {usesPartsArea} from '../shared/sheetState.js';
const apply=process.argv.includes('--apply'),argument=process.argv.indexOf('--database');
const filename=argument>=0 ? path.resolve(process.argv[argument+1]):config.database;
const db=new Database(filename,{readonly:!apply,fileMustExist:true});
const repository=chartRepository(db);
function prepare(draft,company,rows) {
 const recorded=draft.workspaceState?.sheets || [];
 if(recorded.some(s=>normalize(s.businessLine || s.name)==='REPUESTOS' || normalize(s.name)==='REPUESTOS')) return null;
 const workspace=openWorkspace(draft,company);
 if(draft.workspaceState) workspace.sheets=[...structuredClone(recorded),workspace.sheets.find(s=>normalize(s.businessLine)==='REPUESTOS')];
 const source={nodes:structuredClone(draft.nodes),edges:structuredClone(draft.edges)};
 const employees=new Map(source.nodes.filter(n=>n.type==='EMPLOYEE'&&!n.metadata?.visualOnly).map(n=>[n.employeeId,n]));
 for(const row of rows) if(!employees.has(row.id)) {const n=employeeNode(row);source.nodes.push(n);employees.set(row.id,n);}
 for(const row of rows) {
  const child=employees.get(row.id),parent=employees.get(row.supervisor_employee_id);
  if(child && parent && !source.edges.some(e=>e.target===child.id)) source.edges.push({id:crypto.randomUUID(),source:parent.id,target:child.id});
 }
 workspace.sheets.find(s=>normalize(s.businessLine)==='REPUESTOS').graph=businessSheet(source,'REPUESTOS',company);
 const state={...(draft.workspaceState || {}),version:2,deletedCards:draft.workspaceState?.deletedCards || [],sheets:workspace.sheets};
 validateGraph({...draft,workspaceState:state});return state;
}
try {
 const plans=[];
 for(const company of db.prepare('SELECT o.id AS chartId,c.id AS companyId,c.name FROM organization_charts o JOIN companies c ON c.id=o.company_id').all().filter(c=>usesPartsArea(c.name))) {
  const rows=db.prepare('SELECT e.*,c.name AS company,h.supervisor_employee_id,h.resolution_status AS hierarchy_status FROM employees e JOIN companies c ON c.id=e.company_id LEFT JOIN employee_hierarchy h ON h.employee_id=e.id WHERE e.company_id=? AND upper(e.area) LIKE ?').all(company.companyId,'%REPUESTOS%');
  const drafts=db.prepare('SELECT id FROM chart_drafts WHERE chart_id=?').all(company.chartId);
  for(const row of drafts) {const before=repository.draft(row.id),state=prepare(before,company.name,rows);if(state) plans.push({company,rows,before,state});}
  if(!drafts.length) plans.push({company,rows,before:null});
 }
 console.log(JSON.stringify({mode:apply?'apply':'dry-run',companies:plans.map(p=>({name:p.company.name,draft:p.before?.id || 'new',partsRecords:p.rows.length}))},null,2));
 if(apply && plans.length) {
  const directory=path.join(path.dirname(filename),'backups');mkdirSync(directory,{recursive:true});
  const backup=path.join(directory,`before-parts-sheets-${new Date().toISOString().replace(/[:.]/g,'-')}.sqlite`);await db.backup(backup);console.log(`Respaldo: ${backup}`);
  db.transaction(()=>{
   for(const plan of plans) {
    let draft=plan.before;
    if(draft && JSON.stringify(repository.draft(draft.id))!==JSON.stringify(draft)) throw new Error('Un borrador cambió durante la operación; no se guardó ningún cambio.');
    if(!draft) {
     if(db.prepare('SELECT 1 FROM chart_drafts WHERE chart_id=?').get(plan.company.chartId)) throw new Error('Se creó otro borrador mientras se preparaba la operación.');
     draft=chartService(db).createDraft(plan.company.chartId,{name:`Organigrama ${plan.company.name}`,mode:'master'});
    }
    const state=plan.state || prepare(draft,plan.company.name,plan.rows);
    recordDraft(db,draft,'Mantenimiento','Antes de incorporar REPUESTOS');
    db.prepare('UPDATE chart_drafts SET workspace_state_json=?,content_revision=content_revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(JSON.stringify(state),draft.id);
    recordDraft(db,repository.draft(draft.id),'Mantenimiento','REPUESTOS por área (datos maestros intactos)');
   }
  }).immediate();
 }
} finally {db.close();}
