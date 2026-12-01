const {AgentError}=require('../core/errors');

const COMPOSER_SELECTOR='#main footer div[contenteditable="true"][role="textbox"]';

// Runs in the owned page, not in Node. Keep context, lookup, validation and
// focus separate. Never return a global editor or silently choose the first.
function inspectComposer(binding,phone,requireFocus){
  if(binding?.invalid)return false;
  const url=new URL(location.href);
  if(url.origin!=='https://web.whatsapp.com'||!['/send','/send/'].includes(url.pathname)||url.searchParams.getAll('phone').length!==1||url.searchParams.get('phone')!==phone)return false;
  const roots=document.querySelectorAll('#main');
  if(roots.length!==1)return false;
  const main=roots[0],headers=main.querySelectorAll('header'),footers=main.querySelectorAll('footer');
  if(headers.length!==1||footers.length!==1||document.querySelector('[role="dialog"]'))return false;
  const header=headers[0],footer=footers[0];
  if(header.closest('#main')!==main||footer.closest('#main')!==main)return false;
  const editors=footer.querySelectorAll('[contenteditable="true"]');
  if(editors.length!==1)return false;
  const editor=editors[0];
  if(editor.tagName!=='DIV'||editor.getAttribute('role')!=='textbox'||!editor.isContentEditable||editor.closest('footer')!==footer||editor.closest('#main')!==main)return false;
  if(editor.getAttribute('aria-disabled')==='true'||editor.getAttribute('aria-readonly')==='true'||editor.hasAttribute('disabled')||editor.hasAttribute('readonly'))return false;
  const visible=element=>{
    if(!element.isConnected||element.closest('[hidden], [inert], [aria-hidden="true"]'))return false;
    for(let parent=element;parent;parent=parent.parentElement){const style=getComputedStyle(parent);if(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)===0)return false;}
    const rect=element.getBoundingClientRect();return rect.width>0&&rect.height>0;
  };
  if(![main,header,footer,editor].every(visible))return false;
  // Capture the current conversation header in this freshly navigated page.
  // A different panel/header/editor, route or header content invalidates it.
  const signature=header.textContent?.trim();
  if(!signature)return false;
  if(binding&&(binding.main!==main||binding.header!==header||binding.footer!==footer||binding.editor!==editor||binding.signature!==signature||binding.url!==url.href))return false;
  if(requireFocus&&document.activeElement!==editor)return false;
  if(binding)return true;
  const captured={main,header,footer,editor,signature,url:url.href,armed:false,invalid:false};
  // Close the asynchronous keyboard/focus gap: even a focus change during a
  // multiline type may not insert text or Enter into another editor.
  captured.guard=event=>{
    if(!captured.armed)return;
    if(!inspectComposer(captured,phone,true)||!(event.target===editor||editor.contains(event.target))){
      captured.invalid=true;event.preventDefault();event.stopImmediatePropagation();
    }
  };
  document.addEventListener('beforeinput',captured.guard,true);
  document.addEventListener('keydown',captured.guard,true);
  return captured;
}

async function bindConversationComposer(page,phone){
  const binding=await page.evaluateHandle(inspectComposer,null,phone,false);
  let editor;
  try{
    if(!await binding.evaluate(value=>Boolean(value)))throw new AgentError('WHATSAPP_UNAVAILABLE');
    const property=await binding.getProperty('editor');editor=property.asElement();
    if(!editor){await property.dispose();throw new AgentError('WHATSAPP_UNAVAILABLE');}
    return {
      editor,
      async assert(requireFocus=false){if(!await page.evaluate(inspectComposer,binding,phone,requireFocus))throw new AgentError('WHATSAPP_UNAVAILABLE');},
      // Read the guard result after CDP delivered Enter. Do not revalidate DOM
      // that WhatsApp may legitimately replace in response to a successful send.
      async assertNotBlocked(){if(await binding.evaluate(value=>value.invalid))throw new AgentError('WHATSAPP_UNAVAILABLE');},
      async arm(){if(!await page.evaluate(inspectComposer,binding,phone,false))throw new AgentError('WHATSAPP_UNAVAILABLE');await binding.evaluate(value=>{value.armed=true;});},
      async disarm(){await binding.evaluate(value=>{value.armed=false;});},
      async close(){try{await binding.evaluate(value=>{value.armed=false;document.removeEventListener('beforeinput',value.guard,true);document.removeEventListener('keydown',value.guard,true);});}finally{await editor.dispose();await binding.dispose();}}
    };
  }catch(error){if(editor)await editor.dispose();await binding.dispose();throw error;}
}
module.exports={COMPOSER_SELECTOR,inspectComposer,bindConversationComposer};
