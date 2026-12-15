import type { CSSProperties } from "react";
import {
  LANDING_PHOTOS,
  photoCreditLine,
  photoFallback,
  photoSrcSet,
  type LandingPhotoKey,
} from "../../lib/landing-photos";

/**
 * Responsive photo with AVIF/WebP + JPEG fallback. Uses `<picture>` rather than `next/image`
 * so marketing-web keeps its static, dependency-light build; explicit width/height reserve
 * layout space (CLS = 0) and `sizes` lets the browser pick the smallest sufficient variant.
 */
export function LandingPhoto({
  photo: key,
  sizes,
  className,
  eager = false,
  alt,
}: {
  photo: LandingPhotoKey;
  sizes: string;
  className?: string;
  /** Above-the-fold hero photo only: eager + high fetch priority. Others stay lazy. */
  eager?: boolean;
  /** Override for when the placement needs a narrower accessible name. */
  alt?: string;
}) {
  const photo = LANDING_PHOTOS[key];
  return (
    <picture className={className}>
      <source type="image/avif" srcSet={photoSrcSet(photo, "avif")} sizes={sizes} />
      <source type="image/webp" srcSet={photoSrcSet(photo, "webp")} sizes={sizes} />
      <img
        className="mkt-photo__img"
        src={photoFallback(photo)}
        srcSet={photoSrcSet(photo, "jpg")}
        sizes={sizes}
        width={photo.width}
        height={photo.height}
        alt={alt ?? photo.alt}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        fetchPriority={eager ? "high" : "auto"}
      />
    </picture>
  );
}

/**
 * Story-panel photo with a visible caption and licence attribution. `ratio` sets the frame's
 * crop; the source image keeps its intrinsic ratio and is cropped with object-fit: cover.
 */
export function LandingPhotoFigure({
  photo: key,
  sizes,
  className,
  ratio = "3 / 2",
  position,
}: {
  photo: LandingPhotoKey;
  sizes: string;
  className?: string;
  ratio?: string;
  /** object-position for the crop, e.g. "center 40%". */
  position?: string;
}) {
  const photo = LANDING_PHOTOS[key];
  const style = {
    "--mkt-photo-ratio": ratio,
    "--mkt-photo-pos": position ?? "center",
  } as CSSProperties;
  return (
    <figure
      className={className ? `mkt-story-photo ${className}` : "mkt-story-photo"}
      style={style}
    >
      <div className="mkt-story-photo__frame">
        <LandingPhoto photo={key} sizes={sizes} />
      </div>
      <figcaption className="mkt-story-photo__caption">
        <span>{photo.caption}</span>
        <span className="mkt-story-photo__credit">Photo: {photoCreditLine(photo)}</span>
      </figcaption>
    </figure>
  );
}
