export interface ModelProvider {
  apiKey: string;
  baseUrl?: string;
  consoleProfile?: string;
  claudePath?: string;
}

export function checkModels(
  provider: ModelProvider,
  model: string | undefined,
  signal: AbortSignal
): Promise<
  | { models: string[] }
  | { tested: true }
  | { failure: 'catalog' | 'missing' | 'timeout' | 'inference'; status?: number }
>;
