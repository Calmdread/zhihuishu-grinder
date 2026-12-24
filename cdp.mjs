// Minimal CDP (Chrome DevTools Protocol) client over raw WebSocket for background browser control.
import http from "node:http";
import crypto from "node:crypto";

function wsConnect(urlStr) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const key = crypto.randomBytes(16).toString("base64");
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: u.pathname + u.search,
      headers: {
        Host: u.host,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
      },
    });
    req.on("upgrade", (_res, socket) => resolve(socket));
    req.on("error", reject);
    req.end();
  });
}

function sendText(socket, text) {
  const payload = Buffer.from(text, "utf8");
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, 0x80 | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = payload.map((b, i) => b ^ mask[i % 4]);
  socket.write(Buffer.concat([header, mask, masked]));
}

function makeFrameParser(onMessage) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2)); off = 10;
      }
      if (buf.length < off + len) return;
      const payload = buf.subarray(off, off + len);
      buf = buf.subarray(off + len);
      if (opcode === 0x1) onMessage(payload.toString("utf8"));
      // ping (0x9) / close (0x8) ignored for short-lived sessions
    }
  };
}

export async function listTargets(port = 9222) {
  const data = await new Promise((res, rej) => {
    http.get(`http://127.0.0.1:${port}/json/list`, (r) => {
      let s = ""; r.on("data", (c) => s += c); r.on("end", () => res(s));
    }).on("error", rej);
  });
  return JSON.parse(data);
}

// 通过浏览器级 WS 调 Target.closeTarget(HTTP /json/close 在部分内核上无效)
export async function closePageTarget(targetId, port = 9222) {
  const ver = await new Promise((res, rej) => {
    http.get(`http://127.0.0.1:${port}/json/version`, (r) => {
      let s = ""; r.on("data", (c) => s += c); r.on("end", () => res(s));
    }).on("error", rej);
  });
  const browserWs = JSON.parse(ver).webSocketDebuggerUrl;
  const ws = await wsConnect(browserWs);
  sendText(ws, JSON.stringify({ id: 1, method: "Target.closeTarget", params: { targetId } }));
  await new Promise((r) => setTimeout(r, 500));
  try { ws.destroy(); } catch {}
  return true;
}

// Real (trusted) mouse click on an element found by `findExpr`, which must return
// {x, y} viewport CSS coords (e.g. center of getBoundingClientRect).
export async function cdpClick(urlMatch, findExpr, { timeoutMs = 20000 } = {}) {
  const targets = await listTargets();
  const t = targets.find((x) => x.type === "page" && x.url.includes(urlMatch));
  if (!t) throw new Error(`target not found for: ${urlMatch}`);
  const ws = await wsConnect(t.webSocketDebuggerUrl);
  const waiters = [];
  ws.on("data", makeFrameParser((s) => {
    let d; try { d = JSON.parse(s); } catch { return; }
    const wi = waiters.findIndex((w) => w.id === d.id);
    if (wi >= 0) { waiters[wi].resolve(d); waiters.splice(wi, 1); }
  }));
  let nextId = 1;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error("cdp timeout " + method)), timeoutMs);
    waiters.push({ id, resolve: (d) => { clearTimeout(timer); resolve(d); } });
    sendText(ws, JSON.stringify({ id, method, params }));
  });
  try {
    const pos = (await send("Runtime.evaluate", { expression: findExpr, returnByValue: true })).result?.result?.value;
    if (!pos || typeof pos.x !== "number") throw new Error("no coords: " + JSON.stringify(pos));
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos.x, y: pos.y, buttons: 0 });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", buttons: 1, clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.y, button: "left", buttons: 0, clickCount: 1 });
    return pos;
  } finally {
    try { ws.destroy(); } catch {}
  }
}

// Real (trusted) keyboard typing into the currently focused element.
// Focus the target input first via cdpClick.
export async function cdpType(urlMatch, text, { timeoutMs = 20000 } = {}) {
  const targets = await listTargets();
  const t = targets.find((x) => x.type === "page" && x.url.includes(urlMatch));
  if (!t) throw new Error(`target not found for: ${urlMatch}`);
  const ws = await wsConnect(t.webSocketDebuggerUrl);
  const waiters = [];
  ws.on("data", makeFrameParser((s) => {
    let d; try { d = JSON.parse(s); } catch { return; }
    const wi = waiters.findIndex((w) => w.id === d.id);
    if (wi >= 0) { waiters[wi].resolve(d); waiters.splice(wi, 1); }
  }));
  let nextId = 1;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error("cdp timeout " + method)), timeoutMs);
    waiters.push({ id, resolve: (d) => { clearTimeout(timer); resolve(d); } });
    sendText(ws, JSON.stringify({ id, method, params }));
  });
  try {
    // 清空已有内容(Ctrl+A + Backspace)再插入
    await send("Input.dispatchKeyEvent", { type: "keyDown", modifiers: 2, code: "KeyA", windowsVirtualKeyCode: 65 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 2, code: "KeyA", windowsVirtualKeyCode: 65 });
    await send("Input.dispatchKeyEvent", { type: "keyDown", code: "Backspace", windowsVirtualKeyCode: 8 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", code: "Backspace", windowsVirtualKeyCode: 8 });
    await send("Input.insertText", { text });
    return true;
  } finally {
    try { ws.destroy(); } catch {}
  }
}

// Evaluate an expression in the page whose URL contains `urlMatch`.
// Returns the JSON-ified result value. `awaitPromise` supports async page code.
export async function cdpEval(urlMatch, expression, { timeoutMs = 20000, awaitPromise = false } = {}) {
  const targets = await listTargets();
  const t = targets.find((x) => x.type === "page" && x.url.includes(urlMatch));
  if (!t) throw new Error(`target not found for: ${urlMatch}; have: ${targets.filter(x=>x.type==="page").map(x=>x.url.slice(0,60)).join(" || ")}`);
  const ws = await wsConnect(t.webSocketDebuggerUrl);
  const messages = [];
  const waiters = [];
  ws.on("data", makeFrameParser((s) => {
    let d; try { d = JSON.parse(s); } catch { return; }
    const wi = waiters.findIndex((w) => w.id === d.id);
    if (wi >= 0) { waiters[wi].resolve(d); waiters.splice(wi, 1); } else messages.push(d);
  }));
  const id = 1;
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("cdp timeout")), timeoutMs);
    waiters.push({ id, resolve: (d) => { clearTimeout(timer); resolve(d); } });
    sendText(ws, JSON.stringify({
      id, method: "Runtime.evaluate",
      params: { expression, returnByValue: true, awaitPromise },
    }));
  });
  try { ws.destroy(); } catch {}
  if (reply.error) throw new Error(JSON.stringify(reply.error));
  const rr = reply.result?.result;
  if (reply.result?.exceptionDetails) {
    throw new Error("page exception: " + JSON.stringify(reply.result.exceptionDetails).slice(0, 500));
  }
  return rr?.value;
}
