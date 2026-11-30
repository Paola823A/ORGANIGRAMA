export const CARD_TEXT_SIZES={heading:14,name:12,details:10};
export function cardTextMaxScale(node) {return Math.min(2,Math.max(1,Math.min(node.width/252,node.height/110)));}
export function fitCardText(article,maxScale=1) {
 const content=article?.querySelector('.card-content');if(!content || !content.clientHeight) return;
 let scale=maxScale;
 for(let i=0;i<35;i++) {
  article.style.setProperty('--card-text-scale',String(scale));
  const children=[...content.children],gap=parseFloat(getComputedStyle(content).rowGap)||0;
  const needed=children.reduce((sum,e)=>{const style=getComputedStyle(e);return sum+e.offsetHeight+(parseFloat(style.marginTop)||0)+(parseFloat(style.marginBottom)||0);},0)+Math.max(0,children.length-1)*gap;
  if(needed<=content.clientHeight+0.5 && children.every(e=>e.scrollWidth<=e.clientWidth+1)) break;
  scale*=0.94;
 }
}
