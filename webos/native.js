import '../src/styles/index.css';
import {checkpointJournal,store} from '../src/lib/store.js';
import {working} from '../src/lib/workspace.js';
import {buildBackup,validateBackup,BACKUP_APP} from '../src/lib/backup.js';
import {photoPath} from '../src/lib/photos.js';
import {mountShell} from '../src/ui/shell.js';
import {applyTheme} from '../src/ui/theme.js';
import {validateLocationLedger} from '../src/lib/project-ledger.js';

const backup=async()=>structuredClone(buildBackup(store,0,await store.loadAllArchives()));
function photoPaths(data, restorePoints=[]) {
  const products = [data, ...restorePoints.map(point=>point.backup.data)].flatMap(book=>book.products || []);
  return [...new Set(products.filter(product=>product.imagePath).map(product=>{
    if (product.imagePath !== photoPath(product.id)) throw Error('Invalid inventory photo.');
    return product.imagePath;
  }))];
}
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
window.prepareWebOSProject=async(doc,identity,codec)=>{
  let rows=[];
  if(doc){
    if(doc.backup?.app!==BACKUP_APP || doc.backup.version!==1 || !validateBackup(doc.backup).ok)throw Error('Invalid inventory backup.');
    validateLocationLedger(doc.backup.data);
    if(Object.hasOwn(doc,'workspace')){
      if(Object.hasOwn(doc,'journal'))throw Error('Inventory file contains two working copies.');
      rows=checkpointJournal(doc);
    }else{
      if(!Array.isArray(doc.journal))throw Error('Invalid inventory journal.');
      rows=doc.journal;
    }
    const paths=photoPaths(doc.backup.data,doc.workspace?.restorePoints);
    if(!Array.isArray(doc.photos)||paths.length!==doc.photos.length||paths.some(p=>!doc.photos.some(r=>r.path===p)))throw Error('Invalid inventory photo collection.');
  }
  working.prepare(identity,rows,doc?codec.unpack(doc.photos,doc.files):new Map());
  await store.init();
  if(doc && JSON.stringify(canonical((await backup()).data))!==JSON.stringify(canonical(doc.backup.data)))throw Error('Inventory balances differ from the saved journal.');
  return {
    activate(change){applyTheme(store.settings.theme||'system');history.replaceState(null,'',location.pathname+'#/locations');mountShell(document.querySelector('#app'));
      store.addEventListener('change',change);},
    async snapshot(){const data=await backup(),workspace=await store.checkpointDrafts(),photos=[];
      for(const path of photoPaths(data.data,workspace.restorePoints)){const blob=await working.photos.read(path);photos.push({path,type:blob.type,size:blob.size});}
      return {backup:data,workspace,photos,files:await codec.pack(photos,path=>working.photos.read(path))};}
  };
};
