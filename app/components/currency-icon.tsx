"use client";

import { useState } from "react";

import { cn } from "../../lib/cn";
import type { PriceCurrency } from "../../lib/types";
import { useI18n } from "../hooks/use-i18n";
import { priceUnitFallback, priceUnitName, profileVersionKey } from "../state/catalog-view";
import { useAppStore } from "../state/store";
import { CachedItemImage } from "./cached-item-image";

/** 已加载成功的通货图标地址缓存，避免虚拟列表或重渲染时闪烁。 */
const loadedIcons = new Set<string>();

/** 计价通货图标（支持崇高石、混沌石、剥离石、神圣石）；加载中或加载失败时显示简写兜底。 */
export function CurrencyIcon({
  currency,
  size = 14,
  decorative = false,
  className,
}: {
  currency: PriceCurrency;
  size?: number;
  decorative?: boolean;
  className?: string;
}) {
  const { locale } = useI18n();
  const versionKey = useAppStore((state) => profileVersionKey(state.profile));
  const unitView = useAppStore((state) => state.catalogViews[versionKey]?.currencyUnitByUnit.get(currency));
  const src = unitView?.icon;
  const label = unitView?.name ?? priceUnitName(currency, locale);
  const [status, setStatus] = useState<{ src?: string; state: "loading" | "loaded" | "failed" }>({ state: "loading" });
  const state: "loading" | "loaded" | "failed" =
    src && loadedIcons.has(src)
      ? "loaded"
      : status.src === src
        ? status.state
        : "loading";

  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      style={{ width: size, height: size }}
      className={cn("grid shrink-0 place-items-center", className)}
    >
      {src && state !== "failed" && (
        <CachedItemImage
          key={src}
          src={src}
          alt=""
          width={size}
          height={size}
          className={cn("size-full object-contain", state !== "loaded" && "invisible")}
          onLoad={() => {
            loadedIcons.add(src);
            setStatus({ src, state: "loaded" });
          }}
          onError={() => setStatus({ src, state: "failed" })}
        />
      )}
      {state !== "loaded" && (
        <span aria-hidden="true" className="col-start-1 row-start-1 font-mono text-xs leading-none text-ink-muted">
          {unitView?.fallback ?? priceUnitFallback(currency)}
        </span>
      )}
    </span>
  );
}
