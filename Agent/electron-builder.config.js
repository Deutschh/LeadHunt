module.exports={
  appId:'com.leadhunt.agent',productName:'LeadHunt Agent',electronVersion:'45.2.1',
  directories:{output:'dist',buildResources:'installer'},
  files:['src/**/*','package.json','!**/*.map','!**/test{,s}/**','!**/fixtures/**','!**/examples/**','!**/docs/**','!**/.env*'],
  asar:true,npmRebuild:false,publish:null,
  toolsets:{nsis:'0.0.0',winCodeSign:'0.0.0'},
  win:{target:[{target:'nsis',arch:['x64']}],requestedExecutionLevel:'asInvoker',signAndEditExecutable:true,icon:'installer/agent.ico'},
  nsis:{
    oneClick:false,perMachine:false,allowElevation:false,allowToChangeInstallationDirectory:false,
    createDesktopShortcut:'always',createStartMenuShortcut:true,runAfterFinish:true,deleteAppDataOnUninstall:false,
    include:'installer/custom.nsh',artifactName:'LeadHunt-Agent-${version}-win-${arch}-setup.${ext}',
    customNsisBinary:{version:'3.0.4.1',url:'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z',checksum:'9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa'},
    customNsisResources:{version:'3.4.1',url:'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-resources-3.4.1/nsis-resources-3.4.1.7z',checksum:'593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103'},
  },
  afterPack:'scripts/after-pack.js',
};
