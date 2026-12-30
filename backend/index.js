// Send storage API. Only this Worker can access the private bucket.
const ORIGIN = "https://send.justloofy.dev";
const MAX_SIZE = 5 * 1024 ** 3;
const PART_SIZE = 8 * 1024 ** 2;
const HOUR = 3_600_000;
const encoder = new TextEncoder();

function token() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, "0")).join("");
}
async function digest(input) {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
function check(ok, status, message) {
  if (!ok) throw Object.assign(new Error(message), {status});
}
async function json(req, max) {
  check(req.headers.get("content-type")?.startsWith("application/json"), 415, "Expected JSON.");
  check(req.headers.has("content-length") && Number(req.headers.get("content-length")) <= max, 413, "Request too large.");
  const data = await req.json().catch(() => null);
  check(data && typeof data === "object" && !Array.isArray(data), 400, "Invalid request.");
  return data;
}
const missing = "This link has expired or the sender removed the file.";
const metaKey = id => "links/" + id;
const dataKey = id => "files/" + id;
function descriptor(record) {
  return {name:record.name, size:record.size, expires:record.expires};
}
function metadata(record) {
  return {customMetadata:{size:String(record.size), expires:String(record.expires), client:record.client,
    created:String(record.created), ready:record.uploadId ? "0":"1", filename:encodeURIComponent(record.name)}};
}
function requireToken(req) {
  const session = req.headers.get("x-session");
  check(/^[0-9a-f]{64}$/.test(session || ""),401,"Please sign in.");
  return session;
}
async function account(req) {
  const token = requireToken(req);
  const res = await fetch("https://ktxtutnhtgagjdiuooed.supabase.co/functions/v1/send-accounts",{
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action:"me",token})
  });
  check(res.status !== 401,401,"Please sign in again.");
  check(res.ok,503,"Account service unavailable. Please try again.");
  const member = await res.json();
  check(typeof member.username === "string",401,"Please sign in.");
  return member;
}
async function files(req,bucket) {
  const member = await account(req);
  const all = new URL(req.url).searchParams.get("all") === "1";
  check(!all || member.admin === true,403,"Admin access required.");
  const {objects} = await bucket.list({prefix:"links/",include:["customMetadata"],limit:300});
  const files = objects.filter(({customMetadata:m}) => m?.ready === "1" && Number(m.expires)>Date.now()
    && (all || m.client===member.username))
    .sort((a,b)=>Number(b.customMetadata.created)-Number(a.customMetadata.created))
    .map(({key,customMetadata:m})=>({id:key.slice(6),name:decodeURIComponent(m.filename),
      size:Number(m.size),expires:Number(m.expires),username:m.client}));
  return Response.json({files});
}
async function erase(bucket, id, record, etag) {
  // Claim the record before removing data so a simultaneous completion can't republish it.
  const tombstone = {...record, expires:0, removed:true};
  if (!record.removed) {
    const marked = await bucket.put(metaKey(id), JSON.stringify(tombstone), {
      ...metadata(tombstone), onlyIf:{etagMatches:etag}
    });
    if (!marked) return false;
  }
  if (record.uploadId) {
    try {
      await bucket.resumeMultipartUpload(dataKey(id), record.uploadId).abort();
    } catch (err) {
      if (!/not exist|NoSuchUpload|10024/i.test(err.message)) throw err;
    }
  }
  await bucket.delete([dataKey(id),metaKey(id)]);
  return true;
}
async function sweep(bucket, items) {
  let count = 0;
  for (const item of items.filter(i => Number(i.customMetadata?.expires) <= Date.now()).slice(0,12)) {
    const obj = await bucket.get(item.key);
    if (!obj) continue;
    const rec = await obj.json();
    if (rec.expires <= Date.now() && await erase(bucket,item.key.slice(6),rec,obj.etag)) count++;
  }
  return count;
}

