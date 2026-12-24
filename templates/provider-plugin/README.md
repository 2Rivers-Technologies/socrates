# Socrates AI Provider Adapter Starter Template (MIT)

Minimal MIT starter template implementing `LlmAdapter` from `@socrates/providers` with proper error classification (`QuotaExhaustedError`, `ProviderAuthError`, `ProviderNetworkError`, `ProviderBadRequestError`) so Socrates's 4-tier automatic fallback router degrades gracefully down to Zero-AI Offline Study Mode.

## Usage

```ts
import { CustomOpenAiCompatAdapter } from './src/index.js';

const adapter = new CustomOpenAiCompatAdapter({
  providerId: 'my_custom_provider',
  baseUrl: 'https://api.example.com/v1',
});

const response = await adapter.complete(
  {
    modelId: 'my-model-v1',
    messages: [{ role: 'user', content: 'Explain Ohm’s law in one sentence.' }],
  },
  apiKey,
);
```
