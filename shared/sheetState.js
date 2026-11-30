import {normalize} from './graph.js';
export function cardKey(node) {return node.employeeId ? `employee:${node.employeeId}` : `node:${node.id}`;}
export function usesPartsArea(company) {return ['INCAMOTORS','NOVAAUTOS'].includes(normalize(company).replace(/[^A-Z0-9]/g,''));}
export function businessMembers(graph,line,company='') {
 const areaBased=normalize(line)==='REPUESTOS' && usesPartsArea(company);
 return graph.nodes.filter(n=>n.type==='EMPLOYEE' && (!areaBased ? normalize(n.metadata?.businessLine)===normalize(line)
  : /\bREPUESTOS\b/.test(normalize(n.metadata?.area)) && (!n.metadata?.company || normalize(n.metadata.company).replace(/[^A-Z0-9]/g,'')===normalize(company).replace(/[^A-Z0-9]/g,''))));
}
export function businessLineNames(graph) {
 const names=new Map();
 for(const n of graph.nodes) if(n.type==='EMPLOYEE' && n.metadata?.businessLine && normalize(n.metadata.businessLine)!=='SOPORTE') names.set(normalize(n.metadata.businessLine),n.metadata.businessLine);
 names.set('VCE','VCE');
 return [...names.values()].sort((a,b)=>a.localeCompare(b,'es'));
}
