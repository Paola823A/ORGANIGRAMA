import {normalize} from '../../../shared/graph.js';
export function searchGraph(nodes,query) {
 const q=normalize(query);
 return q ? nodes.filter(n=>n.type!=='JUNCTION' && normalize(`${n.title || ''} ${n.subtitle || ''} ${n.metadata?.dni || ''} ${n.metadata?.area || ''} ${n.metadata?.branch || ''}`).includes(q)):[];
}
