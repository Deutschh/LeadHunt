const el=id=>document.getElementById(id);
const reasons={CREDENTIAL_REQUIRED:'Credencial de device necessária.',CREDENTIAL_UNAVAILABLE:'Credencial local indisponível.',CONFIG_REQUIRED:'Cloud ainda não configurada.',CONFIG_INVALID:'Configuração local inválida.',CHROME_UNAVAILABLE:'Chrome local indisponível.',SENDER_UNAVAILABLE:'Perfil de automação ainda não configurado.',INVALID_DEVICE:'Credencial inválida ou revogada.',PROTOCOL_INCOMPATIBLE:'Versão incompatível. Atualização necessária.'};
function render(state){el('server').textContent=state.connected?'● Conectado':'● Desconectado';el('account').textContent=state.accountName||'—';el('agent').textContent=state.working?'● Trabalhando':state.degraded?'● Degradado':'● Pronto';el('version').textContent=state.version;el('reason').textContent=state.reason?(reasons[state.reason]||'Execução indisponível. Consulte o suporte.') : '';el('startup').checked=state.startWithWindows;el('open').disabled=!state.canOpenWeb;}
window.leadHunt.subscribe(render);window.leadHunt.view().then(render);
el('open').onclick=()=>window.leadHunt.open();
el('restart').onclick=async()=>{el('restart').disabled=true;try{await window.leadHunt.restart();}finally{el('restart').disabled=false;}};
el('startup').onchange=()=>window.leadHunt.startup(el('startup').checked).then(render);
