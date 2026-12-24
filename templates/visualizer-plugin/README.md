# Socrates Visualizer Plugin Starter Template (MIT)

Minimal Carbon #3-compliant visualizer plugin template demonstrating:
- Per-mount 128-bit cryptographic CSP nonce (`default-src 'none'; script-src 'nonce-<rand>' 'wasm-unsafe-eval'; connect-src 'none';`)
- Zero external network requests and zero inline event handlers
- Dedicated `MessagePort` RPC (`viz.load`, `viz.toggleLabels`, `viz.highlightPart` ↔ `viz.ready`, `viz.partClick`, `viz.stateChanged`)

## Usage

```ts
import { generateCspNonce } from '@socrates/visualizers-sdk';
import { createCustomVisualizerSrcdoc } from './src/index.js';

const nonce = generateCspNonce();
const srcdoc = createCustomVisualizerSrcdoc(nonce, 'dark');
iframe.setAttribute('sandbox', 'allow-scripts');
iframe.srcdoc = srcdoc;
```
