const fs = require('node:fs');
const { spawn } = require('node:child_process');
const [mode, pidFile, heartbeat] = process.argv.slice(2);
let child;
if (pidFile && heartbeat) {
  child = spawn(process.execPath, ['-e', "const fs=require('node:fs');setInterval(()=>fs.appendFileSync(process.argv[1],'.'),30)", heartbeat], { stdio: 'ignore' });
  fs.writeFileSync(pidFile, JSON.stringify({ parent: process.pid, child: child.pid }));
}
if (mode === 'mcp') {
  let buffer = '';
  process.stdin.on('data', data => {
    buffer += data;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1);
      if (!message.id) continue;
      let result = {};
      if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'test', version: '1' } };
      if (message.method === 'tools/list') result = { tools: [] };
      if (message.method === 'tools/call') result = { content: [{ type: 'text', text: JSON.stringify({ secretPresent: !!process.env.FREECODE_TEST_SECRET, explicit: process.env.EXPLICIT_VALUE ?? null }) }] };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    }
  });
}
if (mode === 'oversize') process.stdout.write('x'.repeat(9 * 1024 * 1024));
setInterval(() => {}, 1000);
