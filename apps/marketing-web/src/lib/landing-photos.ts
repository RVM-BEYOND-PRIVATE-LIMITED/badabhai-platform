/**
 * Licensed landing photography, kept as a small content config so photos can be swapped
 * without touching layout or copy. Every file under `public/images/landing/` is generated from
 * the credited source at the listed widths in AVIF, WebP and JPEG.
 *
 * Sourcing rule: publicly licensed documentary photos with clear attribution. No fake
 * documentary images, no third-party logos as endorsements, no faces we cannot consent.
 * `alt` is descriptive; `caption` and `credit` render next to the photo or in the page credits.
 */
export interface LandingPhoto {
  /** File stem under public/images/landing, e.g. hero-cnc-operator-640.avif */
  slug: string;
  /** Intrinsic size of the largest exported image (for width/height attributes). */
  width: number;
  height: number;
  /** Widths exported for this photo. */
  widths: readonly number[];
  /** Descriptive alternative text. */
  alt: string;
  /** Short visible caption describing what the photo actually shows. */
  caption: string;
  /** Attribution details required by the licence. */
  credit: {
    author: string;
    license: string;
    licenseUrl: string | null;
    sourceUrl: string;
    sourceLabel: string;
  };
}

export const LANDING_PHOTOS = {
  heroCncOperator: {
    slug: "hero-cnc-operator",
    width: 960,
    height: 1200,
    widths: [320, 480, 640, 960],
    alt: "Close-up of a CNC machine operator's hand setting a digital readout on a milling machine.",
    caption: "CNC machine setup.",
    credit: {
      author: "Shixart1985",
      license: "CC BY 2.0",
      licenseUrl: "https://creativecommons.org/licenses/by/2.0/",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:Man_working_at_programmable_cnc_machine_clseup.jpg",
      sourceLabel: "Wikimedia Commons",
    },
  },
  welderSparks: {
    slug: "welder-sparks",
    width: 1024,
    height: 683,
    widths: [480, 720, 1024],
    alt: "Gloved hands welding steel in a dark workshop, with bright sparks arcing off the workpiece.",
    caption: "Welding and metal fabrication.",
    credit: {
      author: "Rawpixel",
      license: "CC0 1.0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      sourceUrl: "https://www.rawpixel.com/image/5907752/image-background-public-domain-person",
      sourceLabel: "Rawpixel",
    },
  },
  factoryFloor: {
    slug: "factory-floor",
    width: 1471,
    height: 919,
    widths: [480, 768, 1200, 1471],
    alt: "Interior of a modern Indian manufacturing plant with rows of CNC machines and a yellow overhead crane.",
    caption: "A production floor at an Indian manufacturing plant.",
    credit: {
      author: "BRScrewbarrelIndia",
      license: "CC BY 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      sourceUrl:
        "https://commons.wikimedia.org/wiki/File:BR_Engineering_Works_Plant_Interior_2025.png",
      sourceLabel: "Wikimedia Commons",
    },
  },
} as const satisfies Record<string, LandingPhoto>;

export type LandingPhotoKey = keyof typeof LANDING_PHOTOS;

/** `srcset` for one encoding of a photo. */
export function photoSrcSet(photo: LandingPhoto, ext: "avif" | "webp" | "jpg"): string {
  return photo.widths.map((w) => `/images/landing/${photo.slug}-${w}.${ext} ${w}w`).join(", ");
}

/** Largest JPEG fallback for browsers that ignore `<source>` (or before srcset is applied). */
export function photoFallback(photo: LandingPhoto): string {
  const largest = photo.widths[photo.widths.length - 1];
  return `/images/landing/${photo.slug}-${largest}.jpg`;
}

/** Accessible attribution string, e.g. "Shixart1985, CC BY 2.0, via Wikimedia Commons". */
export function photoCreditLine(photo: LandingPhoto): string {
  return `${photo.credit.author}, ${photo.credit.license}, via ${photo.credit.sourceLabel}`;
}
