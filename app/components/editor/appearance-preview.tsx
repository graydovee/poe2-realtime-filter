"use client";

import { EyeOff } from "lucide-react";

import {
  beamColorName,
  beamColorValues,
  describeIcon,
  hex,
  iconParts,
  rgba,
  rgbaFromHex,
} from "../../../lib/effect-labels";
import type { BaseFilter, Locale, RuleEffects } from "../../../lib/types";
import { cn } from "../../../lib/cn";
import { mapIconPath } from "../../../lib/map-icon";
import { useI18n } from "../../hooks/use-i18n";
import { catalogItemLabel, profileVersionKey } from "../../state/catalog-view";
import { useAppStore } from "../../state/store";
import { SoundPreviewButton } from "../sound-preview";
import { Badge } from "../ui/badge";

/** 物品名跟随界面语言对应的物品目录语言。 */
export function effectSourceLabel(itemId: string, locale: Locale = "cn") {
  const state = useAppStore.getState();
  const view = state.catalogViews[profileVersionKey(state.profile)] ?? Object.values(state.catalogViews)[0];
  return catalogItemLabel(view?.itemsById.get(itemId), locale, itemId);
}

/** 没有设置光柱时，预览里用一条暗淡的暖色光表示「沿用基础样式」。 */
const FALLBACK_BEAM = "#8a7a5c";

/** 游戏里的小地图图标，按形状取轮廓。 */
export function MapIconGlyph({ shape, color, className }: { shape: string; color: string; className?: string }) {
  const outline = mapIconPath(shape);
  if (!outline) return null;
  return (
    <svg viewBox="0 0 24 24" className={className} style={{ color }} aria-hidden="true">
      <path d={outline} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

/**
 * 模拟游戏里的掉落效果：光柱、物品标签和地图图标。
 * 隐藏规则的效果在游戏里按住 Alt 才显示，场景角上标着这一点。
 */
export function LootScene({
  effects,
  label,
  hidden,
  compact,
  className,
}: {
  effects: RuleEffects;
  label: string;
  /** 隐藏规则：命中的物品按住 Alt 才显示。 */
  hidden?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const { color: iconColor, shape } = iconParts(effects.icon);
  const [beamColor] = (effects.beam ?? "").split(" ");
  const beam = beamColorValues[beamColor] ?? "transparent";
  const glow = beam === "transparent" ? FALLBACK_BEAM : beam;
  const font = effects.font ?? {};

  return (
    <div className={cn("loot-scene", className)} style={compact ? { minHeight: "4.5rem" } : undefined}>
      <div className="loot-beam-wrap">
        <span
          aria-hidden="true"
          className="loot-glow"
          style={{ background: `radial-gradient(ellipse at center, ${rgbaFromHex(glow, 0.45)}, transparent 70%)` }}
        />
        <span
          aria-hidden="true"
          className="loot-beam motion-safe:animate-beam-pulse"
          style={{
            color: beam,
            background: `linear-gradient(to top, ${rgbaFromHex(glow, 0.95)} 0%, ${rgbaFromHex(glow, 0.55)} 55%, transparent 92%)`,
          }}
        />
        <span
          className="loot-label"
          style={{
            color: rgba(font.textColor, "#c8c8c8"),
            borderColor: rgba(font.borderColor),
            backgroundColor: rgba(font.backgroundColor, "rgba(0,0,0,.7)"),
            ...(compact ? { fontSize: "0.75rem", padding: "0.1rem 0.6rem" } : {}),
          }}
        >
          {label}
        </span>
      </div>
      {shape && <MapIconGlyph shape={shape} color={beamColorValues[iconColor ?? ""] ?? "#9a9a9a"} className="loot-icon" />}
      {hidden && (
        <Badge tone="muted" className="absolute top-2 left-2 z-10">
          <EyeOff aria-hidden="true" className="size-3.5 text-ember" />
          {t("editor.preview.holdAlt")}
        </Badge>
      )}
    </div>
  );
}

/** 逐项列出光柱、地图图标、字体、音效；没有设置的项说明会沿用什么。 */
export function EffectSummary({ effects, base }: { effects: RuleEffects; base?: BaseFilter }) {
  const { t, locale } = useI18n();
  const defaultStyleLabel = base ? t("editor.effect.defaultInherit") : t("editor.effect.defaultGame");
  const font = effects.font ?? {};
  const rows: Array<[string, string]> = [
    [
      t("editor.preview.beam"),
      effects.beam
        ? (beamColorName(effects.beam.split(" ")[0], locale) ?? effects.beam) + (effects.beam.endsWith("Temp") ? t("editor.preview.temp") : "")
        : defaultStyleLabel,
    ],
    [t("editor.preview.mapIcon"), effects.icon ? describeIcon(effects.icon, locale) : defaultStyleLabel],
    [
      t("editor.preview.font"),
      font.fontSize
        ? `${t("editor.preview.fontValue", { size: font.fontSize })}${font.textColor ? " · " + hex(font.textColor) : ""}`
        : defaultStyleLabel,
    ],
    [
      t("editor.preview.sound"),
      effects.sound
        ? effects.sound.type === "builtin"
          ? t("editor.preview.builtinSound", { id: effects.sound.id, volume: effects.sound.volume })
          : effects.sound.fileName
        : defaultStyleLabel,
    ],
  ];
  return (
    <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ink-muted">{label}</dt>
          <dd className="min-w-0 text-right text-ink [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
