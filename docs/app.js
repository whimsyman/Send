import { $, app, modal, base, esc, icon, size, date, copy, toast, shareURL, folder, alertBox,
  fileCard, fileRows, bindFiles, popup, message } from './ui.js'
import { member, token, restore, signOutIfExpired, accountMenu, login, adminPage } from './accounts.js'
import { MAX_SIZE, list, info, remove, upload, downloadUrl } from './transfer.js'

const nav=$('#nav'), picker=$('#picker')
let hours=24, sending=null, selected=null, blocked=false
const lifetimes={1:'1 hour',24:'24 hours',72:'3 days',168:'7 days'}
function header() {
  nav.innerHTML=member ?
    `<button class="btn secondary" id="files">${icon('folder')}<span>My files</span></button>
     <button class="btn" id="account">${icon('user')}<span>${esc(member.username)}</span></button>` :
    adminPage ? '' : `<button class="btn secondary" id="join">${icon('ticket')}<span>Use invite</span></button>
     <button class="btn" id="account">${icon('user')}<span>Sign in</span></button>`
  if ($('#join')) $('#join').onclick=()=>login({register:true})
  if ($('#files')) $('#files').onclick=myFiles
  if ($('#account')) $('#account').onclick=()=>member?accountMenu():login()
  for (const el of nav.children) el.disabled=Boolean(sending)
}
document.addEventListener('identity',header)
async function myFiles() {
  popup('My files','<div class="file-list"><p>Loading…</p></div>')
  const root=$('.file-list',modal)
  try {
    const {files}=await list(token)
    root.innerHTML=fileRows(files)
    bindFiles(root,files,async id=>{
      await remove(id,token)
      if ($('#success')?.dataset.id===id) home()
    })
  } catch(err) {signOutIfExpired(err);root.textContent=err.message}
}
function expiryPicker() {
  return `<div class="settings">
    <label for="lifetime">${icon('clock')}Link expires in</label>
    <div class="select"><select id="lifetime">${Object.entries(lifetimes).map(([n,label])=>'<option value="'+n+'" '+(hours===Number(n)?'selected':'')+'>'+label+'</option>').join('')}</select>${icon('down')}</div>
  </div>`
}
function connectExpiry() {
  $('#lifetime').onchange=e=>{hours=Number(e.target.value)}
}
function home() {
  selected=null
  app.innerHTML=`<section class="panel uploader">
    <div class="drop choose" id="drop">
      ${folder}
      <h1>Drop a file here</h1>
      <p>Any file up to 5 GB</p>
      <button class="btn primary big">${icon('plus')}Choose file</button>
    </div>
    ${expiryPicker()}${alertBox}
  </section>`
  connectExpiry()
  $('#drop').onclick=()=>picker.click()
}
function choose(files) {
  if (!$('#drop') || !files.length || sending) return
  if (files.length!==1) return message(app,'Choose one file at a time.')
  const file=files[0]
  if (!file.size) return message(app,'This file is empty. Choose another one.')
  if (file.size>MAX_SIZE) return message(app,'This file is over 5 GB. Choose a smaller one.')
  selected=file
  ready()
  if (!member) login()
}
picker.onchange=()=>{choose(picker.files);picker.value=''}
document.addEventListener('dragover',event=>{
  if (!Array.from(event.dataTransfer.types).includes('Files')) return
  event.preventDefault()
  if ($('#drop') && !modal.open) {
    document.body.classList.add('dragging')
    $('#drop h1').textContent='Release to add'
  }
})
function clearDrag() {
  document.body.classList.remove('dragging')
  if ($('#drop')) $('#drop h1').textContent='Drop a file here'
}
document.addEventListener('dragleave',event=>{if(!event.relatedTarget)clearDrag()})
document.addEventListener('drop',event=>{
  event.preventDefault()
  clearDrag()
  if (!modal.open) choose(event.dataTransfer.files)
})
document.addEventListener('paste',event=>{
  if (!modal.open && event.clipboardData?.files.length) choose(event.clipboardData.files)
})
function ready() {
  app.innerHTML=`<section class="panel stack receipt">
    <div class="row spread"><h1>Send a file</h1><button class="bare" aria-label="Remove selection" id="clear">${icon('close')}</button></div>
    ${fileCard(selected)}${expiryPicker()}
    <p class="small">Anyone with your link can download this file until it expires.</p>${alertBox}
    <button class="btn primary" id="start">${icon('link')}Create link</button></section>`
  connectExpiry()
  $('#clear').onclick=home
  $('#start').onclick=()=>member?send():login({onSuccess:send})
}
async function send() {
  if (sending || !selected) return
  const file=selected
  const ctrl=new AbortController()
  sending=ctrl
  header()
  app.innerHTML=`<section class="panel receipt stack">
    <h1>Uploading…</h1>${fileCard(file)}
    <div class="stack compact"><div class="row spread"><p id="progress">Starting…</p><b id="percent">0%</b></div>
    <progress value="0" max="100" aria-label="Upload progress"></progress></div>
    <p class="small">Keep this tab open until your link is ready.</p>
    <button class="btn" id="cancel">Cancel upload</button></section>`
  $('#cancel').onclick=()=>ctrl.abort()
  let last=-1
  try {
    const result=await upload(file,{hours,token,signal:ctrl.signal,onProgress:f=>{
      if (ctrl!==sending) return
      const n=Math.floor(f*100)
      if (last===n) return
      last=n
      $('progress').value=n
      $('#percent').textContent=n+'%'
      $('#progress').textContent=n>=99?'Finishing…':size(f*file.size)+' of '+size(file.size)
    }})
    success({...result,name:file.name,size:file.size})
  } catch(err) {
    if (ctrl.signal.aborted) { home();toast('Upload cancelled') }
    else {signOutIfExpired(err);ready();message(app,err)}
  } finally {
    sending=null
    header()
    if (blocked) {blocked=false;route()}
  }
}
function success(file) {
  selected=null
  const link=shareURL(file.id)
  app.innerHTML=`<section class="panel stack receipt center" id="success" data-id="${esc(file.id)}">
    <img src="/mail.svg" width="94" alt="">
    <h1>Link ready!</h1>${fileCard(file)}
    <div class="stack compact"><input id="link" aria-label="File link" value="${esc(link)}" readonly>
    <button id="copy" class="btn primary">${icon('copy')}Copy link</button></div>
    <p class="small">Anyone with this link can download your file until ${date(file.expires)}.</p>
    <button class="ghost" id="again">Send another file</button></section>`
  $('#link').onclick=e=>e.currentTarget.select()
  $('#copy').onclick=e=>copy(link,e.currentTarget)
  $('#again').onclick=home
}
async function receive(id) {
  app.innerHTML='<section class="panel stack receipt center" id="loading">'+folder+'<h1>Checking link…</h1></section>'
  const loading=$('#loading')
  try {
    const file=await info(id)
    if (!loading.isConnected) return
    app.innerHTML=`<section class="panel receipt stack center">
      ${folder}<h1>You’ve got a file!</h1>${fileCard(file)}
      <a class="btn primary wide" id="download" rel="noopener noreferrer" href="${downloadUrl(id)}">${icon('file')}Download file</a>
      <p class="small">Link expires ${date(file.expires)}.</p>
      <p class="small">Only open files from people you trust.</p></section>`
  } catch(err) {
    if (!loading.isConnected) return
    const retry=err.status===0 || err.status>=500
    app.innerHTML=`<section class="panel receipt stack center">
      <img src="/mail.svg" alt="" width="98"><h1>${retry?'Can’t reach Send':'Link unavailable'}</h1>
      <p>${esc(err.message)}</p>${retry?'<button class="btn" id="retry">Try again</button>':''}
      <a class="ghost" href="/">Go to Send</a></section>`
    if (retry) $('#retry').onclick=()=>receive(id)
  }
}
async function route() {
  if (sending) {blocked=true;return}
  if (modal.open) modal.close()
  if (adminPage) {
    const {dashboard}=await import('./admin.js')
    dashboard()
    return
  }
  const hash=location.hash.slice(1)
  if (hash.startsWith('join/')) {
    history.replaceState(null,'','/')
    home()
    if (member) toast('Sign out before creating another account.')
    else login({register:true,code:hash.slice(5)})
  } else if (hash) receive(hash)
  else home()
}
window.addEventListener('hashchange',route)
window.addEventListener('beforeunload',event=>{
  if (sending) {event.preventDefault();event.returnValue=true}
})
header()
if (adminPage || location.hash.startsWith('#join/')) {
  await restore()
  route()
} else {
  route()
  restore()
}
