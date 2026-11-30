<script setup>
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { onBeforeRouteLeave } from "vue-router";
import { api } from "../../services/api.js";
import { useCompanies } from "../../composables/useCompanies.js";
import { useEditor } from "../../composables/useEditor.js";
import { autoLayout, reflowVisibleGraph } from "../../services/layout.js";
import { graphAncestors, normalize, visibleGraph,validateGraph } from "../../../../shared/graph.js";
import GraphCanvas from "../../components/GraphCanvas.vue";
import NodeProperties from "../../components/NodeProperties.vue";
import { editorShortcut } from "../../services/editorShortcuts.js";
import { applyBrandTheme, companyTheme } from "../../../../shared/theme.js";
import { restoreCompactedPoint } from "../../services/compactLayout.js";
import { exportGraph } from "../../services/export.js";
import { selectedGraph } from "../../services/exportSelection.js";
import {boardFilterLabels,boardOptions,matchesBoard,positionCounts} from '../../services/boardFilters.js';
import {openWorkspace,updateWorkspace,workspaceView,serializeWorkspace,workspaceTabs,createSheet,renameSheet,duplicateSheet,deleteSheet,reorderSheet,copyBusinessSheetToGeneral} from '../../services/sheetWorkspace.js';
import {copyGeneralBusinessStructures} from '../../services/generalBusinessSheet.js';
import {searchGraph} from '../../services/graphSearch.js';
import {writeRecovery,readRecovery,clearSavedRecovery} from '../../services/draftRecovery.js';
import {useAuth} from '../../composables/useAuth.js';
const {user:editingUser,localMode:editingLocally}=useAuth();
const conflictingRecovery=ref(null);
let savingPromise=null;
function draftBody() {
 if(!draft.value || !workspace) return null;
 updateWorkspace(workspace,activeSheet.value,graph.value);
 return {...serializeWorkspace(workspace),name:draft.value.name,content_revision:draft.value.content_revision};
}
function persistRecovery() {
 if(!dirty.value) return null;
 if(!editingUser.value?.id && !editingLocally.value) return null;
 try {return writeRecovery(window.localStorage,editingUser.value?.id || 'local',draft.value.id,draftBody(),activeSheet.value);}
 catch {return null;}
}
function recoverOnOpen(value) {
 conflictingRecovery.value=null;
 try {
  const recovery=readRecovery(window.localStorage,editingUser.value?.id || 'local',value.id);
  if(!recovery) return;
  validateGraph(recovery.entry.body);
  if(recovery.entry.body.content_revision!==value.content_revision) {conflictingRecovery.value={...recovery,draftId:value.id};notice.value='Hay cambios locales recuperables de otra revisión. Puedes recuperarlos en un borrador aparte.';return;}
  draft.value={...value,name:recovery.entry.body.name};loadWorkspace({...value,...recovery.entry.body});
  const sheet=recovery.entry.activeSheet;
  if(sheet && workspace.sheets.some(s=>s.id===sheet && !s.deleted)) {activeSheet.value=sheet;editor.load(workspaceView(workspace,sheet,company.value?.name));}
  workspaceDirty.value=true;notice.value='Se recuperaron los cambios locales de la sesión anterior.';
 }catch(e){error.value=`No se pudo recuperar la copia local: ${e.message}`;}
}
async function recoverAsNewDraft() {
 if(!conflictingRecovery.value || conflictingRecovery.value.draftId!==draft.value?.id || busy.value) return;
 const recovery=conflictingRecovery.value;busy.value=true;error.value='';
 try {
  const created=await api(`/charts/${chartId.value}/drafts`,{method:'POST',body:{name:`${recovery.entry.body.name.slice(0,180)} (recuperado)`,mode:'empty'}});
  const value=await api(`/drafts/${created.id}`,{method:'PUT',body:{...recovery.entry.body,content_revision:created.content_revision,name:created.name}});
  clearSavedRecovery(window.localStorage,recovery.key,recovery.entry.body);
  draft.value=value;savedName.value=value.name;loadWorkspace(value);conflictingRecovery.value=null;await refreshLists();
 }catch(e){error.value=e.message;}finally{busy.value=false;}
}
let workspace=null;
const workspaceDirty=ref(false),allSheets=ref([]),archivedSheets=ref([]),sheetMenu=ref(null);
const sheetMenuPosition=ref({}),draggedSheet=ref(null),dropSheet=ref(null);
const generalCopySource=ref('');
const copyableBusinessSheets=computed(()=>allSheets.value.filter(s=>s.kind==='BUSINESS'));
function openGeneralCopy() {
 if(busy.value) return;
 generalCopySource.value=copyableBusinessSheets.value.find(s=>s.id===activeSheet.value)?.id || copyableBusinessSheets.value[0]?.id || '';
 sheetMenu.value=null;dialog.value='copyToGeneral';
}
async function copyIntoGeneral() {
 if(busy.value || !draft.value) return;
 const expectedDraft=draft.value.id,sourceId=generalCopySource.value;
 error.value='';
 try {
  // Persist earlier edits first so the history contains a recoverable state.
  if(dirty.value) await save();
  if(draft.value?.id!==expectedDraft) return;
  if(dirty.value) throw new Error('No se pudo guardar el estado anterior. No se copió la estructura.');
  await chooseSheet('');
  if(draft.value?.id!==expectedDraft || activeSheet.value) return;
  const result=copyBusinessSheetToGeneral(workspace,sourceId,company.value?.name);
  editor.commit(result.graph);workspaceRevision++;workspaceDirty.value=true;
  dialog.value='';await save();await nextTick();
  const first=displayed.value.nodes.find(n=>result.insertedIds.includes(n.id));
  if(first) {editor.selectNode(first.id);canvas.value?.center(first);}
  if(!dirty.value) notice.value=`Estructura de ${result.name} copiada en GENERAL. La hoja de origen se conserva.`;
 }catch(e){error.value=e.message;}
}
let suppressSheetClickUntil=0;
function dismissSheetMenu(event) {
 if(event.type==='keydown') {if(event.key==='Escape') sheetMenu.value=null;return;}
 if(!event.target.closest?.('.sheet-tab, .sheet-context-menu')) sheetMenu.value=null;
}
function clickSheet(sheet) {
 if(busy.value || Date.now()<suppressSheetClickUntil) return;
 sheetMenu.value=null;
 return chooseSheet(sheet.id);
}
function openSheetMenu(sheet,event) {
 if(busy.value || Date.now()<suppressSheetClickUntil) return;
 const wasOpen=sheetMenu.value===sheet.id;
 const rect=event.currentTarget.getBoundingClientRect();
 sheetMenuPosition.value={left:`${Math.max(8,Math.min(rect.left,window.innerWidth-200))}px`,bottom:`${window.innerHeight-rect.top+6}px`};
 sheetMenu.value=wasOpen ? null:sheet.id;
}
function startSheetDrag(sheet,event) {
 if(busy.value){event.preventDefault();return;}
 draggedSheet.value=sheet.id;sheetMenu.value=null;
 event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',sheet.id);
}
function endSheetDrag() {draggedSheet.value=null;dropSheet.value=null;suppressSheetClickUntil=Date.now()+250;}
async function dropOnSheet(sheet,event) {
 const id=draggedSheet.value;
 const rect=event.currentTarget.getBoundingClientRect();
 endSheetDrag();
 if(!workspace || busy.value || !id) return;
 if(reorderSheet(workspace,id,sheet.id,event.clientX>rect.left+rect.width/2)) {
  workspaceRevision++;workspaceDirty.value=true;refreshSheetTabs();await save();
 }
}
let workspaceRevision=0;
function refreshSheetTabs(){allSheets.value=workspaceTabs(workspace);archivedSheets.value=workspaceTabs(workspace,true);}
function loadWorkspace(value) {
 workspace=openWorkspace(applyBrandTheme(value,company.value?.name),company.value?.name);activeSheet.value='';workspaceDirty.value=!!value.workspaceState && workspace.sheets.length!==value.workspaceState.sheets.length;
 workspaceRevision++;refreshSheetTabs();editor.load(workspaceView(workspace,''));
}
const activeSheet=ref('');
const boardFilters=ref({businessLine:'',area:'',branch:'',position:''});
const toolsHidden=inject('boardToolsHidden',ref(false));
const exportingSelection = ref(false), exportProgress = ref('');
const { companies, companyId } = useCompanies(),
  editor = useEditor();
