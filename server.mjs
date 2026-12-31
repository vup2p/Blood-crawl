import http from 'node:http'
import { execFile } from 'node:child_process'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const run = promisify(execFile)
const formats = ['markdown','text','html','links','metadata','tables','extract']
const timestamp = () => new Date().toLocaleString('en-GB', { timeZone:'Asia/Ho_Chi_Minh' })
let active = 0

const digest = value => createHash('sha256').update(value).digest()
if (!/^[A-Za-z0-9._~-]{32,256}$/.test(process.env.API_TOKEN ?? '')) {
  console.error(JSON.stringify({timestamp:timestamp(),step:'startup_failed',error:'Missing or invalid API_TOKEN'}))
  process.exit(1)
}
const tokenDigest = digest(process.env.API_TOKEN)
delete process.env.API_TOKEN // Keep the token out of browser and Python child environments.

function authorized(req) {
  const bearer = /^Bearer +(.+)$/i.exec(req.headers.authorization ?? '')?.[1]
  // Lambda Function URLs use Authorization for IAM signatures.
  const token = bearer ?? req.headers['x-api-token']
  return !!token && timingSafeEqual(digest(token), tokenDigest)
}

http.createServer({requestTimeout:10000, connectionsCheckingInterval:2000}, async (req,res) => {
  const requestId = randomUUID()
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const route = ['/health','/scrape'].includes(req.url) ? req.url : 'unknown'
  const log = (step, details={}) => console.log(JSON.stringify({
    timestamp:timestamp(),requestId,method:req.method,route,step,active,durationMs:elapsed(),...details
  }))
  const send = (status, payload) => {
    let body = JSON.stringify(payload)
    // Leave room for the escaped Lambda HTTP response envelope.
    if (Buffer.byteLength(JSON.stringify(body)) > 5 * 1024 * 1024) {
      status = 502
      payload = {error:'Encoded response exceeds 5 MiB'}
      body = JSON.stringify(payload)
    }
    log('finish',{status,error:payload.error,bytes:Buffer.byteLength(body)})
    if (res.destroyed) return
    res.writeHead(status,{'content-type':'application/json; charset=utf-8','x-request-id':requestId,'cache-control':'no-store'})
    res.end(body)
  }
  log('start')
  if (!authorized(req)) {
    res.setHeader('www-authenticate','Bearer realm="blood-browser"')
    return send(401,{error:'Missing or invalid API token'})
  }
  if (route === '/health' && req.method === 'GET') return send(200,{ok:true,active,formats})
  if (route !== '/scrape' || req.method !== 'POST') return send(404,{error:'Use POST /scrape'})
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415,{error:'Expected application/json'})
  let body
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 32768) return send(413,{error:'Body exceeds 32 KiB'})
      chunks.push(chunk)
    }
    body = JSON.parse(Buffer.concat(chunks).toString())
  } catch { return send(400,{error:'Invalid JSON'}) }

  const {url,spec,waitFor,timeoutMs=20000,clean=true} = body ?? {}
  const target = typeof url === 'string' && URL.parse(url)
  if (!target || !['https:','http:'].includes(target.protocol) || target.username || target.password)
    return send(400,{error:'Expected public HTTP(S) URL without credentials'})
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000)
    return send(400,{error:'timeoutMs must be 1000-60000'})
  if (typeof clean !== 'boolean') return send(400,{error:'clean must be boolean'})
  const wikiArticle = clean && waitFor === undefined && !target.port &&
    /^[a-z]{2,12}(?:-[a-z0-9]+)*(?:\.m)?\.wikipedia\.org$/.test(target.hostname) &&
    !/^(www|api|meta|test)\./.test(target.hostname) && /^\/wiki\/.+/.test(target.pathname) &&
    !['action','oldid','diff','curid','redirect'].some(key=>target.searchParams.has(key))
  const {format = wikiArticle ? 'text' : 'markdown'} = body
  if (!formats.includes(format)) return send(400,{error:'Unsupported format',formats})
  const useCleaner = clean && ['markdown','text'].includes(format)
  const wiki = wikiArticle && useCleaner
  const args = [useCleaner ? 'html' : format,target.href,'--block-private-networks','--timeout',String(timeoutMs)]
  if (useCleaner && format === 'markdown') args.push('--block','image')
  if (waitFor !== undefined) {
    if (typeof waitFor !== 'string' || !waitFor.trim()) return send(400,{error:'Invalid waitFor selector'})
    args.push('--wait-for',waitFor)
  }
  if (format === 'extract') {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !Object.keys(spec).length)
      return send(400,{error:'Expected spec object'})
    args.push('--spec',JSON.stringify(spec))
  }
  if (active >= 5) return send(429,{error:'Busy, retry later'})
  const controller = new AbortController()
  res.once('close',()=>controller.abort())
  active++
  let stage = wiki ? 'wikipedia' : 'browser'
  log('launch',{stage,format,defaultFormat:body.format === undefined,timeoutMs,waitFor:!!waitFor,clean:useCleaner})
  async function python(script, input, timeout) {
    const start = performance.now()
    log('extract_start',{stage})
    const task = run('/opt/clean/bin/python',[script],{
      timeout,killSignal:'SIGKILL',maxBuffer:5*1024*1024,signal:controller.signal
    })
    const stdin = task.child.stdin
    stdin?.on('error',err=>log('input_error',{stage,code:err.code}))
    stdin?.end(JSON.stringify({url:target.href,format,...input}))
    const {stdout} = await task
    const result = JSON.parse(stdout)
    log('extract_finish',{stage,bytes:Buffer.byteLength(stdout),images:result.images?.length,
      error:result.error,reason:result.reason,warning:result.warning,extractMs:Math.round(performance.now()-start)})
    return result
  }
  function sendArticle({data,images,warning}) {
    return send(200,{format,data,images:format === 'text' ? images : undefined,warning})
  }
  try {
    if (wiki) {
      const result = await python('wiki.py',{},timeoutMs)
      if (result.error === 'missing') return send(404,{error:'Wikipedia article not found'})
      if (result.data) return sendArticle(result)
      if (elapsed() >= timeoutMs) return send(504,{error:'Wikipedia timeout'})
      stage = 'browser'
      args[4] = String(timeoutMs-elapsed())
      log('fallback',{stage})
    }
    const {stdout} = await run('blood-browser',args,{
      timeout:Math.max(1,timeoutMs-elapsed()+1500),killSignal:'SIGKILL',maxBuffer:5*1024*1024,signal:controller.signal
    })
    log('rendered',{bytes:Buffer.byteLength(stdout)})
    if (useCleaner) {
      stage = 'trafilatura'
      const result = await python('clean.py',{html:stdout},10000)
      if (!result.data) return send(422,{error:'No main content found. Retry with clean=false'})
      return sendArticle(result)
    }
    const data = ['html','text','markdown'].includes(format) ? stdout : JSON.parse(stdout)
    send(200,{format,data})
  } catch (err) {
    if (controller.signal.aborted) return log('disconnected')
    if (stage !== 'browser') {
      log('extract_failed',{stage,code:err.code,signal:err.signal})
      if (err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return send(502,{error:'Output exceeds 5 MiB'})
      if (err.killed) return send(504,{error:stage+' timeout'})
      return send(502,{error:stage+' extraction failed'})
    }
    if (err.stderr?.includes(': blocked:')) return send(403,{error:'Network policy blocked URL'})
    if (err.code===5 || err.stderr?.includes(': no_such_element:') || err.killed && err.signal==='SIGKILL') return send(504,{error:'Browser timeout'})
    if (err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return send(502,{error:'Output exceeds 5 MiB'})
    if (err.code===2) return send(400,{error:'Invalid browser options'})
    log('failed',{code:err.code,signal:err.signal})
    send(502,{error:'Browser load or extraction failed'})
  } finally { active-- }
}).listen(8080,'0.0.0.0',()=>console.log(JSON.stringify({timestamp:timestamp(),step:'listening',port:8080})))