async function create(req, env, ctx) {
  const {name, size, hours} = await json(req, 4096);
  const {username:client} = await account(req);
  check(typeof name === "string" && name.trim() && !/[\ud800-\udfff]/u.test(name) && encoder.encode(name).length <= 255 &&
    !/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/.test(name) && name !== "." && name !== "..",
    400,"Please shorten or rename this file.");
  check(Number.isSafeInteger(size) && size > 0 && size <= MAX_SIZE, 400, "Choose a nonempty file up to 5 GB.");
  check([1,24,72,168].includes(hours), 400, "Choose a valid link lifetime.");
  const bucket = env.BUCKET;
  const now = Date.now();
  const {objects,truncated} = await bucket.list({prefix:"links/",include:["customMetadata"],limit:300});
  if (objects.some(o => Number(o.customMetadata?.expires) <= now)) ctx.waitUntil(sweep(bucket, objects));
  const active = objects.map(o => o.customMetadata).filter(m => Number(m?.expires) > now);
  check(!truncated && active.length < 250 && active.reduce((s,m)=>s+Number(m.size),size) <= 25 * 1024 ** 3, 503,
    "Storage is full. Remove older transfers or try again later.");
  check(active.filter(m=>m.client === client && Number(m.created) > now-HOUR).length < 40,
    429, "Too many recent uploads. Remove old transfers or try again in an hour.");
  const id = token();
  const upload = await bucket.createMultipartUpload(dataKey(id), {
    httpMetadata:{contentType:"application/octet-stream",cacheControl:"private, no-store"}
  });
  const rec = {client, created:now, name, size, hours, owner:await digest(requireToken(req)),
    expires:now+24*HOUR, uploadId:upload.uploadId};
  try {
    await bucket.put(metaKey(id), JSON.stringify(rec), metadata(rec));
  } catch (e) {
    await upload.abort();
    throw e;
  }
  return Response.json({id, partSize:PART_SIZE});
}

async function complete(req, bucket, id, rec, etag) {
  if (!rec.uploadId) return Response.json({expires:rec.expires});
  const {parts} = await json(req, 128*1024);
  check(Array.isArray(parts) && parts.length === Math.ceil(rec.size/PART_SIZE) &&
    parts.every((p,i)=>p?.partNumber === i+1 && typeof p.etag === "string" && p.etag.length < 128),
    400,"Some parts are missing. Please try again.");
  // Recover if completion succeeded but writing the link record was interrupted.
  const file = await bucket.head(dataKey(id)) ||
    await bucket.resumeMultipartUpload(dataKey(id),rec.uploadId).complete(parts);
  check(file.size === rec.size, 409, "The file size changed. Upload it again.");
  delete rec.uploadId;
  delete rec.owner;
  rec.expires = Date.now() + rec.hours * HOUR;
  const saved = await bucket.put(metaKey(id), JSON.stringify(rec), {
    ...metadata(rec), onlyIf:{etagMatches:etag}
  });
  if (!saved) {
    const obj = await bucket.get(metaKey(id));
    const current = obj && await obj.json();
    if (current && !current.removed && !current.uploadId) return Response.json({expires:current.expires});
    if (!current || current.removed) await bucket.delete(dataKey(id));
    check(false,409,"The transfer was cancelled.");
  }
  return Response.json({expires:rec.expires});
}

async function download(req, bucket, id, rec) {
  const range = req.headers.get("range");
  let start=0, end=rec.size-1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || !(match[1] || match[2])) return invalidRange(rec.size);
    start = match[1] ? Number(match[1]) : Math.max(0,rec.size-Number(match[2]));
    if (match[1] && match[2]) end = Math.min(end,Number(match[2]));
    if (start > end || start >= rec.size) return invalidRange(rec.size);
  }
  const length=end-start+1;
  const safe = rec.name.replace(/[^a-zA-Z0-9._ -]/g,"_");
  const utf8 = encodeURIComponent(rec.name).replace(/['()*]/g, c=>"%"+c.charCodeAt(0).toString(16));
  const headers = {
    "Content-Type":"application/octet-stream",
    "Content-Disposition":"attachment; filename=\"" + safe + "\"; filename*=UTF-8''"+utf8,
    "Content-Length":String(length), "Accept-Ranges":"bytes",
    "Content-Security-Policy":"default-src 'none'; sandbox"
  };
  if (range) headers["Content-Range"]="bytes "+start+"-"+end+"/"+rec.size;
  let body = null;
  if (req.method !== "HEAD") {
    const obj = await bucket.get(dataKey(id), range ? {range:{offset:start,length}} : {});
    check(obj,404,missing);
    body = obj.body;
  }
  return new Response(body, {headers, status:range ? 206 : 200});
}
function invalidRange(size) {
  return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+size}});
}