const { graph, selectedId, selectedIds, edgeId, selected, past, future } = editor;
const draft = ref(null),
  drafts = ref([]),
  versions = ref([]),
  savedName = ref(""),
  canvas = ref(null),
  busy = ref(false),
  error = ref(""),
  notice = ref(""),
  dialog = ref(""),
  newName = ref(""),
  mode = ref("master"),
  versionId = ref(""),
  nodeType = ref("POSITION"),
  groupTitle = ref(""),
  employeeQuery = ref(""),
  employeeStatus = ref("ACTIVE"),
  employeeCompanyId = ref(""),
  people = ref([]),
  peopleTotal = ref(0),
  peopleOffset = ref(0),
  sync = ref([]),
  syncIds = ref([]),
  syncTitles = ref(false),
  chosenEdge = ref(null);
const locateQuery = ref(""), locateOpen = ref(false);
const locateResults = computed(() => {
  return searchGraph(graph.value.nodes,locateQuery.value);
});
watch(() => draft.value?.id, () => {
  locateQuery.value = "";
  locateOpen.value = false;
});
function locateEmployee(node) {
  boardFilters.value={businessLine:'',area:'',branch:'',position:''};
  attempt(() => {
    const ancestors = graphAncestors(graph.value, node.id);
    if (graph.value.nodes.some((item) => ancestors.has(item.id) && item.collapsed)) {
      const expanded = { ...graph.value, nodes: graph.value.nodes.map((item) =>
        ancestors.has(item.id) ? { ...item, collapsed: false } : item,
      ) };
      editor.commit(expanded);
    }
    select(node.id);
    locateOpen.value = false;
    nextTick(() => canvas.value?.center(displayed.value.nodes.find((item) => item.id === node.id) || node));
  });
}
const company = computed(() =>
  companies.value.find((c) => c.id === companyId.value),
);
const brand = computed(()=>companyTheme(company.value?.name));
const chartId = computed(() => company.value?.chart_id);
const dirty = computed(
  () =>
    !!draft.value &&
    (workspaceDirty.value || editor.dirty.value || draft.value.name !== savedName.value),
);
const collapsed = computed(
  () => new Set(graph.value.nodes.filter((n) => n.collapsed).map((n) => n.id)),
);
const displayed = computed(() =>
  {
    const visible=visibleGraph(reflowVisibleGraph(graph.value, {}, collapsed.value), {}, collapsed.value);
    const actualFilters={...boardFilters.value,position:''};
    if(!Object.values(actualFilters).some(Boolean)) return visible;
    const ids=new Set();
    for(const node of visible.nodes) if(node.type==='EMPLOYEE' && matchesBoard(node,actualFilters)) {
      ids.add(node.id);
      for(const ancestor of graphAncestors(visible,node.id)) ids.add(ancestor);
    }
    const nodes=visible.nodes.filter(n=>ids.has(n.id));
    return {...visible,nodes,edges:visible.edges.filter(e=>ids.has(e.source)&&ids.has(e.target))};
  },
);
const filterOptions=computed(()=>boardOptions(graph.value.nodes,boardFilters.value));
const sheets=computed(()=>allSheets.value);
async function chooseSheet(line) {
 if(!workspace || line===activeSheet.value || busy.value) return;
 workspaceDirty.value=workspaceDirty.value || editor.dirty.value;
 updateWorkspace(workspace,activeSheet.value,graph.value);
 refreshSheetTabs();
 activeSheet.value=line;boardFilters.value={businessLine:'',area:'',branch:'',position:''};editor.selectNode(null);chosenEdge.value=null;
 editor.load(workspaceView(workspace,line,company.value?.name));
 await nextTick();canvas.value?.initialView();
}
async function sheetAction(action,id=activeSheet.value) {
 if(!workspace || busy.value) return;
 error.value='';
 try {
  updateWorkspace(workspace,activeSheet.value,graph.value);
  const sheet=workspace.sheets.find(s=>s.id===id);
  let target=activeSheet.value;
  if(action==='create' || action==='duplicate' || action==='rename') {
   const name=window.prompt(action==='rename' ? 'Nombre de la hoja':'Nombre de la nueva hoja',action==='duplicate' ? `${sheet.name} (copia)`:action==='rename' ? sheet.name:'');
   if(name===null) return;
   if(action==='create') target=createSheet(workspace,name).id;
   else if(action==='duplicate') target=duplicateSheet(workspace,id,name,company.value?.name).id;
   else renameSheet(workspace,id,name);
  }else if(action==='delete') {
   if(!window.confirm(`¿Eliminar la hoja «${sheet.name}»? No se eliminarán empleados ni otras hojas. El historial permite restaurar el estado anterior.`)) return;
   deleteSheet(workspace,id);if(target===id) target='';
  }else if(action==='archiveRestore') {sheet.kind='CUSTOM';target=id;}
  else if(action==='copyGeneral') {
   if(!window.confirm(`¿Copiar la estructura del General a «${sheet.name}»? Se reemplazará la distribución de esta hoja. El General y POST VENTA se conservan; puedes recuperar la distribución anterior desde Historial.`)) return;
   if(!copyGeneralBusinessStructures(workspace,company.value?.name,[id]).length) return;
   target=id;
  }
  workspaceRevision++;workspaceDirty.value=true;refreshSheetTabs();sheetMenu.value=null;activeSheet.value=target;
  editor.load(workspaceView(workspace,target,company.value?.name));
  await save();await nextTick();canvas.value?.initialView();
 }catch(e){error.value=e.message;}
}
const matchingPositions=computed(()=>boardFilters.value.position ? displayed.value.nodes.filter(n=>n.type==='EMPLOYEE' && matchesBoard(n,{position:boardFilters.value.position})).map(n=>n.id):[]);
const positionTotals=computed(()=>positionCounts(displayed.value.nodes,boardFilters.value));
watch(companyId,()=>{boardFilters.value={businessLine:'',area:'',branch:'',position:''};});
const pdfSelection = computed(()=>selectedGraph(displayed.value,selectedIds.value));
async function downloadSelection() {
  if(exportingSelection.value || !pdfSelection.value.nodes.length) return;
  const selection = JSON.parse(JSON.stringify(pdfSelection.value));
  exportingSelection.value=true;exportProgress.value='Preparando PDF…';error.value='';
  try {
    await exportGraph(selection,{format:'pdf',singlePage:true,company:company.value?.name || 'Organigrama',version:'Board_seleccion',
      hierarchy:graph.value,collapsed:collapsed.value,
      onProgress:(page,total)=>exportProgress.value=`Exportando página ${page} de ${total}…`});
    notice.value='PDF de la selección generado.';
  } catch(e) {error.value=`No se pudo exportar la selección. ${e.message}`;}
  finally {exportingSelection.value=false;exportProgress.value='';}
}
function attempt(fn) {
  error.value = "";
  try {
    return fn();
  } catch (e) {
    error.value = e.message;
  }
}
async function allowLeave() {
 if(!dirty.value) return true;
 persistRecovery();await save();
 return !dirty.value || window.confirm('No se pudo completar el guardado. ¿Deseas salir? Se intentará conservar la copia de recuperación local.');
}
onBeforeRouteLeave(() => allowLeave());
function beforeUnload(event) {
  if (dirty.value) {
    const recovery=persistRecovery();save({keepalive:true});
    if(!recovery) {event.preventDefault();event.returnValue='';}
  }
}
function saveWhenHidden() {
 if(document.visibilityState==='hidden' && dirty.value) {persistRecovery();save();}
}
function saveOnPageHide() {if(dirty.value) {persistRecovery();save({keepalive:true});}}
function copySelection() {
  const count = editor.copySelection();
  if (count) notice.value = `${count} ${count === 1 ? 'elemento copiado' : 'elementos copiados'}. Ctrl+V pega copias visuales.`;
}
function pasteSelection() {
  attempt(() => {
    const nodes = editor.paste();
    if (!nodes.length) return;
    chosenEdge.value = null;
    notice.value = "Copias pegadas. Las copias de personal no suman en los contadores.";
    nextTick(() => canvas.value?.center(displayed.value.nodes.find((node) => node.id === nodes[0].id) || nodes[0]));
  });
}
async function removeSelection() {
  if(busy.value) return;
  const ids=selectedIds.value.size ? selectedIds.value : new Set(selectedId.value ? [selectedId.value]:[]);
  const children=new Set(graph.value.edges.filter(e=>ids.has(e.source)&&!ids.has(e.target)).map(e=>e.target));
  if(ids.size && !window.confirm(`¿Eliminar ${ids.size} tarjeta(s) de esta hoja? ${children.size ? `Sus ${children.size} subordinados directos se conservarán sin estas conexiones.`:'Se eliminarán sus conexiones.'} El personal de la base y las otras hojas se conservan.`)) return;
  attempt(() => editor.remove());
  chosenEdge.value = null;
  if(editor.dirty.value && draft.value) await save();
}
function onEditorKey(event) {
  if (!draft.value || busy.value || dialog.value) return;
  const editingText = !!event.target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
  const action = editorShortcut(event, editingText);
  if (!action) return;
  if (action === "copy") {
    if (window.getSelection()?.toString() || (!selectedIds.value.size && !selectedId.value)) return;
    event.preventDefault();
    copySelection();
  } else if (action === "paste" && editor.clipboard.value) {
    event.preventDefault();
    pasteSelection();
  } else if (action === "remove" && (selectedIds.value.size || selectedId.value || edgeId.value)) {
    event.preventDefault();
    removeSelection();
  }
}
onMounted(() => {
  document.addEventListener('click',dismissSheetMenu);
  document.addEventListener('keydown',dismissSheetMenu);
  window.addEventListener("beforeunload", beforeUnload);
  document.addEventListener('visibilitychange',saveWhenHidden);
  window.addEventListener('pagehide',saveOnPageHide);
  window.addEventListener("keydown", onEditorKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('click',dismissSheetMenu);
  document.removeEventListener('keydown',dismissSheetMenu);
  window.removeEventListener("beforeunload", beforeUnload);
  document.removeEventListener('visibilitychange',saveWhenHidden);
  window.removeEventListener('pagehide',saveOnPageHide);
  window.removeEventListener("keydown", onEditorKey);
  clearTimeout(searchTimer);
});
let reverting = false,
  request = 0,
  draftLoadRequest = 0;
watch(
  chartId,
  async (next, previous) => {
    if (reverting) {
      reverting = false;
      return;
    }
    const proceed=previous ? await allowLeave():true;
    if(next!==chartId.value) return;
    if (!proceed) {
      reverting = true;
      companyId.value =
        companies.value.find((c) => c.chart_id === previous)?.id ||
        companyId.value;
      return;
    }
    const key = ++request;
    draftLoadRequest++;
    draft.value = null;
    editor.load({ nodes: [], edges: [] });
    drafts.value = [];
    versions.value = [];
    dialog.value = "";
    if (!next) return;
    busy.value = true;
    try {
      const [d, v] = await Promise.all([
        api(`/charts/${next}/drafts`),
        api(`/charts/${next}/versions`),
      ]);
      if (key !== request) return;
      drafts.value = d;
      versions.value = v;
      if (d.length) await openDraft(d[0].id, false);
    } catch (e) {
      error.value = e.message;
    } finally {
      if (key === request) busy.value = false;
    }
  },
  { immediate: true },
);
async function refreshLists() {
  const currentChart = chartId.value;
  const [nextDrafts, nextVersions] = await Promise.all([
    api(`/charts/${currentChart}/drafts`),
    api(`/charts/${currentChart}/versions`),
  ]);
  if (currentChart === chartId.value) {
    drafts.value = nextDrafts;
    versions.value = nextVersions;
  }
}
async function openDraft(id, guard = true, event = null) {
  const requestedChart=chartId.value;
  if (guard && !await allowLeave()) {
    if (event) event.target.value = draft.value?.id || "";
    return;
  }
  if(requestedChart!==chartId.value) return;
  busy.value = true;
  error.value = "";
  const key = ++draftLoadRequest,
    currentChart = chartId.value;
  try {
    const value = await api(`/drafts/${id}`);
    if (key !== draftLoadRequest || currentChart !== chartId.value) return;
    draft.value = value;
    savedName.value = value.name;
    loadWorkspace(value);
    recoverOnOpen(value);
    await nextTick();
    canvas.value?.initialView();
  } catch (e) {
    error.value = e.message;
  } finally {
    if (key === draftLoadRequest && currentChart === chartId.value)
      busy.value = false;
  }
}
function newDraft() {
  newName.value = `Organigrama ${company.value?.name || ""}`;
  mode.value = "master";
  versionId.value = versions.value[0]?.id || "";
  dialog.value = "new";
}
async function createDraft() {
  const requestedChart=chartId.value;
  if (!await allowLeave()) return;
  if(requestedChart!==chartId.value) return;
  busy.value = true;
  error.value = "";
  const creatingMode = mode.value;
  try {
    const value = await api(`/charts/${chartId.value}/drafts`, {
      method: "POST",
      body: {
        name: newName.value,
        mode: mode.value,
        versionId: versionId.value,
      },
    });
    if (value.chart_id !== chartId.value) return;
    draft.value = value;
    savedName.value = value.name;
    loadWorkspace(value);
    if (creatingMode === "master") editor.commit(autoLayout(graph.value));
    dialog.value = "";
    await refreshLists();
    await nextTick();
    canvas.value?.initialView();
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function save(options={}) {
 if(savingPromise) return savingPromise;
 savingPromise=performSave(options).finally(()=>{savingPromise=null;});return savingPromise;
}
async function performSave(options={}) {
  if (!draft.value || busy.value) return;
  busy.value = true;
  error.value = "";
  const savingId = draft.value.id;
  const savingSheet=activeSheet.value;
  const savingWorkspaceRevision=workspaceRevision;
  const submittedGraph = JSON.stringify(graph.value);
  try {
    const payload=draftBody();
    const recovery=persistRecovery();
    if(options.keepalive && new Blob([JSON.stringify(payload)]).size>60000) return;
    const value = await api(`/drafts/${draft.value.id}`, {
      method: "PUT",
      ...(options.keepalive ? {keepalive:true}:{}),
      body: {
        ...payload,
        name: draft.value.name,
        content_revision: draft.value.content_revision,
      },
    });
    if (draft.value?.id !== savingId) return;
    draft.value = { ...value, name: draft.value.name };
    savedName.value = value.name;
    if(activeSheet.value===savingSheet) editor.saved.value = submittedGraph;
    workspaceDirty.value=activeSheet.value!==savingSheet || workspaceRevision!==savingWorkspaceRevision;
    autosaveBlocked=false;
    if(recovery) {try {clearSavedRecovery(window.localStorage,recovery.key,payload);}catch{/* Retain local recovery if storage is unavailable. */}}
    notice.value = "Borrador guardado.";
    await refreshLists();
  } catch (e) {
    autosaveBlocked=true;
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
const historyEntries=ref([]),historyOpen=ref(false);
let autosaveTimer,pollTimer,autosaveBlocked=false;
watch(()=>draft.value?.id,()=>{autosaveBlocked=false;});
onMounted(()=>{autosaveTimer=setInterval(()=>{if(dirty.value && !busy.value && !autosaveBlocked) save();},20*60*1000);});
watch([()=>editor.graph.value,()=>draft.value?.name,()=>activeSheet.value,()=>workspaceDirty.value],()=>{if(dirty.value) persistRecovery();},{flush:'post'});
async function openHistory() {
  error.value='';
  try {historyEntries.value=await api(`/drafts/${draft.value.id}/history`);historyOpen.value=true;}
  catch(e){error.value=e.message;}
}
async function restoreHistory(entry) {
  if(busy.value || !window.confirm(`¿Restaurar el estado de ${entry.actor_name} del ${entry.created_at}? Los cambios actuales sin guardar se descartarán.`)) return;
  busy.value=true;error.value='';
  try {
    const value=await api(`/drafts/${draft.value.id}/history/${entry.id}/restore`,{method:'POST',body:{content_revision:draft.value.content_revision}});
    draft.value=value;savedName.value=value.name;loadWorkspace(value);historyOpen.value=false;notice.value='Estado restaurado.';
  }catch(e){error.value=e.message;}finally{busy.value=false;}
}
onMounted(()=>{pollTimer=setInterval(async()=>{
  if(!draft.value || busy.value) return;
  if(dirty.value) return;
  const id=draft.value.id;
  try {
    const value=await api(`/drafts/${id}`);
    if(draft.value?.id===id && !dirty.value && !busy.value && value.content_revision!==draft.value.content_revision) {
      draft.value=value;savedName.value=value.name;loadWorkspace(value);notice.value='Board actualizado con los cambios de la base o de otro editor.';
    }
  }catch{/* Los errores de sesión se gestionan en el cliente API. */}
},6000);});
onBeforeUnmount(()=>{clearInterval(autosaveTimer);clearInterval(pollTimer);});
async function publish() {
  if (dirty.value) {
    error.value = "Guarda los cambios antes de publicar.";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    const v = await api(`/drafts/${draft.value.id}/publish`, {
      method: "POST",
      body: { content_revision: draft.value.content_revision },
    });
    notice.value = `Versión V${v.version_number} publicada. Ya está disponible en Organigrama.`;
    await refreshLists();
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function addManual(grouping = false) {
  const node = {
    id: crypto.randomUUID(),
    type: nodeType.value,
    employeeId: null,
    title: {
      GROUP: "Nuevo grupo",
      POSITION: "Puesto vacante",
      BUSINESS_LINE: "Línea de negocio",
      BRANCH: "Nueva sede",
      AREA: "Nueva área",
      CUSTOM: "Título personalizado",
    }[nodeType.value],
    subtitle: "",
    position: {
      x: 100 + (graph.value.nodes.length % 5) * 40,
      y: 100 + (graph.value.nodes.length % 5) * 40,
    },
    width: 252,
    height: grouping ? 60 : 110,
    style: {
      backgroundColor: grouping ? "#fbfcfd" : "#f3f3fa",
      textColor: grouping ? brand.value.headingColor : "#243247",
      borderColor: brand.value.color,
      borderStyle: "solid",
      ...(grouping ? { textAlign: "center" } : {}),
    },
    collapsed: false,
    siblingOrder: graph.value.nodes.length,
    metadata: {
      autrisaTheme: 1, brandTheme: brand.value.key, brandPalette: 2,
      company: company.value?.name || "",
      businessLine: "",
      branch: "",
      area: "",
    },
  };
  if (grouping && groupTitle.value.trim()) node.title = groupTitle.value.trim();
  attempt(() => {
    editor.addNode(node);
    dialog.value = "";
    nextTick(() => canvas.value?.center(node));
  });
}
async function searchEmployees() {
  error.value = "";
  const key = ++searchRequest;
  try {
    const result = await api(
      `/employees?status=${employeeStatus.value}&companyId=${encodeURIComponent(employeeCompanyId.value)}&q=${encodeURIComponent(employeeQuery.value)}&limit=30&offset=${peopleOffset.value}`,
    );
    if (key === searchRequest) {
      people.value = result.items;
      peopleTotal.value = result.total;
    }
  } catch (e) {
    if (key === searchRequest) error.value = e.message;
  }
}
let searchTimer,
  searchRequest = 0;
watch([employeeQuery, employeeStatus, employeeCompanyId], () => {
  peopleOffset.value = 0;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(searchEmployees, 250);
});
function addEmployee(e) {
  const node = {
    id: crypto.randomUUID(),
    type: "EMPLOYEE",
    employeeId: e.id,
    title: e.full_name,
    subtitle: e.position_name,
    position: { x: 100, y: 100 },
    width: 252,
    height: 110,
    style: {
      backgroundColor: "#ffffff",
      textColor: "#243247",
      borderColor: brand.value.color,
      borderStyle: e.employment_status === "CEASED" ? "dashed" : "solid",
    },
    collapsed: false,
    siblingOrder: graph.value.nodes.length,
    metadata: {
      company: e.company,
      businessLine: e.business_line,
      branch: e.branch,
      area: e.area,
      dni: e.dni,
      employmentStatus: e.employment_status,
      autrisaTheme: 1, brandTheme: brand.value.key, brandPalette: 2,
      hierarchyStatus: e.hierarchy_status || "EMPTY",
    },
  };
  attempt(() => {
    editor.addNode(node);
    notice.value = "Tarjeta incorporada.";
    nextTick(() => canvas.value?.center(node));
  });
}
function select(id, additive = false) {
  if(id && graph.value.nodes.find(n=>n.id===id)?.metadata?.pendingReview) attempt(()=>editor.commit({...graph.value,nodes:graph.value.nodes.map(n=>n.id===id ? {...n,metadata:{...n.metadata,pendingReview:false}}:n)}));
  editor.selectNode(id, additive);
  chosenEdge.value = null;
}
function selectEdge(id) {
  editor.selectNode(null);
  edgeId.value = id;
  selectedId.value = null;
  chosenEdge.value = JSON.parse(
    JSON.stringify(graph.value.edges.find((e) => e.id === id)),
  );
}
function move(id, position, slide) {
  const original = graph.value.nodes.find((node) => node.id === id);
  const rendered = displayed.value.nodes.find((node) => node.id === id);
  const authored = original && rendered ? {
    x: position.x + original.position.x - rendered.position.x,
    y: position.y + original.position.y - rendered.position.y,
  } : position;
  attempt(() => editor.moveNode(id, authored, slide));
}
function toggle(id) {
  const n = graph.value.nodes.find((n) => n.id === id);
  attempt(() => editor.updateNode({ ...n, collapsed: !n.collapsed }));
}
function splitVisibleEdge(id, position, direction) {
  const authored = restoreCompactedPoint(graph.value, {}, collapsed.value, position);
  attempt(() => { editor.splitEdge(id, authored, direction); chosenEdge.value = null; });
}
function moveMany(moves) {
  const originals = new Map(graph.value.nodes.map((node) => [node.id, node]));
  const rendered = new Map(displayed.value.nodes.map((node) => [node.id, node]));
  attempt(() => editor.moveNodes(moves.map(({ id, position }) => ({ id, position: {
    x: position.x + originals.get(id).position.x - rendered.get(id).position.x,
    y: position.y + originals.get(id).position.y - rendered.get(id).position.y,
  } }))));
}
function layout(root = null) {
  attempt(() => {
    editor.commit(autoLayout(graph.value, root));
    nextTick(() => canvas.value?.fit());
  });
}
function applyEdge() {
  attempt(() => {
    const edges = graph.value.edges.map((e) =>
      e.id === chosenEdge.value.id ? chosenEdge.value : e,
    );
    editor.commit({ ...graph.value, edges });
  });
}
async function openSync() {
  busy.value = true;
  error.value = "";
  try {
    sync.value = await api(`/drafts/${draft.value.id}/sync-preview`,{method:'POST',body:{nodes:graph.value.nodes}});
    syncIds.value = [];
    syncTitles.value = false;
    dialog.value = "sync";
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function applySync() {
  attempt(() => {
    const byId = new Map(
      sync.value
        .filter((s) => syncIds.value.includes(s.nodeId))
        .map((s) => [s.nodeId, s.employee]),
    );
    const nodes = graph.value.nodes.map((n) => {
      const e = byId.get(n.id);
      if (!e) return n;
      return {
        ...n,
        ...(syncTitles.value
          ? { title: e.full_name, subtitle: e.position_name }
          : {}),
        metadata: {
          ...n.metadata,
          company: e.company,
          businessLine: e.business_line,
          branch: e.branch,
          area: e.area,
          dni: e.dni,
          employmentStatus: e.employment_status,
          hierarchyStatus: e.hierarchy_status || "EMPTY",
        },
      };
    });
    editor.commit({ ...graph.value, nodes });
    dialog.value = "";
    notice.value =
      "Sincronización aplicada al borrador local. Guarda para persistir.";
  });
}
</script>
<template>
  <section class="chart-module">
    <div v-if="error" class="alert error" role="alert">{{ error }}</div>
    <div v-if="conflictingRecovery && conflictingRecovery.draftId===draft?.id" class="alert" role="status">Hay cambios locales de otra revisión. <button :disabled="busy" @click="recoverAsNewDraft">Recuperar en un nuevo borrador</button></div>
    <div v-if="notice" class="alert success" role="status">
      {{ notice
      }}<button
        class="dismiss"
        @click="notice = ''"
        aria-label="Cerrar mensaje"
      >
        ×
      </button>
    </div>
    <div v-show="!toolsHidden" class="module-toolbar">
      <div class="toolbar-group">
        <span class="eyebrow">BORRADOR</span
        ><select
          aria-label="Seleccionar borrador"
          :value="draft?.id || ''"
          @change="openDraft($event.target.value, true, $event)"
          :disabled="busy || !drafts.length"
        >
          <option v-if="!drafts.length" value="">Sin borradores</option>
          <option v-for="d in drafts" :key="d.id" :value="d.id">
            {{ d.name }}
          </option></select
        ><span v-if="draft" class="badge" :class="{ warning: dirty }">{{
          dirty ? "Sin guardar" : "Guardado"
        }}</span>
      </div>
      <div class="toolbar-group">
        <button @click="newDraft" :disabled="!chartId || busy">+ Nuevo</button
        ><button @click="save" :disabled="!draft || busy">
          Guardar borrador</button
        ><button
          class="primary"
          @click="publish"
          :disabled="!draft || dirty || busy"
        >
          Publicar versión
        </button>
      </div>
    </div>
    <template v-if="draft">
      <div v-show="!toolsHidden" class="editor-tools">
        <div class="search-box editor-person-search" @keydown.esc="locateOpen = false">
          <input v-model="locateQuery" type="search"
            aria-label="Ubicar tarjetas y agrupadores en Board" placeholder="Buscar personal o agrupador…"
            @focus="locateOpen = true" @input="locateOpen = true"
            @keydown.enter.prevent="locateResults.length && locateEmployee(locateResults[0])" />
          <div v-if="locateQuery && locateOpen" class="search-results">
            <button v-for="node in locateResults" :key="node.id" @click="locateEmployee(node)">
              <strong>{{ node.title }}</strong>
              <small>{{ node.type==='EMPLOYEE' ? node.metadata?.dni || 'Sin DNI' : 'Agrupador / tarjeta' }} · {{ node.subtitle }}</small>
              <small>{{ node.metadata?.branch }} · Tarjeta {{ node.id.slice(0, 8) }}</small>
            </button>
            <p v-if="!locateResults.length">No hay tarjetas ni agrupadores con esos datos.</p>
            <small>Selecciona para centrar y editar. Las ramas necesarias se expandirán.</small>
          </div>
        </div>
        <input
          class="draft-name"
          v-model="draft.name"
          maxlength="200"
          aria-label="Nombre del borrador"
        /><button @click="nodeType = 'POSITION'; dialog = 'manual'">+ Tarjeta</button>
        <button @click="nodeType = 'BUSINESS_LINE'; groupTitle = ''; dialog = 'grouping'">+ Agrupador</button
        ><button
          @click="
            dialog = 'employees';
            searchEmployees();
          "
        >
          + Empleado</button
        ><button @click="layout()">Distribuir</button
        ><button
          @click="attempt(editor.undo)"
          :disabled="!past.length"
          title="Deshacer"
        >
          ↶</button
        ><button
          @click="attempt(editor.redo)"
          :disabled="!future.length"
          title="Rehacer"
        >
          ↷</button
        ><button @click="openSync" :disabled="busy">Sincronizar datos</button>
        <button @click="openHistory" :disabled="busy">Historial</button>
      <div class="board-inline-filters" aria-label="Filtros del Board">
        <select v-for="(label,key) in boardFilterLabels" :key="key" v-model="boardFilters[key]" :aria-label="label"><option value="">{{ label }} · todos</option><option v-for="value in filterOptions[key]" :key="value" :value="value">{{ key==='position' ? `${value.toLocaleUpperCase('es')} · ${positionTotals[value] || 0} personas` : value }}</option></select>
        <button @click="boardFilters={businessLine:'',area:'',branch:'',position:''}">Limpiar filtros</button>
        <button @click="downloadSelection" :disabled="exportingSelection || !pdfSelection.nodes.length" title="Descargar las tarjetas seleccionadas en PDF">{{ exportingSelection ? 'Generando PDF…' : `PDF selección (${pdfSelection.nodes.length})` }}</button>
        <span v-if="exportProgress" role="status" aria-live="polite">{{ exportProgress }}</span>
      </div>
      </div>
      <div v-if="historyOpen" class="modal-backdrop" @click.self="historyOpen=false">
        <section class="modal" role="dialog" aria-modal="true" aria-label="Historial del Board">
          <h2>Historial</h2><button @click="historyOpen=false">Cerrar</button>
          <p v-if="!historyEntries.length">Todavía no hay cambios registrados.</p>
          <div v-for="entry in historyEntries" :key="entry.id" class="user-row"><div><strong>{{ entry.actor_name }}</strong><small>{{ entry.action }} · {{ entry.created_at }} UTC</small></div><button :disabled="busy" @click="restoreHistory(entry)">Restaurar</button></div>
        </section>
      </div>
      <div class="editor-workspace">
        <GraphCanvas
          ref="canvas"
          :graph="displayed"
          :highlight-ids="matchingPositions"
          :hierarchy-graph="graph"
          editable
          :collapsed="collapsed"
          :selected-id="selectedId"
          :selected-ids="[...selectedIds]"
          @select="select"
          @select-many="(ids) => { editor.selectNodes(ids); chosenEdge = null; }"
          @select-edge="selectEdge"
          @move="move"
          @move-many="moveMany"
          @toggle="toggle"
          @split-edge="splitVisibleEdge"
          @connect="(c) => attempt(() => editor.connect(c, null, { color: brand.lineColor, brandTheme: brand.key, brandPalette: 2 }))"
          @reconnect="
            (v) => attempt(() => editor.connect(v.connection, v.edge.id))
          "
        />
        <aside v-if="selectedIds.size > 1" class="properties-panel">
          <h3>{{ selectedIds.size }} elementos seleccionados</h3>
          <p class="muted small">Arrastra cualquiera para moverlos juntos. Ctrl + clic añade o quita una tarjeta. También puedes seleccionar dibujando un rectángulo tras hacer doble clic en el fondo.</p>
          <button class="full-width" @click="select(null)">Quitar selección</button>
          <button class="full-width" @click="copySelection">Copiar selección · Ctrl+C</button>
          <button class="full-width" @click="pasteSelection" :disabled="!editor.clipboard.value">Pegar copias visuales · Ctrl+V</button>
          <button class="danger full-width" @click="removeSelection">Eliminar selección · Supr</button>
        </aside>
        <NodeProperties
          :node="selected"
          @save="(n) => attempt(() => editor.updateNode(n))"
          @duplicate="attempt(editor.duplicate)"
          @promote="(node) => attempt(() => editor.promoteVisualCopy(node))"
          @remove="removeSelection"
          @layout="layout(selectedId)"
        />
        <aside v-if="chosenEdge && !selected" class="properties-panel">
          <h3>Conexión visual</h3>
          <p class="muted small">Haz doble clic en la línea para insertar un punto de unión.</p>
          <label>Salida<select :value="chosenEdge.style.sourceHandle || 'source-bottom'" @change="chosenEdge.style.sourceHandle = $event.target.value">
            <option value="source-bottom">Inferior</option><option value="source-top">Superior</option>
            <option value="source-left">Lateral izquierdo</option><option value="source-right">Lateral derecho</option>
          </select></label>
          <label>Entrada<select :value="chosenEdge.style.targetHandle || 'target-top'" @change="chosenEdge.style.targetHandle = $event.target.value">
            <option value="target-top">Superior</option><option value="target-bottom">Inferior</option>
            <option value="target-left">Lateral izquierdo</option><option value="target-right">Lateral derecho</option>
          </select></label>
          <label
            >Padre<select v-model="chosenEdge.source">
              <option v-for="n in graph.nodes" :key="n.id" :value="n.id">
                {{ n.title }}
              </option>
            </select></label
          ><label
            >Subordinado<select v-model="chosenEdge.target">
              <option v-for="n in graph.nodes" :key="n.id" :value="n.id">
                {{ n.title }}
              </option>
            </select></label
          ><label
            >Color<input type="color" v-model="chosenEdge.style.color" /></label
          ><label
            >Grosor<input
              type="number"
              min="1"
              max="10"
              step="0.5"
              v-model.number="chosenEdge.style.width" /></label
          ><label
            >Línea<select v-model="chosenEdge.style.lineType">
              <option value="solid">Continua</option>
              <option value="dashed">Discontinua</option>
            </select></label
          ><button class="primary full-width" @click="applyEdge">
            Aplicar conexión</button
          ><button
            class="danger full-width"
            @click="
              attempt(editor.remove);
              chosenEdge = null;
            "
          >
            Desconectar
          </button>
        </aside>
      </div>
      <nav class="business-sheet-tabs" aria-label="Hojas de Board" role="tablist">
        <div class="sheet-tab"><button role="tab" :disabled="busy" :aria-selected="!activeSheet" aria-haspopup="menu" :aria-expanded="sheetMenu==='__general__'" :class="{active:!activeSheet}" @click="sheetMenu=null;chooseSheet('')" @contextmenu.prevent="openSheetMenu({id:'__general__'},$event)">GENERAL</button></div>
        <div v-for="sheet in sheets" :key="sheet.id" class="sheet-tab" :class="{'sheet-drop-target':dropSheet===sheet.id}" @dragover.prevent="dropSheet=sheet.id" @dragleave="dropSheet=null" @drop.prevent="dropOnSheet(sheet,$event)">
          <button role="tab" :disabled="busy" :draggable="!busy" :aria-selected="activeSheet===sheet.id" aria-haspopup="menu" :aria-expanded="sheetMenu===sheet.id" :class="{active:activeSheet===sheet.id}" @click="clickSheet(sheet)" @contextmenu.prevent="openSheetMenu(sheet,$event)" @dragstart="startSheetDrag(sheet,$event)" @dragend="endSheetDrag">{{ sheet.name }}</button>
        </div>
        <button :disabled="busy" aria-label="Crear nueva hoja" @click="sheetAction('create')">+</button>
      </nav>
      <Teleport to="body"><div v-if="sheetMenu" class="sheet-context-menu" :style="sheetMenuPosition" role="menu" aria-label="Opciones de hoja">
        <template v-if="sheetMenu==='__general__'">
          <button role="menuitem" :disabled="!copyableBusinessSheets.length || busy" @click="openGeneralCopy">Copiar estructura de línea de negocio…</button>
        </template>
        <template v-else>
        <button role="menuitem" @click="sheetAction('rename',sheetMenu)">Renombrar hoja</button>
        <button role="menuitem" @click="sheetAction('duplicate',sheetMenu)">Duplicar hoja</button>
        <button v-if="sheets.some(s=>s.id===sheetMenu && s.kind==='BUSINESS' && normalize(s.businessLine || s.name)!=='POST VENTA' && normalize(s.name)!=='POST VENTA')" role="menuitem" @click="sheetAction('copyGeneral',sheetMenu)">Copiar estructura del General</button>
        <button role="menuitem" @click="sheetAction('delete',sheetMenu)">Eliminar hoja</button>
        </template>
      </div></Teleport>
      <div v-if="dialog==='copyToGeneral'" class="modal-backdrop" @click.self="!busy && (dialog='')" @keydown.esc="!busy && (dialog='')">
        <form class="modal" role="dialog" aria-modal="true" aria-labelledby="copy-general-title" @submit.prevent="copyIntoGeneral">
          <h2 id="copy-general-title">Copiar estructura a GENERAL</h2>
          <div v-if="error" class="alert error" role="alert">{{ error }}</div>
          <label>Línea de negocio<select v-model="generalCopySource" required :disabled="busy"><option v-for="sheet in copyableBusinessSheets" :key="sheet.id" :value="sheet.id">{{ sheet.name }}</option></select></label>
          <p>Se añadirá un bloque independiente debajo del organigrama actual, conservando las tarjetas, conexiones y distribución de la línea elegida. GENERAL y la hoja de origen no perderán sus elementos. Las personas repetidas se cuentan una sola vez.</p>
          <div class="property-actions"><button type="button" :disabled="busy" @click="dialog=''">Cancelar</button><button type="submit" class="primary" :disabled="busy || !generalCopySource">Copiar a GENERAL</button></div>
        </form>
      </div>
      <details v-if="archivedSheets.length"><summary>Estructuras archivadas</summary><button v-for="sheet in archivedSheets" :key="sheet.id" :disabled="busy" @click="sheetAction('archiveRestore',sheet.id)">Recuperar {{ sheet.name }} como hoja personalizada</button></details>
    </template>
    <div v-else class="empty-state">
      <div class="empty-symbol">◇</div>
      <h2>
        {{
          busy ? "Cargando organigrama…" : "Un espacio para organizar tu equipo"
        }}
      </h2>
      <p>
        {{
          chartId
            ? "Crea un borrador desde la base de personal, una versión publicada o un lienzo vacío."
            : "Importa la base de personal para empezar a crear organigramas."
        }}
      </p>
      <button v-if="chartId" class="primary" @click="newDraft" :disabled="busy">
        Crear organigrama</button
      ><RouterLink v-else to="/upload" class="button primary"
        >Ir a Upload</RouterLink
      >
    </div>
    <div v-if="dialog && dialog!=='copyToGeneral'" class="modal-backdrop" @click.self="dialog = ''">
      <section
        class="modal"
        role="dialog"
        aria-modal="true"
        :aria-label="
          dialog === 'employees' ? 'Buscar empleados' : 'Configurar borrador'
        "
      >
        <button class="modal-close" aria-label="Cerrar" @click="dialog = ''">
          ×
        </button>
        <form v-if="dialog === 'new'" @submit.prevent="createDraft">
          <h2>Nuevo borrador</h2>
          <p>Elige un punto de partida para {{ company?.name }}.</p>
          <label
            >Nombre<input v-model="newName" maxlength="200" required /></label
          ><label
            >Origen<select v-model="mode">
              <option value="master">
                Jerarquía maestra de empleados activos
              </option>
              <option value="empty">Lienzo vacío</option>
              <option value="version" :disabled="!versions.length">
                Versión publicada
              </option>
            </select></label
          ><label v-if="mode === 'version'"
            >Versión<select v-model="versionId" required>
              <option v-for="v in versions" :key="v.id" :value="v.id">
                V{{ v.version_number }}
              </option>
            </select></label
          ><button class="primary full-width" :disabled="busy">
            Crear borrador
          </button>
        </form>
        <form v-if="dialog === 'manual'" @submit.prevent="addManual(false)">
          <h2>Agregar tarjeta</h2>
          <label
            >Tipo<select v-model="nodeType">
              <option value="POSITION">Puesto / vacante</option>
            </select></label>
          <p>Una vacante no representa personal de la base y no se incluye en los contadores.</p>
          <button class="primary full-width">Crear tarjeta</button>
        </form>
        <form v-if="dialog === 'grouping'" @submit.prevent="addManual(true)">
          <h2>Crear agrupador</h2>
          <p>Encabezado con línea y control para mostrar u ocultar su contenido. Conéctalo con las tarjetas que agrupa.</p>
          <label>Tipo<select v-model="nodeType">
              <option value="BUSINESS_LINE">Línea de negocio</option>
              <option value="BRANCH">Sede</option>
              <option value="AREA">Área</option>
              <option value="GROUP">Grupo o división</option>
              <option value="CUSTOM">Título personalizado</option>
            </select></label
          ><label>Título<input v-model="groupTitle" maxlength="500" placeholder="Por ejemplo: AREQUIPA, ITV o SEDES" required /></label>
          <button class="primary full-width">Crear agrupador</button>
        </form>
        <template v-if="dialog === 'employees'"
          ><h2>Incorporar empleado</h2>
          <p>Selecciona la empresa de origen. Puedes incorporar personal de otra empresa a este organigrama.</p>
          <label for="employee-company">Empresa de origen</label>
          <select id="employee-company" v-model="employeeCompanyId">
            <option value="">Todas las empresas</option>
            <option v-for="company in companies" :key="company.id" :value="company.id">{{ company.name }}</option>
          </select>
          <input
            v-model="employeeQuery"
            aria-label="Buscar empleados"
            placeholder="Nombre, DNI o puesto"
          /><select v-model="employeeStatus" aria-label="Estado del empleado">
            <option value="ACTIVE">Activos</option>
            <option value="CEASED">Cesados</option>
            <option value="ABSENT">Ausentes de la última base</option>
          </select>
          <div class="people-list">
            <div v-for="e in people" :key="e.id">
              <div>
                <strong>{{ e.full_name }}</strong
                ><small>{{ e.position_name }} · {{ e.company }}</small
                ><small
                  >{{ e.dni || "Sin documento" }} ·
                  {{ e.employment_status }}</small
                >
              </div>
              <button @click="addEmployee(e)">Agregar</button>
            </div>
            <p v-if="!people.length">No hay resultados.</p>
          </div>
          <div class="pagination">
            <button
              :disabled="!peopleOffset"
              @click="
                peopleOffset -= 30;
                searchEmployees();
              "
            >
              Anterior</button
            ><span>{{ peopleTotal }} resultados</span
            ><button
              :disabled="peopleOffset + 30 >= peopleTotal"
              @click="
                peopleOffset += 30;
                searchEmployees();
              "
            >
              Siguiente
            </button>
          </div></template
        >
        <template v-if="dialog === 'sync'"
          ><h2>Sincronizar datos maestros</h2>
          <p>
            Selecciona qué tarjetas actualizar. Las posiciones, estilos y
            conexiones se conservan.
          </p>
          <p v-if="!sync.length">
            No hay diferencias con los datos maestros guardados.
          </p>
          <div class="people-list">
            <label v-for="s in sync" :key="s.nodeId" class="sync-row"
              ><input
                type="checkbox"
                :value="s.nodeId"
                v-model="syncIds"
              /><span
                ><strong>{{ s.currentTitle }}</strong
                ><small>Actual: {{ s.currentSubtitle }}</small
                ><small
                  >Base: {{ s.employee.full_name }} ·
                  {{ s.employee.position_name }}</small
                ><small
                  >{{ s.employee.company }} · {{ s.employee.branch }} ·
                  {{ s.employee.employment_status }}</small
                ></span
              ></label
            >
          </div>
          <label class="check-line"
            ><input type="checkbox" v-model="syncTitles" />Actualizar también
            título y subtítulo de las tarjetas seleccionadas (reemplaza su texto
            personalizado).</label
          ><button
            class="primary full-width"
            :disabled="!syncIds.length"
            @click="applySync"
          >
            Aplicar a {{ syncIds.length }} tarjetas
          </button></template
        >
      </section>
    </div>
  </section>
</template>
