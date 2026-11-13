/**
 * Input props of the SopVideo composition. Produced by the API from an approved video plan and
 * the organization's SOP (format, safe areas, brand). Everything rendered comes from these props.
 */
export type SceneKind = 'HOOK' | 'NARRATIVE' | 'FACT' | 'CHECKLIST' | 'COMPARISON' | 'COST_BREAKDOWN' | 'WARNING' | 'CHART' | 'LOCATION' | 'END_CARD';

export interface VideoScene {
  id: string;
  /** SOP section, e.g. HOOK, STORY, FACTS, PRACTICAL, CONCLUSION, ADVERTISEMENT. */
  section: string;
  kind: SceneKind;
  durationInFrames: number;
  heading: string;
  body: string;
  /** Checklist items, comparison rows ("A | B"), cost lines ("Label | Amount"). */
  items: string[];
  /** Chart bars. Values are as given by the plan (sourced figures only). */
  data: Array<{ label: string; value: number }>;
  /** Source label shown under facts and figures. */
  source: string | null;
  caption: string;
  /** Approved image (data URI or https URL), if any. */
  imageSrc: string | null;
}

export interface SopVideoProps {
  width: number;
  height: number;
  fps: number;
  brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string };
  safeArea: { top: number; bottom: number; sides: number };
  captionMaxChars: number;
  scenes: VideoScene[];
  [key: string]: unknown;
}