async function route(req, env, ctx) {
  const path = new URL(req.url).pathname;
  const method = req.method;
  if (path === "/") return Response.redirect(ORIGIN + "/",302);
  if (method === "OPTIONS") return new Response(null,{status:204});
  const bucket = env.BUCKET;
  if (method === "GET" && path === "/v1/files") return files(req,bucket);
  if (method === "POST" && path === "/v1/new") return create(req,env,ctx);
  if (method === "POST" && path === "/v1/cleanup") {
    const {objects} = await bucket.list({prefix:"links/",include:["customMetadata"],limit:300});
    return Response.json({removed:await sweep(bucket,objects)});
  }
  const match = /^\/v1\/([a-f0-9]{24})(?:\/(download|complete|part\/([1-9]\d{0,2})))?$/.exec(path);
  check(match,404,missing);
  const [,id,action,part] = match;
  const obj = await bucket.get(metaKey(id));
  check(obj,404,missing);
  const rec = await obj.json();
  check(!rec.removed && rec.expires > Date.now(),410,missing);
  if (method === "GET" || method === "HEAD") {
    check(!rec.uploadId,404,missing);
    if (!action) return Response.json(descriptor(rec));
    if (action === "download") return download(req,bucket,id,rec);
    check(false,404,missing);
  }
  if (method === "PUT" && part) {
    // Session verified at reservation and again at completion. Parts alone are never downloadable.
    check(await digest(requireToken(req)) === rec.owner,403,"Only the sender can upload this file.");
  } else {
    const user = await account(req);
    check(user.username === rec.client || (user.admin && method === "DELETE"),403,"Only the sender can change this file.");
  }
  if (!action && method === "DELETE") {
    check(await erase(bucket,id,rec,obj.etag),409,"Transfer changed. Please try again.");
    return Response.json({removed:true});
  }
  if (method === "POST" && action === "complete") return complete(req,bucket,id,rec,obj.etag);
  if (method === "PUT" && part) {
    const n=Number(part);
    const expected = Math.min(PART_SIZE, rec.size - (n-1)*PART_SIZE);
    check(rec.uploadId && expected > 0 && Number(req.headers.get("content-length")) === expected &&
      !req.headers.has("content-encoding"),400,"Invalid part size.");
    const upload = bucket.resumeMultipartUpload(dataKey(id),rec.uploadId);
    const result = await upload.uploadPart(n,req.body);
    return Response.json({partNumber:n,etag:result.etag});
  }
  check(false,405,"Unsupported method.");
}

export default {
  async fetch(req, env, ctx) {
    const origin=req.headers.get("origin") || "";
    const allowed=origin === ORIGIN || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
    let response;
    try {
      check(!origin || allowed || origin === new URL(req.url).origin,403,"Open send.justloofy.dev to use Send.");
      response=await route(req,env,ctx);
    } catch(error) {
      const known=Number.isInteger(error.status) && error.status >= 400 && error.status < 600;
      if (!known) console.error("Storage request failed",error.name,error.message?.slice(0,180));
      response=Response.json({error:known ? error.message : "Storage is temporarily unavailable. Please try again."},
        {status:known ? error.status : 503});
    }
    const headers = new Headers(response.headers);
    headers.set("Cache-Control","private, no-store, no-transform");
    headers.set("X-Content-Type-Options","nosniff");
    headers.set("X-Robots-Tag","noindex, nofollow, noarchive");
    headers.set("Referrer-Policy","no-referrer");
    headers.set("Vary","Origin");
    if (allowed) {
      headers.set("Access-Control-Allow-Origin",origin);
      headers.set("Access-Control-Allow-Methods","GET, HEAD, POST, PUT, DELETE, OPTIONS");
      headers.set("Access-Control-Allow-Headers","Content-Type, X-Session, Range");
      headers.set("Access-Control-Max-Age","7200");
    }
    return new Response(response.body,{status:response.status,headers});
  }
};
