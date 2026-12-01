const fs=require('node:fs');
const path=require('node:path');

function removeOwnedTree(root,target) {
  const base=path.resolve(root),resolved=path.resolve(target);
  if(!resolved.startsWith(base+path.sep))throw new Error('CLEANUP_PATH_INVALID');
  if(!fs.existsSync(resolved))return;
  const stat=fs.lstatSync(resolved);
  if(stat.isSymbolicLink()||!fs.realpathSync(resolved).startsWith(fs.realpathSync(base)+path.sep))throw new Error('CLEANUP_REPARSE_POINT');
  if(stat.isDirectory()) {
    for(const entry of fs.readdirSync(resolved))removeOwnedTree(base,path.join(resolved,entry));
    fs.rmdirSync(resolved);
  } else fs.unlinkSync(resolved);
}
function cleanupLocal(directory,purge=false) {
  const root=path.resolve(directory);
  if(!fs.existsSync(root))return;
  if(fs.lstatSync(root).isSymbolicLink())throw new Error('CLEANUP_REPARSE_POINT');
  // Validate the whole requested tree before changing anything.
  const targets=purge?fs.readdirSync(root):['device.bin','logs','Cache','Code Cache','GPUCache','DawnCache'];
  function validate(target) {
    if(!fs.existsSync(target))return;
    if(fs.lstatSync(target).isSymbolicLink()||!fs.realpathSync(target).startsWith(fs.realpathSync(root)+path.sep))throw new Error('CLEANUP_REPARSE_POINT');
    if(fs.lstatSync(target).isDirectory())for(const name of fs.readdirSync(target))validate(path.join(target,name));
  }
  for(const name of targets)validate(path.join(root,name));
  for(const name of targets)removeOwnedTree(root,path.join(root,name));
}
module.exports={cleanupLocal};
