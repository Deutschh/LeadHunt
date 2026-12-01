const fs=require('node:fs');
const path=require('node:path');
const asar=require('@electron/asar');
const {scanSource,scanArtifact}=require('./security-scan');
module.exports=async context=>{
  const resources=path.join(context.appOutDir,'resources');
  const extracted=fs.mkdtempSync(path.join(path.resolve(context.outDir),'security-extracted-'));
  asar.extractAll(path.join(resources,'app.asar'),extracted);
  const sourceCount=scanSource(path.join(extracted,'src')),artifactCount=scanArtifact(extracted);
  const unpacked=path.join(resources,'app.asar.unpacked');if(fs.existsSync(unpacked))scanArtifact(unpacked);
  fs.writeFileSync(path.join(context.outDir,'security-scan.json'),JSON.stringify({sourceCount,artifactCount,passed:true,scope:'extracted ASAR and unpacked resources',at:new Date().toISOString()},null,2));
  if(path.dirname(path.resolve(extracted))!==path.resolve(context.outDir)||!path.basename(extracted).startsWith('security-extracted-'))throw new Error('UNSAFE_SCAN_CLEANUP');
  fs.rmSync(extracted,{recursive:true,force:true});
};
