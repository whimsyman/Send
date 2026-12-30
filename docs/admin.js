import { $, app, icon, esc, popup, copy, date, base, fileRows, bindFiles, alertBox, message, empty, size, toast } from './ui.js'
import { account, login, member, token, signOutIfExpired } from './accounts.js'
import { list, remove } from './transfer.js'

let selected='Invites'
export async function dashboard() {
  if (!member) return login({admin:true,onSuccess:dashboard})
  if (!member.admin) {
    app.innerHTML='<section class="panel center stack"><h1>Admin access required</h1><p>Only the site administrator can open this page.</p><a class="btn" href="/">Back to Send</a></section>'
    return
  }
  app.innerHTML=`<section class="panel dashboard stack">
    <div class="row spread wrap"><h1>Admin</h1><button class="btn primary" id="generate">${icon('ticket')}Generate code</button></div>
    <div class="tabs">${['Invites','Members','Files'].map(label=>'<button aria-pressed="'+(selected===label)+'">'+label+'</button>').join('')}</div>
    <div id="results"><p class="empty">Loading…</p></div>
    ${alertBox}
  </section>`
  const root=$('#results')
  for (const btn of app.querySelectorAll('.tabs button')) btn.onclick=()=>{
    if (selected!==btn.textContent) {selected=btn.textContent;dashboard()}
  }
  $('#generate').onclick=async event=>{
    const btn=event.currentTarget
    btn.disabled=true
    try {
      const invite=await account('invite')
      selected='Invites'
      dashboard()
      popup('Invite a friend',`<p>This code works once and expires ${date(invite.expires)}. Copy it before closing this window.</p>
        <div class="codebox"><code>${esc(invite.code)}</code></div>
        <button class="btn primary" id="copyCode">${icon('copy')}Copy code</button>
        <button class="btn" id="copyInvite">${icon('link')}Copy invite link</button>`)
      $('#copyCode').onclick=e=>copy(invite.code,e.currentTarget)
      $('#copyInvite').onclick=e=>copy(base+'#join/'+invite.code,e.currentTarget)
    } catch(err) {handle(err)} finally {btn.disabled=false}
  }
  try {
    if (selected==='Files') {
      const {files}=await list(token,true)
      root.innerHTML=`<p class="small">${files.length} active file${files.length===1?'':'s'} · ${size(files.reduce((n,f)=>n+f.size,0))} stored</p><div class="file-list">${fileRows(files,true)}</div>`
      bindFiles($('.file-list',root),files,async id=>{
        await remove(id,token)
        dashboard()
      })
      return
    }
    const {users,invites}=await account('dashboard')
    if (!root.isConnected) return
    if (selected==='Invites') {
      root.innerHTML=`<p class="small">Each invite creates one account. Unused codes expire after 7 days.</p>`+
      (invites.map(invite=>`<div class="entry">${icon('ticket')}<div class="grow"><b>•••• ${esc(invite.hint)}</b>
        <p>Expires ${date(invite.expires)}</p></div>
        <button class="btn danger" data-revoke="${esc(invite.id)}">Revoke</button></div>`).join('') || empty('No unused invites.'))
      for (const btn of root.querySelectorAll('[data-revoke]')) btn.onclick=()=>mutate(btn,'revoke',{id:btn.dataset.revoke},'Invite revoked')
    } else {
      root.innerHTML='<p class="small">Disabling an account signs it out. Remove shared files separately in Files.</p>'+
        users.map(user=>`<div class="entry">${icon(user.admin?'shield':'user')}<div class="grow">
          <b>${esc(user.username)}</b><p>${user.admin?'Admin':user.enabled?'Active':'Disabled'} · Joined ${date(user.created)}</p></div>
          ${user.admin?'':`<button class="btn ${user.enabled?'danger':''}" data-user="${esc(user.username)}" data-enabled="${!user.enabled}">${user.enabled?'Disable':'Enable'}</button>`}</div>`).join('')
      for (const btn of root.querySelectorAll('[data-user]')) btn.onclick=()=>{
        const enabled=btn.dataset.enabled==='true', username=btn.dataset.user
        if (enabled || confirm('Disable '+username+' and sign them out?')) mutate(btn,'set-enabled',{username,enabled},enabled?'Member enabled':'Member disabled')
      }
    }
  } catch(err) {
    root.innerHTML='<button class="ghost" id="retry">Try again</button>'
    $('#retry',root).onclick=dashboard
    handle(err)
  }
}
async function mutate(btn,action,params,success) {
  btn.disabled=true
  try {await account(action,params);toast(success);dashboard()}
  catch(err) {handle(err)} finally {btn.disabled=false}
}
function handle(err) {
  signOutIfExpired(err)
  if (!member) dashboard()
  else message(app,err)
}
