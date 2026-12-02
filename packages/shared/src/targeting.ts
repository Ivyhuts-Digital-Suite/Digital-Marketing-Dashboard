/**
 * Every objective's opportunity discovery takes two locations: where the output runs, and what it is about. Naming
 * nothing for the second means it is about all Ivyhuts listings.
 */

/** Shown when no location is named for what the output is about. */
export const ALL_LISTINGS = 'All Ivyhuts listings';

/** A place where the output runs. It is separate from the place the output is about. */
export interface RunLocation {
  type: 'COUNTRY' | 'CITY';
  value: string;
}

export interface TargetedPlace {
  country?: string | null | undefined;
  city?: string | null | undefined;
  university?: string | null | undefined;
  allListings?: boolean | undefined;
  runIn?: readonly RunLocation[] | null | undefined;
}

/** What the output is about, in words. */
export const aboutLabel = (o: TargetedPlace) => (o.allListings ? ALL_LISTINGS : [o.university, o.city, o.country].filter(Boolean).join(', '));

/** Where the output runs, in words. Empty for records made before the two were separate. */
export const runInLabel = (o: TargetedPlace) => (o.runIn ?? []).map((r) => r.value).join(', ');

/** Both locations on one line. */
export const targetLabel = (o: TargetedPlace) => (o.runIn?.length ? `Runs in ${runInLabel(o)} · about ${aboutLabel(o)}` : aboutLabel(o));
