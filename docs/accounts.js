import { $, app, modal, icon, popup, alertBox, message, esc, folder, toast } from './ui.js'

const ENDPOINT='https://ktxtutnhtgagjdiuooed.supabase.co/functions/v1/send-accounts'
const key='send-session'
export const adminPage=location.pathname.startsWith('/admin')
export let member=null
export let token=''
try { token=localStorage.getItem(key) || '' } catch {}
function save(account) {
  member=account
  token=account?.token || ''
  try {
    if (token) localStorage.setItem(key,token)
    else localStorage.removeItem(key)
  } catch {}
  document.dispatchEvent(new Event('identity'))
}
export async function account(action,params={}) {
  let response, data
  try {
    response=await fetch(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,...params,token}),signal:AbortSignal.timeout(25000)})
    data=await response.json()
  } catch {
    throw new Error('Couldn’t reach Send. Check your connection and try again.')
  }
  if (!response.ok) {
    if (response.status===401 && !['login','register'].includes(action)) save(null)
    throw Object.assign(new Error(data.error || 'Please try again.'),{status:response.status})
  }
  return data
}
export async function restore() {
  if (!token) return
  const old=token
  try {
    const data=await account('me')
    if (token===old) save({...data,token})
  } catch (err) {
    if (err.status!==401) toast(err.message)
  }
}
async function logout() {
  try {
    await account('logout')
  } catch (err) {
    if (err.status!==401) { message(modal,err);return }
  }
  save(null)
  location.reload()
}
const username='<label class="field">Username<input name="username" autocomplete="username" placeholder="Your username" minlength="3" maxlength="24" autocapitalize="none" pattern="[a-zA-Z0-9_]{3,24}" title="3–24 letters, numbers or underscores" required></label>'
function password(title,name,isNew) {
  return `<label class="field">${title}<input name="${name}" type="password" autocomplete="${isNew?'new-password':'current-password'}" minlength="10" maxlength="128" placeholder="${isNew?'At least 10 characters':'Your password'}" required></label>`
}
export function login({register=false,code='',onSuccess=()=>{},admin=false}={}) {
  const root=admin?app:modal
  const title=admin?'Admin sign in':register?'Create account':'Sign in'
  const body=`<form class="stack" id="login">
      ${register?`<label class="field">Invite code<input name="code" autocomplete="off" value="${esc(code)}" placeholder="Enter your one-time code" required maxlength="32"></label>`:''}
      ${username}
      ${password('Password','password',register)}
      ${alertBox}
      <button class="btn primary">${register?'Create account':'Sign in'}</button>
    </form>
    ${admin?'<a class="ghost" href="/">Back to Send</a>':`<div class="join"><span>${register?'Already a member?':'Have an invite code?'}</span><button class="ghost" id="switch">${register?'Sign in':'Create account'}</button></div>`}`
  if (admin) app.innerHTML=`<section class="panel formpanel stack">${folder}<h1 class="center">${title}</h1>${body}</section>`
  else {
    popup(title,body)
    $('#switch').onclick=()=>login({register:!register,onSuccess,code})
  }
  const form=$('#login',root)
  if (code) $('input[name=username]',root).focus()
  form.onsubmit=async event=>{
    event.preventDefault()
    const submit=$('button',form)
    if (submit.disabled) return
    submit.disabled=true
    const original=submit.textContent
    submit.textContent=register?'Creating account…':'Signing in…'
    message(form,'')
    try {
      const user=await account(register?'register':'login',Object.fromEntries(new FormData(form)))
      if (admin && !user.admin) {
        await accountWithTokenLogout(user.token)
        throw new Error('This account doesn’t have admin access.')
      }
      save(user)
      if (!admin && modal.contains(form)) modal.close()
      if (admin || !modal.open) onSuccess()
    } catch(err) {
      message(form,err)
    } finally {submit.disabled=false;submit.textContent=original}
  }
}
function accountWithTokenLogout(session) {
  return fetch(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'logout',token:session})})
}
export function signOutIfExpired(err) {
  if (err.status===401) save(null)
}
export function accountMenu() {
  if (!member) return login()
  popup(member.username,`
    ${member.admin ? '<a class="account-item" href="'+(adminPage?'/':'/admin/')+'">'+icon(adminPage?'folder':'shield')+(adminPage?'Send a file':'Admin dashboard')+'</a>':''}
    <button class="account-item" id="change">${icon('lock')}Change password</button>
    <button class="account-item danger" id="logout">${icon('exit')}Sign out</button>${alertBox}`)
  $('#logout').onclick=logout
  $('#change').onclick=()=>{
    popup('Change password',`<form class="stack" id="change-password">
      ${password('Current password','current',false)}${password('New password','password',true)}
      ${password('Confirm new password','confirm',true)}
      <p class="small">You’ll be signed out on other devices.</p>${alertBox}
      <button class="btn primary">Save password</button></form>`)
    const form=$('#change-password')
    form.onsubmit=async event=>{
      event.preventDefault()
      const {password,current,confirm}=Object.fromEntries(new FormData(form))
      if (password!==confirm) return message(form,'The new passwords don’t match.')
      $('button',form).disabled=true
      try {
        await account('password',{username:member.username,password,current})
        modal.close()
        toast('Password changed')
      } catch(err) {message(form,err)} finally {$('button',form).disabled=false}
    }
  }
}
