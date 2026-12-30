import { ipcRenderer } from 'electron';

let delivered = false;

ipcRenderer.on('socrates:viz-port', (event, payload: unknown) => {
  if (delivered || window.top !== window || !event.ports?.[0]) {
    return;
  }
  delivered = true;
  window.postMessage(payload ?? { type: 'socrates:viz-port' }, '*', [event.ports[0]]);
});
