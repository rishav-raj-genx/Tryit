import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { resolveHeaders } from './pages-headers.ts';

const root = resolve('dist');
const rules = await readFile(resolve(root, '_headers'), 'utf8');
const mime: Readonly<Record<string, string>> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405).end(); return; }
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1:4173').pathname);
    if (pathname.split('/').some((part) => part.startsWith('.')) || pathname.startsWith('/_')) { response.writeHead(404).end(); return; }
    const candidate = resolve(root, `.${pathname}`);
    if (candidate !== root && !candidate.startsWith(root + sep)) { response.writeHead(404).end(); return; }
    let file = candidate;
    try { if (!(await stat(file)).isFile()) file = resolve(root, 'index.html'); }
    catch (error: unknown) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      if (pathname.startsWith('/assets/')) { response.writeHead(404).end(); return; }
      file = resolve(root, 'index.html');
    }
    const bytes = await readFile(file);
    response.writeHead(200, { ...resolveHeaders(rules, pathname), 'content-type': mime[extname(file)] ?? 'application/octet-stream' });
    response.end(request.method === 'HEAD' ? undefined : bytes);
  } catch {
    response.writeHead(500, { 'content-type': 'text/plain' }).end('Local Pages verification server failed.');
  }
}
const server = createServer((request, response) => { void handleRequest(request, response); });
server.listen(4173, '127.0.0.1');
