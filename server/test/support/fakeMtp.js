// A small in-memory MTP responder that speaks the same container protocol the
// webmtp class exposes (write/read/buildContainerPacket/openSession/close), so
// kindleMtp.js can be exercised without a Kindle. Every command produces a
// Response Block, exactly like a real device; nothing consumes it for the
// caller, so code that forgets to read responses sees them later.

const OK = 'OK';
const CODES = {
  0x1002: 'OpenSession', 0x1003: 'CloseSession', 0x1007: 'GetObjectHandles', 0x1008: 'GetObjectInfo',
  0x1009: 'GetObject', 0x100b: 'DeleteObject', 0x100c: 'SendObjectInfo', 0x100d: 'SendObject',
};
const ROOT = 0xffffffff;
const STORAGE = 0x00010001;

function utf16(value) {
  if (!value) return [0];
  const out = [value.length + 1];
  for (const char of value) { const code = char.charCodeAt(0); out.push(code & 0xff, code >> 8); }
  out.push(0, 0);
  return out;
}

function objectInfo(object) {
  const bytes = [];
  const u16 = v => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const u32 = v => bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  u32(STORAGE); u16(object.folder ? 0x3001 : 0x3000); u16(0); u32(object.bytes?.byteLength || 0);
  u16(0); u32(0); u32(0); u32(0); u32(0); u32(0); u32(0);
  u32(object.parent === ROOT ? 0 : object.parent); u16(0); u32(0); u32(0);
  bytes.push(...utf16(object.name), ...utf16(''), ...utf16(''), ...utf16(''));
  return new Uint8Array(bytes);
}

function readName(view, offset) {
  const length = view.getUint8(offset);
  let name = '';
  for (let i = 0; i < Math.max(0, length - 1); i += 1) name += String.fromCharCode(view.getUint16(offset + 1 + i * 2, true));
  return name;
}

