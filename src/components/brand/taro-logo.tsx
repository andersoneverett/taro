import Image from "next/image";

export type TaroLogoVariant =
  | "horizontal"
  | "horizontal-reversed"
  | "stacked"
  | "stacked-reversed";

const LOGO_ASSETS: Record<
  TaroLogoVariant,
  { src: string; width: number; height: number; defaultHeight: number }
> = {
  horizontal: {
    src: "/brand/taro-logo-horizontal.svg",
    width: 520,
    height: 180,
    defaultHeight: 36,
  },
  "horizontal-reversed": {
    src: "/brand/taro-logo-horizontal-reversed.svg",
    width: 520,
    height: 180,
    defaultHeight: 36,
  },
  stacked: {
    src: "/brand/taro-logo-stacked.svg",
    width: 360,
    height: 420,
    defaultHeight: 96,
  },
  "stacked-reversed": {
    src: "/brand/taro-logo-stacked-reversed.svg",
    width: 360,
    height: 420,
    defaultHeight: 96,
  },
};

export interface TaroLogoProps {
  variant?: TaroLogoVariant;
  height?: number;
  className?: string;
  alt?: string;
  priority?: boolean;
}

export function TaroLogo({
  variant = "horizontal",
  height,
  className,
  alt = "Taro",
  priority = false,
}: TaroLogoProps) {
  const asset = LOGO_ASSETS[variant];
  const resolvedHeight = height ?? asset.defaultHeight;
  const width = Math.round((asset.width / asset.height) * resolvedHeight);

  return (
    <Image
      src={asset.src}
      alt={alt}
      width={width}
      height={resolvedHeight}
      priority={priority}
      unoptimized
      className={className}
    />
  );
}
