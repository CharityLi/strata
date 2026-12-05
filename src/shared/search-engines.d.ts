export interface SearchEngineItem {
  id: string
  label: string
  short: string
  color: string
  icon?: string
  icons?: string[]
  urlTemplate: string
  builtin?: boolean
  custom?: boolean
}

export const DEFAULT_SEARCH_ENGINE_ID: string
export const BUILTIN_SEARCH_ENGINES: SearchEngineItem[]
export function engineColorFor (seed?: string): string
export function engineShortFor (label?: string): string
export function normalizeSearchTemplate (raw?: string): string
export function normalizeCustomSearchEngines (input: unknown): SearchEngineItem[]
export function getAllSearchEngines (customEngines?: unknown): SearchEngineItem[]
export function resolveSearchEngine (engineId?: string, customEngines?: unknown): SearchEngineItem
export function formatSearchUrl (urlTemplate: string, query: string): string
export function engineHostOf (urlTemplate?: string): string
export function engineIconCandidates (engine?: SearchEngineItem | null): string[]
