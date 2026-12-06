import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { UnifiedRuntime } from "./unified-runtime.ts";
import { unifiedServer } from "./unified-server.ts";
import { existsSync, mkdirSync, copyFileSync } from "node:fs";
let approvedCopy:string|undefined;if(process.argv.includes('--example-persona')){mkdirSync('dev-data/unified/personas',{recursive:true});approvedCopy='dev-data/unified/personas/example.md';if(!existsSync(approvedCopy))copyFileSync('examples/persona.md',approvedCopy);}
const runtime=new UnifiedRuntime('dev-data/unified/chat.sqlite',{personaPath:approvedCopy});
runtime.recover();
const server = unifiedServer(runtime);
await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(6180, "127.0.0.1", resolve);
});
const ui = spawn(
  process.execPath,
  [
    fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
    "--host",
    "127.0.0.1",
    "--port",
    "6181",
    "--strictPort",
  ],
  {
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      CHAT_API_TARGET: "http://127.0.0.1:6180",
      VITE_UNIFIED_CHAT: "1",
    },
  },
);
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  ui.kill();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await runtime.close();
  if(process.connected)process.disconnect();
  process.exit(0);
}
ui.once("exit", () => void close());
ui.once("error", () => void close());
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
console.log(
  "Independent backend: http://127.0.0.1:6180 ; existing star map chat window: http://127.0.0.1:6181 ; mock only, no paid calls.",
);

process.on("message",(message: {type?: string})=>{if(message?.type==="desktop-stop")void close();});
