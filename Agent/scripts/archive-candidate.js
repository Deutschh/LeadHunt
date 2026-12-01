const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),dist=path.join(root,'dist');
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
const name=`LeadHunt-Agent-${version}-win-x64-setup.exe`;
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const setupHash=digest(path.join(dist,name)),asar=path.join(dist,'win-unpacked','resources','app.asar');
const target=path.join(dist,'candidates',version+'-'+setupHash.slice(0,12));fs.mkdirSync(target,{recursive:true});
function preserve(source,name){
  const destination=path.join(target,name);
  if(fs.existsSync(destination)){if(digest(source)!==digest(destination))throw new Error('ARCHIVE_MISMATCH');}
  else fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);
}
for(const filename of [name,name+'.sha256',name+'.blockmap','installer-security.json','installer-smoke.json','packaged-smoke.json','security-scan.json','desktop-smoke.json']){
  const source=path.join(dist,filename);if(fs.existsSync(source))preserve(source,filename);
}
preserve(asar,'app.asar');
const metadata=JSON.stringify({version,setupSha256:setupHash,asarSha256:digest(asar),evidenceScope:'historical'},null,2);
const record=path.join(target,'candidate.json');
if(fs.existsSync(record)){if(fs.readFileSync(record,'utf8')!==metadata)throw new Error('ARCHIVE_METADATA_MISMATCH');}
else fs.writeFileSync(record,metadata,{flag:'wx'});
console.log('Previous candidate preserved: '+target);
