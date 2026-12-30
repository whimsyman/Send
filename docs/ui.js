const paths = {
  user:'M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  ticket:'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4z M15 5v2m0 4v2m0 4v2',
  clock:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0 M12 6.5V12l3.5 2',
  plus:'M12 4v16M4 12h16',
  down:'m6 9 6 6 6-6',
  close:'M6 6l12 12M18 6 6 18',
  copy:'M9 9h12v12H9zM5 15H3V3h12v2',
  file:'M5 2h10l5 5v15H5z M14 2v6h6M9 13h7m-7 4h5',
  folder:'M3 6V4h6l3 3h9v13H3z M3 10h18',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  link:'M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 1 0-7-7l-1.5 1.5 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.5-1.5',
  check:'m4 12 5 5 11-11',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 15v2',
  shield:'M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8.5 12l2.5 2.5 5-5',
  exit:'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
}
export function icon(name) {
  return '<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="'+paths[name]+'"/></svg>'
}
export const $ = (sel,root=document) => root.querySelector(sel)
export const app = $('#app'), modal = $('#modal')
export const folder = '<img class="folder" src="/folder.svg" alt="" width="146" height="107">'
export const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const size = bytes => {
  const i = Math.min(3,Math.max(0,Math.floor(Math.log2(bytes)/10)))
  return Number((bytes / 1024**i).toFixed(2))+' '+['B','KB','MB','GB'][i]
}
export const date = time => new Date(time).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export const base = 'https://send.justloofy.dev/'
export const shareURL = id => base+'#'+id
export function popup(title,body) {
  modal.innerHTML = '<section class="stack"><div class="row spread"><h2 id="modal-title">'+esc(title)+'</h2><button class="bare" id="dismiss" aria-label="Close">'+icon('close')+'</button></div>'+body+'</section>'
  $('#dismiss').onclick = () => modal.close()
  if (!modal.open) modal.showModal()
  $('input:not([readonly])',modal)?.focus()
}
export function message(root,err) {
  const field = $('.error',root)
  if (field) field.textContent = err.message || err
  else toast(err.message || err)
}
export const alertBox = '<p role="alert" class="error"></p>'
let timer
export function toast(text) {
  const el = $('#toast')
  el.textContent=text
  el.hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>{el.hidden=true},3200)
}
export async function copy(value,button) {
  try {
    await navigator.clipboard.writeText(value)
    const original=button.innerHTML
    button.innerHTML=icon('check')+(button.classList.contains('bare')?'':'Copied!')
    button.disabled=true
    setTimeout(()=>{button.innerHTML=original;button.disabled=false},1600)
  } catch {
    window.prompt('Copy this text',value)
  }
}
export function fileCard(file) {
  return `<div class="file">${icon('file')}<div class="grow"><b dir="auto">${esc(file.name)}</b><p>${size(file.size)}</p></div></div>`
}
export const empty = text => '<p class="empty">'+esc(text)+'</p>'
export function fileRows(files,all=false) {
  if (!files.length) return empty('No active links yet.')
  return files.map(f=>`<div class="entry">
    <div class="grow"><b class="filename" dir="auto">${esc(f.name)}</b>
    <p>${all ? esc(f.username)+' · ' : ''}${size(f.size)} · Ends ${date(f.expires)}</p></div>
    <button class="bare" data-copy="${esc(f.id)}" aria-label="Copy link for ${esc(f.name)}" title="Copy link">${icon('copy')}</button>
    <button class="bare danger" data-remove="${esc(f.id)}" aria-label="Remove ${esc(f.name)}" title="Revoke link and delete file">${icon('trash')}</button></div>`).join('')
}
export function bindFiles(root,files,remove) {
  for (const btn of root.querySelectorAll('[data-copy]')) btn.onclick=()=>copy(shareURL(btn.dataset.copy),btn)
  for (const btn of root.querySelectorAll('[data-remove]')) btn.onclick=async()=>{
    const file=files.find(f=>f.id===btn.dataset.remove)
    if (!confirm('Delete “'+file.name+'” and disable its link? This cannot be undone.')) return
    btn.disabled=true
    try {
      await remove(file.id)
      btn.closest('.entry').remove()
      if (!root.querySelector('.entry')) root.innerHTML=empty('No active links yet.')
    } catch (err) {
      btn.disabled=false
      window.alert(err.message)
    }
  }
}
