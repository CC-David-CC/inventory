import '../src/styles/index.css';
import {store} from '../src/lib/store.js';
import {working} from '../src/lib/workspace.js';
import {buildBackup,validateBackup,BACKUP_APP} from '../src/lib/backup.js';
import {photoPath} from '../src/lib/photos.js';
import {mountShell} from '../src/ui/shell.js';
import {applyTheme} from '../src/ui/theme.js';
import {validateLocationLedger} from '../src/lib/project-ledger.js';

const backup=async()=>structuredClone(buildBackup(store,0,await store.loadAllArchives()));
const photoPaths=data=>[...new Set(data.products.filter(p=>p.imagePath).map(p=>{
  if(p.imagePath!==photoPath(p.id))throw Error('Invalid inventory photo.');return p.imagePath;
}))];
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
window.prepareWebOSProject=async(doc,identity,codec)=>{
  if(doc){
    if(doc.backup?.app!==BACKUP_APP || doc.backup.version!==1 || !validateBackup(doc.backup).ok || !Array.isArray(doc.journal))throw Error('Invalid inventory backup.');
    validateLocationLedger(doc.backup.data);
    const paths=photoPaths(doc.backup.data);
    if(!Array.isArray(doc.photos)||paths.length!==doc.photos.length||paths.some(p=>!doc.photos.some(r=>r.path===p)))throw Error('Invalid inventory photo collection.');
  }
  working.prepare(identity,doc?.journal||[],doc?codec.unpack(doc.photos,doc.files):new Map());
  await store.init();
  if(doc && JSON.stringify(canonical((await backup()).data))!==JSON.stringify(canonical(doc.backup.data)))throw Error('Inventory balances differ from the saved journal.');
  return {
    activate(change){applyTheme(store.settings.theme||'system');history.replaceState(null,'',location.pathname+'#/locations');mountShell(document.querySelector('#app'));
      store.addEventListener('change',change);},
    async snapshot(){const data=await backup(),photos=[];
      for(const path of photoPaths(data.data)){const blob=await working.photos.read(path);photos.push({path,type:blob.type,size:blob.size});}
      return {backup:data,journal:working.entries(),photos,files:await codec.pack(photos,path=>working.photos.read(path))};}
  };
};
