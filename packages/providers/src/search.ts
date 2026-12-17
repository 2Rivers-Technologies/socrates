export interface LocalSourceItem {
  id: string;
  title: string;
  excerpt: string;
  locator?: string;
  score?: number;
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface GroundedSearchItem {
  kind: 'local' | 'web';
  id?: string;
  title: string;
  excerpt: string;
  locator?: string;
  url?: string;
  score?: number;
}

export interface WebSearchClientResponse {
  status?: number;
  rawText?: string;
  results?: WebSearchResultItem[];
  blocked?: boolean;
}

export type WebSearchClient = (query: string) => Promise<WebSearchClientResponse>;

export interface GroundedSearchOptions {
  query: string;
  localSources: LocalSourceItem[];
  includeWeb?: boolean;
  isOnline?: boolean;
  providerWebSearch?: WebSearchClient;
  searchApi?: WebSearchClient;
}

export interface GroundedSearchOutput {
  results: GroundedSearchItem[];
  localResults: GroundedSearchItem[];
  webResults: GroundedSearchItem[];
  status: 'grounded' | 'local_only' | 'local_only_banner';
  bannerMessage: string | null;
}

const CAPTCHA_BANNER_MESSAGE =
  'Web search temporarily blocked (CAPTCHA/rate limit) — continuing with local course sources only.';

const BLOCK_PATTERNS: readonly RegExp[] = [
  /captcha/i,
  /cloudflare/i,
  /cf-chl-/i,
  /attention required/i,
  /verify you are human/i,
  /are you a robot/i,
  /bot detection/i,
  /g-recaptcha/i,
  /hcaptcha/i,
  /turnstile/i,
  /access denied/i,
  /rate limit/i,
  /too many requests/i,
];

export function detectCaptchaOrBlock(text: string, status?: number): boolean {
  if (status === 403 || status === 429) {
    return true;
  }
  if (status === 503 && text.length > 0) {
    for (const pattern of BLOCK_PATTERNS) {
      if (pattern.test(text)) {
        return true;
      }
    }
  }
  for (const pattern of BLOCK_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

function searchLocalSources(
  query: string,
  localSources: LocalSourceItem[],
): GroundedSearchItem[] {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1);

  if (terms.length === 0) {
    return localSources.map((src) => ({
      kind: 'local',
      id: src.id,
      title: src.title,
      excerpt: src.excerpt,
      locator: src.locator,
      score: src.score ?? 1,
    }));
  }

  const matched: GroundedSearchItem[] = [];
  for (const src of localSources) {
    const haystack = `${src.title} ${src.excerpt} ${src.locator ?? ''}`.toLowerCase();
    let hits = 0;
    for (const term of terms) {
      if (haystack.includes(term)) {
        hits++;
      }
    }
    if (hits > 0) {
      matched.push({
        kind: 'local',
        id: src.id,
        title: src.title,
        excerpt: src.excerpt,
        locator: src.locator,
        score: src.score ?? hits / terms.length,
      });
    }
  }

  matched.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return matched;
}

export async function runGroundedSearch(
  options: GroundedSearchOptions,
): Promise<GroundedSearchOutput> {
  // Step 1: Always search local course sources first ($0, instant, offline-safe)
  const localResults = searchLocalSources(options.query, options.localSources);

  const includeWeb = options.includeWeb ?? true;
  const isOnline = options.isOnline ?? true;
  const webClient = options.providerWebSearch ?? options.searchApi;

  if (!includeWeb || !isOnline || !webClient) {
    return {
      results: localResults,
      localResults,
      webResults: [],
      status: 'local_only',
      bannerMessage: null,
    };
  }

  // Step 2: Single-shot web grounding attempt (never retries infinitely on CAPTCHA/block)
  try {
    const webResp = await webClient(options.query);
    const rawText = webResp.rawText ?? '';

    if (
      webResp.blocked ||
      detectCaptchaOrBlock(rawText, webResp.status)
    ) {
      return {
        results: localResults,
        localResults,
        webResults: [],
        status: 'local_only_banner',
        bannerMessage: CAPTCHA_BANNER_MESSAGE,
      };
    }

    const rawResults = webResp.results ?? [];
    if (rawResults.length === 0) {
      return {
        results: localResults,
        localResults,
        webResults: [],
        status: 'local_only_banner',
        bannerMessage: CAPTCHA_BANNER_MESSAGE,
      };
    }

    const webResults: GroundedSearchItem[] = rawResults.map((r) => ({
      kind: 'web',
      title: r.title,
      excerpt: r.snippet,
      url: r.url,
    }));

    return {
      results: [...localResults, ...webResults],
      localResults,
      webResults,
      status: 'grounded',
      bannerMessage: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const maybeStatus =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : undefined;

    if (detectCaptchaOrBlock(msg, maybeStatus)) {
      return {
        results: localResults,
        localResults,
        webResults: [],
        status: 'local_only_banner',
        bannerMessage: CAPTCHA_BANNER_MESSAGE,
      };
    }

    return {
      results: localResults,
      localResults,
      webResults: [],
      status: 'local_only_banner',
      bannerMessage: CAPTCHA_BANNER_MESSAGE,
    };
  }
}
