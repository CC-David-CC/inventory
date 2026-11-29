const journal=new Map(),images=new Map();
export const working={
  identity:null,
  prepare(identity,rows,files){
    journal.clear();
    images.clear();
    this.identity={username:identity.displayName,uuid:identity.owner};
    for(const pair of rows){
      if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||!pair[0].startsWith('inv:')||journal.has(pair[0]))
        throw Error('Invalid inventory journal record.');
      journal.set(pair[0],pair[1]);
    }
    for(const [path,blob] of files)images.set(path,blob);
  },
  read:key=>structuredClone(journal.get(key)??null),
  write:(key,value)=>{journal.set(key,structuredClone(value));},
  remove:key=>{journal.delete(key);},
  list:prefix=>[...journal].filter(([key])=>key.startsWith(prefix)).map(([key,value])=>({key,value:structuredClone(value)})),
  entries:()=>structuredClone([...journal]),
  photos:{async read(path){if(!images.has(path))throw Error('Missing inventory photo.');return images.get(path);},
    async write(path,blob){images.set(path,blob);},async delete(path){images.delete(path);}},
};
