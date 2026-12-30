// Single-purpose endpoint for Send. No Tidepool account or JWT can grant access here.
const base = Deno.env.get("SUPABASE_URL")!
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
const utf8 = new TextEncoder()
const hex = (data: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2,"0")).join("")
const random = (size: number) => hex(crypto.getRandomValues(new Uint8Array(size)))
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256",utf8.encode(s)))
async function hashPassword(password: string, salt: string) {
  const material = await crypto.subtle.importKey("raw",utf8.encode(password),"PBKDF2",false,["deriveBits"])
  const params = {name:"PBKDF2",hash:"SHA-256",salt:utf8.encode(salt),iterations:600000}
  return hex(await crypto.subtle.deriveBits(params,material,256))
}
async function db(op: string, p: Record<string, unknown>) {
  const res = await fetch(base+"/rest/v1/rpc/send_account",{
    method:"POST",headers:{"Content-Type":"application/json","apikey":key,"Authorization":"Bearer "+key},
    body: JSON.stringify({op,p})
  })
  if (!res.ok) {
    console.error("Send account service failed",op,res.status,(await res.json()).code)
    throw new Error("account storage unavailable")
  }
  return res.json()
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") || ""
  const headers = {
    "Access-Control-Allow-Origin": /^http:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(origin)
      ? origin : "https://send.justloofy.dev",
    "Access-Control-Allow-Methods":"POST, OPTIONS",
    "Access-Control-Allow-Headers":"Content-Type",
    "Vary":"Origin","Cache-Control":"no-store",
  }
  const respond = (data: Record<string,unknown>, status=Number(data.status || 200)) =>
    Response.json(data,{headers,status})
  if (req.method==="OPTIONS") return new Response(null,{headers,status:204})
  if (req.method!=="POST" || Number(req.headers.get("content-length") || Infinity)>4096) {
    return respond({error:"Invalid request."},400)
  }
  try {
    const data = await req.json().catch(()=>null)
    if (!data || typeof data.action !== "string") return respond({error:"Invalid request."},400)
    const {action,username,password,current,code,token,enabled,id}=data
    const direct=["login","register"].includes(action)
    if (!direct && (typeof token!=="string" || !/^[a-f0-9]{64}$/.test(token))) {
      return respond({error:"Please sign in."},401)
    }
    const session = direct ? random(32) : token
    const p: Record<string,unknown> = {token: await sha(session)}
    let invite
    if (direct || action==="password") {
      if (typeof username!=="string" || !/^[a-z0-9_]{3,24}$/i.test(username)) {
        return respond({error:"Use 3–24 letters, numbers or underscores for your username."},400)
      }
      if (typeof password!=="string" || password.length<10 || password.length>128) {
        return respond({error:"Use a password with 10–128 characters."},400)
      }
      p.username = username.toLowerCase()
      const ip=req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0] || "unknown"
      const prep = await db("prepare",{client:await sha(ip),username:p.username})
      if (prep.error) return respond(prep)
      if (action==="register") {
        if (typeof code!=="string" || !/^[A-Fa-f0-9]{20}$/.test(code.replace(/[\s-]/g,""))) {
          return respond({error:"Enter the invite code from your admin."},400)
        }
        p.invite=await sha(code.replace(/[\s-]/g,"").toLowerCase())
      }
      if (action==="password") {
        if (typeof current!=="string" || current.length>128) return respond({error:"Enter your current password."},400)
        p.current=await hashPassword(current,prep.salt || random(16))
      }
      const salt = action==="login" && prep.salt ? prep.salt : random(16)
      p.salt=salt
      p.password=await hashPassword(password,salt)
    } else if (action==="invite") {
      invite=random(10)
      p.invite=await sha(invite)
      p.hint=invite.slice(-4).toUpperCase()
    } else if (action==="set-enabled" && typeof username==="string" && typeof enabled==="boolean") {
      p.username=username
      p.enabled=enabled
    } else if (action==="revoke" && typeof id==="string") {
      p.id=id
    } else if (!["logout","me","dashboard"].includes(action)) {
      return respond({error:"Unknown action."},400)
    }
    const result=await db(action,p)
    if (!result.error && direct) result.token=session
    if (!result.error && invite) result.code=invite.toUpperCase().match(/.{4}/g)?.join("-")
    return respond(result)
  } catch {
    return respond({error:"The account service is unavailable. Please try again shortly."},503)
  }
})
