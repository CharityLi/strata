export interface RegionGeolocation {
  readonly latitude: number
  readonly longitude: number
  readonly accuracy: number
}

export interface RegionProfile {
  readonly id: string
  readonly shortLabel: string
  readonly badge: string
  readonly flag: string
  readonly label: string
  readonly defaultName: string
  readonly locale: string
  readonly acceptLanguages: string
  readonly timezone: string
  readonly geolocation: RegionGeolocation
}

export declare const REGION_PROFILES: readonly RegionProfile[]
export declare function normalizeRegionProfileId(raw: unknown): string
export declare function getRegionProfile(raw: unknown): RegionProfile | null
export declare function formatRegionSummary(raw: unknown): string
