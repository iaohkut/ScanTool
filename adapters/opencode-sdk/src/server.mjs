import { readFile } from "node:fs/promises";
import { createBridge, MAX_REQUEST_BYTES } from "./bridge.mjs";
import { safeJSON } from "./protocol.mjs";
// SCANTOOL_* is the current prefix; the pre-rename SCOPEWEAVER_* names still work.
const env=suffix=>process.env[`SCANTOOL_${suffix}`]??process.env[`SCOPEWEAVER_${suffix}`];
const host=env("OPENCODE_HOST")??"127.0.0.1";
if(host!=="127.0.0.1")throw new Error("The OpenCode bridge must listen on 127.0.0.1");
const port=Number(env("OPENCODE_PORT")??4097);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error("Invalid bridge port");
const configPath=env("OPENCODE_PROVIDER_CONFIG");
const timeout=Number(env("OPENCODE_TIMEOUT_MS")??0);
const bridge=createBridge({token:env("OPENCODE_TOKEN"),providerConfig:configPath?safeJSON(await readFile(configPath,"utf8"),"configuration_error"):undefined,runtime:env("OPENCODE_RUNTIME")??"native",timeout});
const server=Bun.serve({hostname:host,port,idleTimeout:0,maxRequestBodySize:MAX_REQUEST_BYTES,fetch:req=>bridge.fetch(req)});
console.log(`ScanTool OpenCode SDK bridge listening on http://${host}:${server.port}`);
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;server.stop();await bridge.close();process.exit(0)};
process.on("SIGTERM",stop);process.on("SIGINT",stop);
