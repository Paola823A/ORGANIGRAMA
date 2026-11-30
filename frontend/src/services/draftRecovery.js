const prefix=(owner,id)=>`ain-board-recovery:v1:${encodeURIComponent(owner)}:${encodeURIComponent(id)}:`;
export function writeRecovery(storage,owner,id,body,activeSheet='') {
 const key=prefix(owner,id)+body.content_revision;
 const entry={version:1,body,activeSheet,updatedAt:Date.now()};
 storage.setItem(key,JSON.stringify(entry));return {key,entry};
}
export function readRecovery(storage,owner,id) {
 const entries=[];
 for(let i=0;i<storage.length;i++) {
  const key=storage.key(i);if(!key?.startsWith(prefix(owner,id))) continue;
  try {const entry=JSON.parse(storage.getItem(key));if(entry.version===1 && Number.isFinite(entry.updatedAt) && Number.isInteger(entry.body?.content_revision) && typeof entry.body.name==='string' && entry.body.name.trim() && entry.body.name.length<=200 && Array.isArray(entry.body.nodes) && Array.isArray(entry.body.edges)) entries.push({key,entry});}catch{/* Ignore corrupt local records; do not overwrite server data. */}
 }
 return entries.sort((a,b)=>b.entry.updatedAt-a.entry.updatedAt || b.entry.body.content_revision-a.entry.body.content_revision)[0] || null;
}
export function clearSavedRecovery(storage,key,body) {
 const value=storage.getItem(key);
 if(value && JSON.stringify(JSON.parse(value).body)===JSON.stringify(body)) storage.removeItem(key);
}
