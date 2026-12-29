import { IncomingMessage, ServerResponse } from 'node:http';

// TAP-170: Vercel starts a copy of the function for nearly every request that comes at the same time, and a start takes over a
// second. So a page of the demo sends its questions together. Each is still answered by the whole site, with its key, session and
// rights, as if it had come alone. Reading only.
type Handler = (request: IncomingMessage, response: ServerResponse) => void;
const MOST = 40;
type Answer = { status: number; text: string; cookies: string[] };

function alone(site: Handler, outer: IncomingMessage, path: string): Promise<Answer> {
  return new Promise((done) => {
    const request = new IncomingMessage(outer.socket);
    const { 'content-length': _length, 'content-type': _type, 'transfer-encoding': _transfer, 'accept-encoding': _encoding, 'if-none-match': _match, ...headers } = outer.headers;
    Object.assign(request, { method: 'GET', url: path, httpVersion: '1.1', httpVersionMajor: 1, httpVersionMinor: 1, complete: true });
    request.headers = { ...headers, accept: 'application/json' };
    request.push(null);
    const response = new ServerResponse(request), parts: Buffer[] = [];
    const keep = (part: unknown, encoding: unknown) => {
      if (typeof part === 'string') parts.push(Buffer.from(part, typeof encoding === 'string' ? encoding as BufferEncoding : 'utf8'));
      else if (part instanceof Uint8Array) parts.push(Buffer.from(part));
    };
    response.write = ((part: unknown, encoding: unknown) => { keep(part, encoding); return true; }) as ServerResponse['write'];
    response.end = ((part: unknown, encoding: unknown) => {
      keep(part, encoding);
      if (!response.headersSent) response.writeHead(response.statusCode);
      done({ status: response.statusCode, text: Buffer.concat(parts).toString('utf8'), cookies: [response.getHeader('set-cookie') ?? []].flat().map(String) });
      response.emit('finish');
      response.emit('close');
      return response;
    }) as ServerResponse['end'];
    site(request, response);
  });
}

export async function together(site: Handler, request: IncomingMessage, response: ServerResponse, origin: string) {
  const refuse = (status: number) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ statusCode: status })); };
  if (request.method !== 'POST') return refuse(405);
  if (request.headers.origin !== origin) return refuse(403);
  let body = '', paths: unknown;
  request.setEncoding('utf8');
  for await (const part of request) { body += part; if (body.length > 20_000) return refuse(413); }
  try { paths = JSON.parse(body); } catch { return refuse(400); }
  if (!Array.isArray(paths) || !paths.length || paths.length > MOST || !paths.every((x) => typeof x === 'string' && /^\/v1\/[\x21-\x7e]*$/.test(x))) return refuse(400);
  const answers = await Promise.all((paths as string[]).map((path) => alone(site, request, path)));
  const cookies = answers.flatMap((x) => x.cookies);
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) })
    .end(JSON.stringify(answers.map(({ status, text }) => ({ status, text }))));
}
