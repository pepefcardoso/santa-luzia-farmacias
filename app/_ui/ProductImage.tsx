import {
  productImageSrc,
  productImageSrcSet,
} from "@/modules/catalog/dto";

export interface ProductImageProps {
  storageKey: string;
  alt: string;
  width: number;
  height: number;
  sizes?: string;
  priority?: boolean;
  className?: string;
}

/**
 * Renders pre-generated responsive WebP product image variants (320 / 640 / 1200 px)
 * served from `/media/*` without `next/image` runtime optimization (F2-03, ADR-013).
 */
export function ProductImage({
  storageKey,
  alt,
  width,
  height,
  sizes = "(max-width: 640px) 320px, (max-width: 1024px) 640px, 1200px",
  priority = false,
  className,
}: ProductImageProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={productImageSrc(storageKey, 640)}
      srcSet={productImageSrcSet(storageKey)}
      sizes={sizes}
      width={width}
      height={height}
      alt={alt}
      loading={priority ? "eager" : "lazy"}
      decoding={priority ? "sync" : "async"}
      className={className}
    />
  );
}
