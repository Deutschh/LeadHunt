const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const asar=require('@electron/asar');
const {getPath7za}=require('app-builder-lib/out/toolsets/7zip');
const {scanSource,scanArtifact}=require('./security-scan');
const root=path.resolve(__dirname,'..'),dist=path.join(root,'dist');
async function inspect(){
  const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
  const installer=path.join(dist,`LeadHunt-Agent-${version}-win-x64-setup.exe`);
  const directory=fs.mkdtempSync(path.join(dist,'installer-inspection-'));
  const archiveTool=await getPath7za();
  function extract(file,target){fs.mkdirSync(target,{recursive:true});execFileSync(archiveTool,['x',file,'-o'+target,'-y'],{windowsHide:true,stdio:'pipe'});}
  const outer=path.join(directory,'outer');extract(installer,outer);
  function find(directory,predicate){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){const file=path.join(directory,entry.name);if(entry.isDirectory()){const found=find(file,predicate);if(found)return found;}else if(predicate(file))return file;}return null;}
  // 7zip may expand the NSIS embedded archive directly. Other versions expose
  // the inner archive; support both while checking the actual delivered ASAR.
  let unpacked=outer;
  if(!find(outer,file=>path.basename(file)==='app.asar')){
    const payload=find(outer,file=>/\.7z$/.test(file));if(!payload)throw new Error('INSTALLER_PAYLOAD_NOT_FOUND');
    unpacked=path.join(directory,'payload');extract(payload,unpacked);
  }
  const appAsar=find(unpacked,file=>path.basename(file)==='app.asar');if(!appAsar)throw new Error('INSTALLER_ASAR_MISSING');
  const extracted=path.join(directory,'application');asar.extractAll(appAsar,extracted);
  const sourceCount=scanSource(path.join(extracted,'src')),artifactCount=scanArtifact(extracted);
  const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if(digest(appAsar)!==digest(path.join(dist,'win-unpacked','resources','app.asar')))throw new Error('INSTALLER_PAYLOAD_MISMATCH');
  // Scan application resources outside ASAR, including filenames and binaries.
  for(const file of [installer,...fs.readdirSync(unpacked).filter(name=>/\.exe$/.test(name)).map(name=>path.join(unpacked,name))]) {
    const bytes=fs.readFileSync(file);
    if(/DATABASE_URL|OPENAI_API_KEY|neon\.tech|sk-proj-[A-Za-z0-9_-]{20,}/i.test(bytes.toString('latin1'))||/DATABASE_URL|OPENAI_API_KEY|neon\.tech/i.test(bytes.toString('utf16le')))throw new Error('BINARY_SECRET_SCAN_FAILED');
  }
  const evidence={passed:true,version,sourceCount,artifactCount,installerSha256:digest(installer),asarSha256:digest(appAsar),payloadMatchesBuild:true};
  fs.writeFileSync(path.join(dist,'installer-security.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
  const target=path.resolve(directory);
  if(path.dirname(target)!==dist||!path.basename(target).startsWith('installer-inspection-'))throw new Error('UNSAFE_INSPECTION_CLEANUP');
  fs.rmSync(target,{recursive:true,force:true});
}
inspect().catch(error=>{console.error(error.message);process.exitCode=1;});
