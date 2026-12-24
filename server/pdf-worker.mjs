// server/pdf-worker.mjs — reads the text of one uploaded PDF in its own thread, so a hostile
// file can only use up this thread. cv.mjs starts it, limits it and stops it.

import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy } from 'unpdf';

const { bytes, maxChars } = workerData;
const doc = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
let text = '';
for (let n = 1; n <= doc.numPages && text.length <= maxChars; n++) {
  const { items } = await (await doc.getPage(n)).getTextContent();
  for (const item of items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
  text += '\n';
}
parentPort.postMessage(text.slice(0, maxChars + 1));
