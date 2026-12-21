#!/usr/bin/env node
// Ask Origin's MCP tool about a Jira bug from the terminal.
// Usage: node scripts/ask-origin.mjs PLAT-38
// Needs: npm install @modelcontextprotocol/sdk (in this folder or a parent).
// Signs in through the browser the first time (OAuth), then calls `origin-lookup`.

import http from 'node:http';
import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';

const SERVER = 'https://mcp.atlassian.com/forge/27e718ad-8f4f-4aa1-8ffa-bd7a147764a9';
const PORT = 33418;
const REDIRECT = `http://localhost:${PORT}/callback`;
const issueKey = process.argv[2] || 'PLAT-38';

// Sign-in is cached next to this script so the browser step happens only once.
const STORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.origin-mcp-auth.json');
const store = fs.existsSync(STORE) ? JSON.parse(fs.readFileSync(STORE, 'utf8')) : {};
const persist = () => fs.writeFileSync(STORE, JSON.stringify(store), { mode: 0o600 });
const provider = {
  get redirectUrl() { return REDIRECT; },
  get clientMetadata() {
    return {
      client_name: 'Origin terminal client',
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  },
  clientInformation: () => store.client,
  saveClientInformation: (c) => { store.client = c; persist(); },
  tokens: () => store.tokens,
  saveTokens: (t) => { store.tokens = t; persist(); },
  saveCodeVerifier: (v) => { store.verifier = v; persist(); },
  codeVerifier: () => store.verifier,
  redirectToAuthorization: (url) => {
    console.log('Opening the browser to sign in to Atlassian...');
    exec(`open "${url.toString()}"`);
  },
};

function waitForCode() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, REDIRECT);
      if (url.pathname !== '/callback') { res.end(); return; }
      const code = url.searchParams.get('code');
      res.end(code ? 'Signed in. You can close this tab.' : 'Sign-in failed.');
      server.close();
      if (code) resolve(code); else reject(new Error(url.searchParams.get('error') || 'no code'));
    });
    server.listen(PORT);
  });
}

async function connect() {
  const client = new Client({ name: 'origin-terminal', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(SERVER), { authProvider: provider });
  try {
    await client.connect(transport);
    return client;
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e;
    const code = await waitForCode();
    await transport.finishAuth(code);
    const again = new Client({ name: 'origin-terminal', version: '1.0.0' });
    await again.connect(new StreamableHTTPClientTransport(new URL(SERVER), { authProvider: provider }));
    return again;
  }
}

const client = await connect();
const { tools } = await client.listTools();
const tool = tools.find((t) => t.name.includes('origin-lookup'));
if (!tool) {
  console.error(`Origin's origin-lookup tool was not found. Tools offered: ${tools.map((t) => t.name).join(', ') || 'none'}.`);
  console.error('Check that Origin is installed and that "Expose tools to MCP-compatible apps" is on for this site.');
  await client.close();
  process.exit(1);
}
console.log(`Connected to Atlassian MCP server. Tool: ${tool.name}\n`);
console.log(`> ${tool.name} { "issueKey": "${issueKey}" }\n`);
const result = await client.callTool({ name: tool.name, arguments: { issueKey } });
const text = (result.content || []).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
let data;
try { data = JSON.parse(text); } catch { console.log(text); await client.close(); process.exit(0); }
if (process.argv.includes('--json')) console.log(JSON.stringify(data, null, 2));
else {
  const top = data.candidates[0];
  const list = (xs) => (xs && xs.length ? xs : null);
  console.log(`Bug ${data.issueKey}: fixed by ${data.fix.commit.slice(0, 8)} "${data.fix.title}"`);
  if (data.confirmedCause) console.log(`Confirmed cause: ${data.confirmedCause.slice(0, 8)}`);
  if (!top) console.log('No remaining candidates.');
  else {
    console.log(`\nLikely introduced by ${top.commit.slice(0, 8)} "${top.title}"`);
    console.log(`  ${top.author}, ${top.date.slice(0, 10)}. Evidence: ${top.evidenceStrength} (${Math.round(top.shareOfTracedLines * 100)}% of traced lines)`);
    if (top.issueKeys.length) console.log(`  Origin ticket: ${top.issueKeys.join(', ')}`);
    const v = list(top.affectsVersions);
    console.log(`  Shipped in: ${v ? `${v.length} releases, most recent ${v.slice(-3).join(', ')}` : 'none'}`);
    const b = list(top.branchesMissingTheFix);
    console.log(`  Branches still missing the fix: ${b ? b.join(', ') : 'none'}`);
  }
  console.log(`\n${data.note}`);
}
await client.close();