export function createFakeKindle({ files = {} } = {}) {
  const device = {
    objects: new Map(),
    nextHandle: 100,
    openSessions: 0,
    maxConcurrentSessions: 0,
    sessionsOpened: 0,
    log: [],
    // Hook to tamper with bytes the device stores: (name, bytes) => bytes
    onStore: null,
  };
  const add = (name, parent, extra = {}) => {
    const handle = device.nextHandle++;
    device.objects.set(handle, { handle, name, parent, ...extra });
    return handle;
  };
  const documents = add('documents', ROOT, { folder: true });
  for (const [name, content] of Object.entries(files)) {
    const parts = name.split('/');
    const base = parts.pop();
    let parent = ROOT;
    for (const part of parts) {
      const folder = [...device.objects.values()].find(o => o.folder && o.name === part && o.parent === parent);
      parent = folder ? folder.handle : add(part, parent, { folder: true });
    }
    add(base, parent, { bytes: new TextEncoder().encode(content) });
  }
  device.documents = documents;
  device.rootFiles = name => [...device.objects.values()].filter(o => o.parent === ROOT && !o.folder && o.name === name);
  device.text = bytes => new TextDecoder().decode(bytes);

  class FakeMtp extends EventTarget {
    constructor() {
      super();
      this.transactionID = 0;
      this.queue = [];
      this.pending = null;
      device.openSessions += 1;
      device.sessionsOpened += 1;
      device.maxConcurrentSessions = Math.max(device.maxConcurrentSessions, device.openSessions);
      let closed = false;
      const release = () => { if (!closed) { closed = true; device.openSessions -= 1; } };
      this.device = {
        opened: true,
        reset: async () => { device.log.push('reset'); },
        close: async () => { this.device.opened = false; release(); },
      };
      setImmediate(() => this.dispatchEvent(new Event('ready')));
    }

    buildContainerPacket(container) {
      const length = 12 + container.payload.length * 4;
      const buffer = new ArrayBuffer(length);
      const view = new DataView(buffer);
      view.setUint32(0, length, true);
      view.setUint16(4, container.type, true);
      view.setUint16(6, container.code, true);
      view.setUint32(8, this.transactionID, true);
      container.payload.forEach((value, index) => view.setUint32(12 + index * 4, value, true));
      this.transactionID += 1;
      return buffer;
    }

    respond(tx, code = OK, parameters = []) {
      this.queue.push({ type: 'Response Block', code, transactionID: tx, parameters, payload: new ArrayBuffer(0) });
    }

    data(tx, bytes) {
      const payload = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      this.queue.push({ type: 'Data Block', code: 'unknown', transactionID: tx, parameters: [], payload });
    }

    async write(buffer) {
      if (!this.device.opened) throw new Error('device is not open');
      const view = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer);
      const type = view.getUint16(4, true);
      const code = view.getUint16(6, true);
      const tx = view.getUint32(8, true);
      const name = CODES[code] || `0x${code.toString(16)}`;
      if (type === 2) return this.receiveData(name, tx, new Uint8Array(view.buffer.slice(12)));
      const params = [];
      for (let offset = 12; offset + 4 <= view.byteLength; offset += 4) params.push(view.getUint32(offset, true));
      device.log.push(name);
      switch (name) {
        case 'OpenSession': return this.respond(tx);
        case 'CloseSession': return undefined;
        case 'GetObjectHandles': {
          const parent = params[2];
          const handles = [...device.objects.values()].filter(o => o.parent === parent).map(o => o.handle);
          const out = new DataView(new ArrayBuffer(4 + handles.length * 4));
          out.setUint32(0, handles.length, true);
          handles.forEach((handle, index) => out.setUint32(4 + index * 4, handle, true));
          this.data(tx, new Uint8Array(out.buffer));
          return this.respond(tx);
        }
        case 'GetObjectInfo': {
          const object = device.objects.get(params[0]);
          if (!object) return this.respond(tx, 'Invalid_ObjectHandle');
          this.data(tx, object.name === 'nameless' ? new Uint8Array(0) : objectInfo(object)); // a Scribe does this for a cache entry
          return this.respond(tx);
        }
        case 'GetObject': {
          const object = device.objects.get(params[0]);
          if (!object) return this.respond(tx, 'Invalid_ObjectHandle');
          this.data(tx, object.bytes || new Uint8Array());
          return this.respond(tx);
        }
        case 'DeleteObject': {
          if (!device.objects.delete(params[0])) return this.respond(tx, 'Invalid_ObjectHandle');
          return this.respond(tx);
        }
        case 'SendObjectInfo':
          this.pending = { kind: 'info', tx, parent: params[1] };
          return undefined;
        case 'SendObject':
          if (!this.lastInfo) return this.respond(tx, 'No_Valid_ObjectInfo');
          this.pending = { kind: 'object', tx };
          return undefined;
        default:
          return this.respond(tx, 'Operation_Not_Supported');
      }
    }

    receiveData(name, tx, bytes) {
      const pending = this.pending;
      this.pending = null;
      if (!pending || pending.tx !== tx) return this.respond(tx, 'General_Error');
      if (pending.kind === 'info') {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const filename = readName(view, 52);
        const parent = pending.parent;
        const handle = device.nextHandle++;
        this.lastInfo = { handle, filename, parent };
        return this.respond(tx, OK, [STORAGE, parent, handle]);
      }
      const info = this.lastInfo;
      this.lastInfo = null;
      const stored = device.onStore ? device.onStore(info.filename, bytes) : bytes;
      device.objects.set(info.handle, { handle: info.handle, name: info.filename, parent: info.parent, bytes: stored });
      return this.respond(tx);
    }

    async read() {
      // Let the event loop turn so timeouts/ordering behave like real I/O.
      await new Promise(resolve => setImmediate(resolve));
      return this.queue.shift();
    }

    async openSession() {
      await this.write(this.buildContainerPacket({ type: 1, code: 0x1002, payload: [1] }));
      return this.read();
    }

    async close() {
      if (!this.device.opened) return;
      await this.write(this.buildContainerPacket({ type: 1, code: 0x1003, payload: [1] }));
      await this.device.close();
    }
  }

  return { device, FakeMtp };
}
