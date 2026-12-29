// Newline-delimited JSON-RPC to loopback HTTP. Never follow redirects or replay ambiguous failures.
import http from 'node:http';
import https from 'node:https';
import readline from 'node:readline';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const env = process.env;
const explicitFile = env.LUMINA_MCP_CONNECTION_FILE?.trim();
const root = process.platform === 'win32' ? env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
  : env.XDG_CONFIG_HOME || join(homedir(), '.config');
const files = explicitFile ? [explicitFile] : ['Lumina Drift', 'lumina-drift', 'Lumina-Drift-Paint', '@atelier/client']
  .map(name => join(root, name, 'mcp-connection.json'));

function connection(url, token) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw new Error('Only loopback MCP URLs are allowed.');
  }
  if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw new Error('Invalid MCP token.');
  return { parsed, token: token.trim() };
}

function discover() {
  for (const file of files) {
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    if (data?.running === true && data.endpointUrl && data.token) return connection(data.endpointUrl, data.token);
  }
  return null;
}

let current;
function post(body, { parsed, token }) {
  return new Promise((resolve, reject) => {
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.request(parsed, {
      method: 'POST', agent: false,
      ...(parsed.hostname === 'localhost' ? { hostname: '127.0.0.1' } : {}),
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: 'Bearer ' + token },
    }, res => {
      const chunks = [];
      res.on('error', reject);
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8').trim() }));
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('MCP timeout')));
    req.end(body);
  });
}

for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let message;
  try {
    message = JSON.parse(line);
    const direct = env.LUMINA_MCP_URL && env.LUMINA_MCP_TOKEN;
    if (explicitFile || !direct) current = discover();
    if (!current && direct) current = connection(env.LUMINA_MCP_URL, env.LUMINA_MCP_TOKEN);
    if (!current) throw new Error('Local MCP server is not running.');
    const body = Buffer.from(line);
    let response;
    try { response = await post(body, current); }
    catch (error) { if (error.code !== 'ECONNREFUSED') throw error; }
    if (!response || response.status === 401) {
      const next = discover();
      if (!next) throw new Error('No running local MCP server found.');
      current = next;
      response = await post(body, current);
    }
    if (response.status >= 400) throw new Error('MCP HTTP ' + response.status);
    if (response.text && message.id !== undefined) process.stdout.write(response.text + '\n');
  } catch (error) {
    if (!message || message.id !== undefined) process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32000, message: error.message },
    }) + '\n');
  }
}
