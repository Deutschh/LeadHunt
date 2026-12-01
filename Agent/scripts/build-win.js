const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {scanSource,scanProductionGraph}=require('./security-scan');
const root=path.resolve(__dirname,'..');
scanSource(path.join(root,'src'));scanProductionGraph();
// A minimal monochrome L, generated as an ICO bitmap. No external branding.
const size=256,image=Buffer.alloc(40+size*size*4+Math.ceil(size/32)*4*size);
image.writeUInt32LE(40,0);image.writeInt32LE(size,4);image.writeInt32LE(size*2,8);image.writeUInt16LE(1,12);image.writeUInt16LE(32,14);
for(let y=0;y<size;y++)for(let x=0;x<size;x++){const i=40+(y*size+x)*4;const mark=y>40&&y<208&&x>40&&x<208&&(x<88||y<88);image[i]=mark?40:250;image[i+1]=mark?40:250;image[i+2]=mark?40:250;image[i+3]=255;}
const header=Buffer.alloc(22);header.writeUInt16LE(1,2);header.writeUInt16LE(1,4);header[6]=size;header[7]=size;header.writeUInt16LE(1,10);header.writeUInt16LE(32,12);header.writeUInt32LE(image.length,14);header.writeUInt32LE(22,18);
fs.writeFileSync(path.join(root,'installer','agent.ico'),Buffer.concat([header,image]));
const keys=['SystemRoot','WINDIR','COMSPEC','LOCALAPPDATA','APPDATA','USERPROFILE','TEMP','TMP','PATH','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)','ProgramData','ALLUSERSPROFILE','HOMEDRIVE','HOMEPATH'];
const env={...Object.fromEntries(keys.filter(k=>process.env[k]).map(k=>[k,process.env[k]])),CSC_IDENTITY_AUTO_DISCOVERY:'false',PUPPETEER_SKIP_DOWNLOAD:'true'};
execFileSync(process.execPath,[require.resolve('electron-builder/cli.js'),'--config','electron-builder.config.js','--win','--x64','--publish','never',...(process.argv.includes('--dir')?['--dir']:[])],{cwd:root,env,stdio:'inherit',windowsHide:true});
const dist=path.join(root,'dist'),artifacts=fs.readdirSync(dist).filter(n=>/-setup\.exe$/.test(n));
for(const name of artifacts){const digest=createHash('sha256').update(fs.readFileSync(path.join(dist,name))).digest('hex');fs.writeFileSync(path.join(dist,name+'.sha256'),`${digest}  ${name}\n`);}
